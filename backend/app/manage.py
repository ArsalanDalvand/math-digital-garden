"""Local administrative commands. Never logs credentials or rewrites the source vault."""

import argparse
import asyncio
import io
import json
import re
import subprocess
import sys
import zipfile
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any

import yaml
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from backend.app.config import settings
from backend.app.content_sync import atomic_bytes
from backend.app.database import get_session
from backend.app.ggb_archive import sanitize_ggb_archive
from backend.app.knowledge_schema import extract_frontmatter
from backend.app.library_models import LibraryAttachment
from backend.app.models import CanonicalNote, ChangeProposal, User
from backend.app.note_indexing import reindex_all_notes
from backend.app.rag import index_content
from backend.app.storage import save_attachment_bytes
from backend.app.workspace import invalidate_vectors, sync_approved


def is_excluded_vault_part(part: str) -> bool:
    """Return True for hidden `.` or non-published `_` entries (`_raw/`, `_pipeline/`)."""
    return part.startswith(".") or part.startswith("_")


def visible_files(root: Path) -> list[Path]:
    return sorted(
        p
        for p in root.rglob("*")
        if p.is_file()
        and not p.is_symlink()
        and not any(is_excluded_vault_part(part) for part in p.relative_to(root).parts)
        and not any(parent.is_symlink() for parent in p.parents if parent != root)
    )


def load_order_manifests(root: Path) -> dict[str, dict[str, Any]]:
    """Load all `_order.yaml` navigation manifests under non-excluded vault directories."""
    root = root.resolve()
    manifests: dict[str, dict[str, Any]] = {}
    candidates = [root / "_order.yaml"]
    for p in sorted(root.rglob("_order.yaml")):
        if p == root / "_order.yaml":
            continue
        rel_parts = p.relative_to(root).parts[:-1]
        if any(is_excluded_vault_part(part) for part in rel_parts):
            continue
        candidates.append(p)

    for order_file in candidates:
        if not order_file.is_file() or order_file.is_symlink():
            continue
        if any(parent.is_symlink() for parent in order_file.parents if parent != root):
            continue
        try:
            parsed = yaml.safe_load(order_file.read_text(encoding="utf-8"))
        except yaml.YAMLError:
            continue
        if not isinstance(parsed, dict):
            continue
        rel_dir = order_file.parent.relative_to(root).as_posix()
        key = "" if rel_dir == "." else rel_dir
        manifests[key] = {
            "title": str(parsed["title"]).strip() if isinstance(parsed.get("title"), str) else "",
            "book_slug": (
                str(parsed["book_slug"]).strip() if isinstance(parsed.get("book_slug"), str) else ""
            ),
            "entry": str(parsed["entry"]).strip() if isinstance(parsed.get("entry"), str) else "",
            "order": [
                str(item).strip()
                for item in (parsed.get("order") or [])
                if isinstance(item, (str, int, float)) and str(item).strip()
            ]
            if isinstance(parsed.get("order"), list)
            else [],
            "exclude": [
                str(item).strip()
                for item in (parsed.get("exclude") or [])
                if isinstance(item, (str, int, float)) and str(item).strip()
            ]
            if isinstance(parsed.get("exclude"), list)
            else [],
        }
    return manifests


def _strip_note_ext(name: str) -> str:
    if name.endswith(".md"):
        return name[:-3]
    if name.endswith(".ipynb"):
        return name[:-6]
    return name


def _matches_exclude(rel_parts: tuple[str, ...], manifests: dict[str, dict[str, Any]]) -> bool:
    for idx in range(len(rel_parts)):
        dir_key = "/".join(rel_parts[:idx])
        manifest = manifests.get(dir_key)
        if not manifest or not manifest.get("exclude"):
            continue
        excl = {_strip_note_ext(item) for item in manifest["exclude"]} | set(manifest["exclude"])
        part = rel_parts[idx]
        if part in excl or _strip_note_ext(part) in excl:
            return True
    return False


def _order_rank(item_name: str, order_list: list[str]) -> int | None:
    stem = _strip_note_ext(item_name)
    for idx, entry in enumerate(order_list):
        if entry == item_name or _strip_note_ext(entry) == stem:
            return idx
    return None


def _build_nav_meta(
    rel_parts: tuple[str, ...], manifests: dict[str, dict[str, Any]], effective_book: str
) -> dict[str, Any]:
    root_manifest = manifests.get("", {})
    ranks: list[int | None] = []
    folder_titles: dict[str, str] = {}

    for idx, part in enumerate(rel_parts):
        parent_key = "/".join(rel_parts[:idx])
        parent_manifest = manifests.get(parent_key, {})
        ranks.append(_order_rank(part, parent_manifest.get("order") or []))
        if idx < len(rel_parts) - 1:
            folder_key = "/".join(rel_parts[: idx + 1])
            folder_manifest = manifests.get(folder_key, {})
            if folder_manifest.get("title"):
                folder_titles[folder_key] = folder_manifest["title"]

    rel_posix = "/".join(rel_parts)
    entry_cfg = root_manifest.get("entry") or ""
    leaf_name = rel_parts[-1] if rel_parts else ""
    is_entry = bool(
        entry_cfg
        and (
            entry_cfg == rel_posix
            or _strip_note_ext(entry_cfg) == _strip_note_ext(rel_posix)
            or _strip_note_ext(entry_cfg) == _strip_note_ext(leaf_name)
        )
    )
    return {
        "book_title": root_manifest.get("title") or "",
        "book_slug": root_manifest.get("book_slug") or effective_book,
        "is_entry": is_entry,
        "ranks": ranks,
        "folder_titles": folder_titles,
    }


_CHAPTER_ID_RE = re.compile(r"^ch(\d+)-(.+)$", re.IGNORECASE)


def _humanize_chapter_id(chapter_id: str) -> str:
    """Fallback English chapter label when course.yaml omits title_en."""
    match = _CHAPTER_ID_RE.match(chapter_id.strip())
    if match:
        num = int(match.group(1))
        rest = " ".join(part.capitalize() for part in match.group(2).split("-") if part)
        return f"Ch {num}: {rest}" if rest else f"Ch {num}"
    return " ".join(part.capitalize() for part in chapter_id.split("-") if part) or chapter_id


def load_course_manifest(root: Path) -> dict[str, Any] | None:
    """Load UMKO v2.0 `course.yaml` manifest if present at the vault root."""
    root = root.resolve()
    course_file = root / "course.yaml"
    if not course_file.is_file() or course_file.is_symlink():
        return None
    try:
        parsed = yaml.safe_load(course_file.read_text(encoding="utf-8"))
    except yaml.YAMLError:
        return None
    if not isinstance(parsed, dict):
        return None

    raw_lang = str(parsed.get("lang") or "fa").strip().lower()
    lang = "en" if raw_lang == "en" else "fa"

    def _clean_slug_list(raw_list: Any) -> list[str]:
        if not isinstance(raw_list, list):
            return []
        return [
            str(item).strip()
            for item in raw_list
            if isinstance(item, (str, int, float)) and str(item).strip()
        ]

    chapters: list[dict[str, Any]] = []
    raw_chapters = parsed.get("chapters")
    if isinstance(raw_chapters, list):
        for ch in raw_chapters:
            if not isinstance(ch, dict):
                continue
            ch_id = str(ch.get("id") or "").strip()
            if not ch_id:
                continue
            direct_atoms = _clean_slug_list(ch.get("atoms"))
            groups: list[dict[str, Any]] = []
            flat_atoms = list(direct_atoms)
            raw_groups = ch.get("groups")
            if isinstance(raw_groups, list):
                for grp in raw_groups:
                    if not isinstance(grp, dict):
                        continue
                    grp_id = str(grp.get("id") or "").strip()
                    grp_atoms = _clean_slug_list(grp.get("atoms"))
                    if not grp_id:
                        continue
                    groups.append(
                        {
                            "id": grp_id,
                            "title_fa": str(grp.get("title_fa") or "").strip(),
                            "title_en": str(grp.get("title_en") or "").strip(),
                            "atoms": grp_atoms,
                        }
                    )
                    for a in grp_atoms:
                        if a not in flat_atoms:
                            flat_atoms.append(a)
            chapters.append(
                {
                    "id": ch_id,
                    "title_fa": str(ch.get("title_fa") or "").strip(),
                    "title_en": str(ch.get("title_en") or "").strip(),
                    "handout": str(ch.get("handout") or "").strip(),
                    "cheatsheet": str(ch.get("cheatsheet") or "").strip(),
                    "book_slug": str(ch.get("book_slug") or "").strip(),
                    "book_title_fa": str(ch.get("book_title_fa") or "").strip(),
                    "book_title_en": str(ch.get("book_title_en") or "").strip(),
                    "book_entry": str(ch.get("book_entry") or "").strip(),
                    "atoms": flat_atoms,
                    "direct_atoms": direct_atoms,
                    "groups": groups,
                }
            )

    exclude = _clean_slug_list(parsed.get("exclude"))

    return {
        "course_slug": str(parsed.get("course_slug") or "").strip(),
        "title_fa": str(parsed.get("title_fa") or "").strip(),
        "title_en": str(parsed.get("title_en") or "").strip(),
        "lang": lang,
        "overview": str(parsed.get("overview") or "").strip(),
        "exclude": exclude,
        "chapters": chapters,
    }


def _matches_course_exclude(rel_parts: tuple[str, ...], exclude_list: list[str]) -> bool:
    if not exclude_list:
        return False
    excl = {_strip_note_ext(item) for item in exclude_list} | set(exclude_list)
    rel_posix = "/".join(rel_parts)
    if rel_posix in excl or _strip_note_ext(rel_posix) in excl:
        return True
    for part in rel_parts:
        if part in excl or _strip_note_ext(part) in excl:
            return True
    return False


def _scan_course_vault(
    root: Path,
    course: dict[str, Any],
    book: str = "",
    *,
    slug_suffix: str | None = None,
    bilingual_peer: bool | None = None,
) -> list[dict[str, Any]]:
    course_lang = course["lang"]
    course_slug = course["course_slug"] or root.name
    effective_book = book or (f"{course_slug}-en" if course_lang == "en" else course_slug)
    effective_suffix = (
        slug_suffix if slug_suffix is not None else ("--en" if course_lang == "en" else "")
    )
    use_bilingual_peer = True if bilingual_peer is None else bool(bilingual_peer)

    if course_lang == "en":
        localized_book_title = course["title_en"]
    else:
        localized_book_title = course["title_fa"] or course["title_en"]

    chapter_ranks: dict[str, int] = {}
    chapter_titles: dict[str, str] = {}
    chapter_books: dict[str, tuple[str, str]] = {}
    book_entries_map: dict[str, tuple[str, str]] = {}
    item_ranks_by_chapter: dict[str, dict[str, int]] = {}
    item_group_by_chapter: dict[str, dict[str, tuple[str, str, int, int]]] = {}
    atom_to_chapter: dict[str, tuple[str, int, int]] = {}
    per_book_ch_index: dict[str, int] = {}

    for ch in course["chapters"]:
        ch_id = ch["id"]
        ch_raw_book = ch.get("book_slug") or ""
        if book:
            ch_book = effective_book
            ch_book_title = localized_book_title
        elif ch_raw_book:
            ch_book = f"{ch_raw_book}-en" if course_lang == "en" else ch_raw_book
            if course_lang == "en":
                ch_book_title = ch.get("book_title_en") or ch.get("book_title_fa") or ""
            else:
                ch_book_title = ch.get("book_title_fa") or ch.get("book_title_en") or ch_raw_book
        else:
            ch_book = effective_book
            ch_book_title = localized_book_title

        ch_idx = per_book_ch_index.get(ch_book, 0)
        per_book_ch_index[ch_book] = ch_idx + 1
        chapter_books[ch_id] = (ch_book, ch_book_title)
        if ch.get("book_entry"):
            b_entry = _strip_note_ext(ch["book_entry"])
            book_entries_map.setdefault(b_entry, (ch_book, ch_book_title))

        chapter_ranks[ch_id] = ch_idx
        if course_lang == "en":
            chapter_titles[ch_id] = ch["title_en"] or _humanize_chapter_id(ch_id)
        else:
            chapter_titles[ch_id] = ch["title_fa"] or ch["title_en"] or ch_id

        ranks_map: dict[str, int] = {}
        grp_map: dict[str, tuple[str, str, int, int]] = {}
        handout = ch["handout"]
        if handout:
            h_stem = _strip_note_ext(handout)
            ranks_map[h_stem] = 0
            atom_to_chapter.setdefault(h_stem, (ch_id, ch_idx, 0))

        groups = ch.get("groups") or []
        for grp_idx, grp in enumerate(groups, start=1):
            grp_id = grp["id"]
            grp_title = (
                (grp.get("title_en") or grp_id)
                if course_lang == "en"
                else (grp.get("title_fa") or grp.get("title_en") or grp_id)
            )
            for item_idx, atom in enumerate(grp.get("atoms") or []):
                a_stem = _strip_note_ext(atom)
                grp_map[a_stem] = (grp_id, grp_title, grp_idx, item_idx)
                atom_to_chapter.setdefault(a_stem, (ch_id, ch_idx, grp_idx * 100 + item_idx))

        direct_start = len(groups) + 1
        for atom_offset, atom in enumerate(ch.get("direct_atoms") or []):
            a_stem = _strip_note_ext(atom)
            if a_stem in grp_map:
                continue
            rank_val = direct_start + atom_offset
            ranks_map[a_stem] = rank_val
            atom_to_chapter.setdefault(a_stem, (ch_id, ch_idx, rank_val))

        cheatsheet = ch["cheatsheet"]
        if cheatsheet:
            c_stem = _strip_note_ext(cheatsheet)
            c_rank = direct_start + len(ch.get("direct_atoms") or [])
            ranks_map.setdefault(c_stem, c_rank)
            atom_to_chapter.setdefault(c_stem, (ch_id, ch_idx, c_rank))

        item_ranks_by_chapter[ch_id] = ranks_map
        item_group_by_chapter[ch_id] = grp_map

    overview_stem = _strip_note_ext(course["overview"]) if course["overview"] else ""
    order_manifests = load_order_manifests(root)
    notes: list[dict[str, Any]] = []

    for path in visible_files(root):
        suffix = path.suffix.lower()
        if suffix not in {".md", ".excalidraw", ".canvas", ".ipynb"}:
            continue
        rel_parts = path.relative_to(root).parts
        if _matches_course_exclude(rel_parts, course["exclude"]):
            continue
        if order_manifests and _matches_exclude(rel_parts, order_manifests):
            continue

        data = path.read_bytes()
        max_bytes = 10_000_000 if suffix == ".ipynb" else 2_000_000
        if len(data) > max_bytes:
            raise ValueError("Markdown file exceeds the supported size")
        raw = data.decode("utf-8")
        relative = path.relative_to(root).as_posix()

        fm, _ = extract_frontmatter(raw) if suffix == ".md" else ({}, raw)
        fm_slug = str(fm.get("slug") or "").strip() or path.stem
        raw_note_lang = str(fm.get("lang") or course_lang or "fa").strip().lower()
        note_lang = "en" if raw_note_lang == "en" else "fa"

        slug = f"{fm_slug}{effective_suffix}"
        if use_bilingual_peer:
            peer_slug = fm_slug if effective_suffix else f"{fm_slug}--en"
        else:
            peer_slug = ""

        title_fa = str(fm.get("title_fa") or "").strip()
        title_en = str(fm.get("title_en") or "").strip()
        if suffix == ".excalidraw":
            title = path.name
        elif note_lang == "en":
            title = title_en or title_fa or path.stem
        else:
            title = title_fa or title_en or path.stem

        is_course_entry = bool(
            overview_stem
            and (
                fm_slug == overview_stem
                or path.stem == overview_stem
                or _strip_note_ext(relative) == overview_stem
            )
        )
        custom_entry_info = (
            None
            if book
            else book_entries_map.get(fm_slug) or book_entries_map.get(path.stem)
        )
        is_entry = is_course_entry or (custom_entry_info is not None)

        folder_titles: dict[str, str] = {}
        ranks: list[int | None]
        note_book = effective_book
        note_book_title = localized_book_title
        note_relative = relative

        if custom_entry_info is not None:
            note_book, note_book_title = custom_entry_info
            chapter_slug = "overview"
            ranks = [-1]
        elif is_course_entry:
            chapter_slug = "overview"
            ranks = [-1]
        elif len(rel_parts) > 1:
            ch_id = rel_parts[0]
            chapter_slug = ch_id
            if ch_id in chapter_books:
                note_book, note_book_title = chapter_books[ch_id]
            ch_rank = chapter_ranks.get(ch_id)
            ch_grp_map = item_group_by_chapter.get(ch_id, {})
            grp_info = ch_grp_map.get(fm_slug) or ch_grp_map.get(path.stem)
            if grp_info is not None:
                grp_id, grp_title, grp_rank, item_rank = grp_info
                ranks = [ch_rank, grp_rank, item_rank]
                note_relative = f"{ch_id}/{grp_id}/{path.name}"
                if ch_id in chapter_titles:
                    folder_titles[ch_id] = chapter_titles[ch_id]
                folder_titles[f"{ch_id}/{grp_id}"] = grp_title
            else:
                ch_item_map = item_ranks_by_chapter.get(ch_id, {})
                item_rank = ch_item_map.get(fm_slug)
                if item_rank is None:
                    item_rank = ch_item_map.get(path.stem)
                ranks = [ch_rank, item_rank]
                if ch_id in chapter_titles:
                    folder_titles[ch_id] = chapter_titles[ch_id]
        else:
            mapped = atom_to_chapter.get(fm_slug) or atom_to_chapter.get(path.stem)
            if mapped is not None:
                ch_id, ch_rank, _item_rank = mapped
                chapter_slug = ch_id
                if ch_id in chapter_books:
                    note_book, note_book_title = chapter_books[ch_id]
                ranks = [ch_rank]
            else:
                chapter_slug = "Index" if note_lang == "en" else "فهرست"
                ranks = [None]

        note_kind = str(fm.get("kind") or "").strip()
        rel_proves = fm.get("rel_proves")
        skip_in_pager = bool(
            note_kind == "proof"
            and (
                (isinstance(rel_proves, list) and len(rel_proves) > 0)
                or (isinstance(rel_proves, str) and bool(rel_proves.strip()))
            )
        )

        render_meta: dict[str, Any] = {
            "lang": note_lang,
            "kind": note_kind,
            "canonical_slug": fm_slug,
            "peer_slug": peer_slug,
            "title_fa": title_fa,
            "title_en": title_en,
            "slogan_fa": str(fm.get("slogan_fa") or "").strip(),
            "slogan_en": str(fm.get("slogan_en") or "").strip(),
            "uid": str(fm.get("uid") or "").strip(),
            "nav": {
                "book_title": note_book_title,
                "book_slug": note_book,
                "is_entry": is_entry,
                "skip_in_pager": skip_in_pager,
                "ranks": ranks,
                "folder_titles": folder_titles,
            },
        }

        notes.append(
            {
                "slug": slug,
                "title": title,
                "book_slug": note_book,
                "chapter_slug": chapter_slug,
                "relative_path": f"{note_book}/{note_relative}",
                "current_content": raw,
                "current_hash": sha256(data).hexdigest(),
                "render_meta": render_meta,
            }
        )
    return notes


def scan_vault(
    root: Path,
    prefix: str,
    book: str = "",
    *,
    slug_suffix: str | None = None,
    bilingual_peer: bool | None = None,
) -> list[dict[str, Any]]:
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Use an existing vault directory, not a symlink")
    root = root.resolve()

    course = load_course_manifest(root)
    if course is not None:
        return _scan_course_vault(
            root,
            course,
            book=book,
            slug_suffix=slug_suffix,
            bilingual_peer=bilingual_peer,
        )

    manifests = load_order_manifests(root)
    root_book_slug = manifests.get("", {}).get("book_slug") or ""
    effective_book = book or root_book_slug or "ریاضی۱"

    notes: list[dict[str, Any]] = []
    for path in visible_files(root):
        suffix = path.suffix.lower()
        if suffix not in {".md", ".excalidraw", ".canvas", ".ipynb"}:
            continue
        rel_parts = path.relative_to(root).parts
        if _matches_exclude(rel_parts, manifests):
            continue
        data = path.read_bytes()
        max_bytes = 10_000_000 if suffix == ".ipynb" else 2_000_000
        if len(data) > max_bytes:
            raise ValueError("Markdown file exceeds the supported size")
        raw = data.decode("utf-8")
        relative = path.relative_to(root).as_posix()
        slug = (
            prefix + "-index"
            if relative == "index.md"
            else prefix + "-" + sha256(relative.encode()).hexdigest()[:16]
        )
        notes.append(
            {
                "slug": slug,
                "title": path.name if path.suffix.lower() == ".excalidraw" else path.stem,
                "book_slug": effective_book,
                "chapter_slug": rel_parts[0] if "/" in relative else "فهرست",
                "relative_path": root.name + "/" + relative,
                "current_content": raw,
                "current_hash": sha256(data).hexdigest(),
                "render_meta": {"nav": _build_nav_meta(rel_parts, manifests, effective_book)},
            }
        )
    return notes


ASSET_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".svg",
    ".ggb",
    ".pdf",
    ".canvas",
    ".mp3",
    ".wav",
    ".ogg",
    ".m4a",
    ".mp4",
    ".webm",
    ".ogv",
}


def copy_assets(root: Path, update: bool = False) -> int:
    vault_root_cfg = settings.vault_assets_dir.strip()
    if vault_root_cfg:
        assets_base = Path(vault_root_cfg)
        assets_base.mkdir(parents=True, exist_ok=True)
        dest_root = assets_base / root.name
        manifest = assets_base / "manifest.json"
        prefix = "vault/"
    else:
        public = Path(__file__).resolve().parents[2] / "frontend/public"
        assets_base = public / "vault"
        dest_root = assets_base / root.name
        manifest = public.parent / "src/lib/vault-assets.json"
        prefix = "vault/"

    manifests = load_order_manifests(root.resolve()) if root.is_dir() else {}
    course = load_course_manifest(root.resolve()) if root.is_dir() else None
    course_exclude = course["exclude"] if course else []
    count = 0
    for path in visible_files(root):
        if path.suffix.lower() not in ASSET_EXTENSIONS:
            continue
        rel_parts = path.relative_to(root).parts
        if course_exclude and _matches_course_exclude(rel_parts, course_exclude):
            continue
        if manifests and _matches_exclude(rel_parts, manifests):
            continue
        destination = dest_root / path.relative_to(root)
        if any(p.is_symlink() for p in [destination, *destination.parents]):
            raise ValueError("Asset destination contains a symlink")
        data = path.read_bytes()
        if path.suffix.lower() == ".ggb":
            if len(data) > 5_000_000:
                raise ValueError("GeoGebra file exceeds the supported size")
            if zipfile.is_zipfile(io.BytesIO(data)):
                data = sanitize_ggb_archive(data)
        if destination.exists() and destination.read_bytes() != data:
            if not update:
                raise ValueError("Existing asset differs; import will not overwrite it")
            atomic_bytes(destination, data)
            count += 1
            continue
        destination.parent.mkdir(parents=True, exist_ok=True)
        if not destination.exists():
            atomic_bytes(destination, data)
        count += 1
    assets = [
        f"{prefix}{p.relative_to(assets_base).as_posix()}"
        for p in visible_files(assets_base)
        if p != manifest
    ]
    manifest.write_text(json.dumps(assets, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return count


def verify_vault_labs(root: Path) -> None:
    """Run pre-publish GeoGebra compiler on `root`; raise ValueError if any lab fails."""
    repo_root = Path(__file__).resolve().parents[2]
    compiler = repo_root / "tools" / "garden" / "compile_labs.mjs"
    if not compiler.exists():
        raise ValueError(f"GeoGebra compiler not found at {compiler}")
    proc = subprocess.run(
        ["node", str(compiler), str(root), "--json"],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        summary = (proc.stderr or proc.stdout or "").strip()
        try:
            data = json.loads(proc.stdout)
            errs = [d for d in data.get("diagnostics", []) if d.get("severity") == "error"]
            if errs:
                lines = [
                    f"  - {e.get('file')}:{e.get('line')} ({e.get('labId')}): {e.get('message')}"
                    for e in errs[:10]
                ]
                summary = "\n".join(lines)
        except Exception:
            pass
        print(f"Pre-publish GeoGebra verification failed:\n{summary}", file=sys.stderr)
        raise ValueError("Pre-publish GeoGebra lab compilation failed")


async def run(args: argparse.Namespace) -> None:
    if args.command == "import-vault" and getattr(args, "verify_labs", False):
        verify_vault_labs(Path(args.path))
    async with asynccontextmanager(get_session)() as db:
        if args.command == "import-vault":
            root = Path(args.path)
            notes = scan_vault(
                root,
                args.prefix,
                args.book,
                slug_suffix=getattr(args, "slug_suffix", None),
                bilingual_peer=getattr(args, "bilingual_peer", None),
            )
            update_mode = bool(getattr(args, "update", False))
            added = updated = unchanged = conflicts = 0
            for note in notes:
                existing = await db.scalar(
                    select(CanonicalNote).where(
                        CanonicalNote.relative_path == note["relative_path"]
                    )
                )
                if existing is None and update_mode:
                    existing = await db.scalar(
                        select(CanonicalNote).where(CanonicalNote.slug == note["slug"])
                    )
                if existing is not None:
                    note_render_meta = note.get("render_meta") or {}
                    if existing.current_hash == note["current_hash"]:
                        if update_mode and (
                            existing.title != note["title"]
                            or existing.book_slug != note["book_slug"]
                            or existing.chapter_slug != note["chapter_slug"]
                            or existing.relative_path != note["relative_path"]
                            or getattr(existing, "render_meta", None) != note_render_meta
                        ):
                            existing.title = note["title"]
                            existing.book_slug = note["book_slug"]
                            existing.chapter_slug = note["chapter_slug"]
                            existing.relative_path = note["relative_path"]
                            existing.render_meta = note_render_meta
                            existing.updated_at = datetime.now(UTC)
                            updated += 1
                        else:
                            unchanged += 1
                    elif update_mode:
                        existing.title = note["title"]
                        existing.book_slug = note["book_slug"]
                        existing.chapter_slug = note["chapter_slug"]
                        existing.relative_path = note["relative_path"]
                        existing.current_content = note["current_content"]
                        existing.current_hash = note["current_hash"]
                        existing.render_meta = note_render_meta
                        existing.updated_at = datetime.now(UTC)
                        await invalidate_vectors(db, existing.id, None)
                        updated += 1
                    else:
                        conflicts += 1
                    continue
                inserted = await db.scalar(
                    insert(CanonicalNote)
                    .values(**note)
                    .on_conflict_do_nothing(index_elements=["slug"])
                    .returning(CanonicalNote.id)
                )
                added += int(inserted is not None)
                conflicts += int(inserted is None)
            count = copy_assets(root, update=update_mode)
            index_stats = {"notes": 0, "edges": 0}
            if (added or updated) and hasattr(db, "scalars") and hasattr(db, "execute"):
                if hasattr(db, "flush"):
                    await db.flush()
                index_stats = await reindex_all_notes(db)
            await db.commit()
            print(
                json.dumps(
                    {
                        "added": added,
                        "updated": updated,
                        "unchanged": unchanged,
                        "conflicts": conflicts,
                        "assets": count,
                        "indexed_notes": index_stats["notes"],
                        "indexed_edges": index_stats["edges"],
                    },
                    ensure_ascii=False,
                )
            )
        elif args.command == "set-role":
            user = await db.scalar(select(User).where(User.email == args.email.lower()))
            if user is None:
                raise ValueError("Register the account before changing its role")
            user.role = args.role
            await db.commit()
            print("Role updated")
        elif args.command == "index":
            query = select(CanonicalNote).order_by(CanonicalNote.slug)
            if args.slug:
                query = query.where(CanonicalNote.slug == args.slug)
            notes_to_index = (await db.scalars(query)).all()
            for note_to_index in notes_to_index:
                total = await index_content(
                    db, note_to_index.id, note_to_index.current_content, None
                )
                print(f"{note_to_index.slug}: {total} chunks")
        elif args.command == "export":
            pending = (
                await db.scalars(
                    select(ChangeProposal)
                    .where(
                        ChangeProposal.status == "approved", ChangeProposal.sync_status != "synced"
                    )
                    .order_by(ChangeProposal.reviewed_at)
                )
            ).all()
            for p in pending:
                note_model = await db.scalar(
                    select(CanonicalNote).where(CanonicalNote.id == p.note_id)
                )
                if note_model:
                    await sync_approved(db, p, note_model)
                    print(f"{p.id}: {p.sync_status}")
                    if p.sync_status != "synced":
                        break
        elif args.command == "reindex-notes":
            stats = await reindex_all_notes(db)
            await db.commit()
            print(json.dumps(stats, ensure_ascii=False))
        elif args.command == "migrate-attachments":
            if not settings.attachments_dir:
                raise ValueError("ATTACHMENTS_DIR must be configured before migrating attachments")
            rows = (
                await db.scalars(
                    select(LibraryAttachment).where(LibraryAttachment.data.is_not(None))
                )
            ).all()
            migrated = 0
            for att in rows:
                if att.data is None:
                    continue
                key, digest_hex, size_bytes = save_attachment_bytes(
                    settings.attachments_dir, att.data
                )
                att.storage_key = key
                att.sha256 = digest_hex
                att.size_bytes = size_bytes
                att.data = None
                migrated += 1
            await db.commit()
            print(json.dumps({"migrated": migrated}, ensure_ascii=False))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    importer = sub.add_parser("import-vault")
    importer.add_argument("path")
    importer.add_argument("--prefix", default="math1")
    importer.add_argument("--book", default="")
    importer.add_argument(
        "--slug-suffix",
        default=None,
        help=(
            "Optional slug suffix for localized imports, e.g. '--en' "
            "(auto from course.yaml when omitted)"
        ),
    )
    importer.add_argument(
        "--bilingual-peer",
        action=argparse.BooleanOptionalAction,
        default=None,
        help="Attach bilingual peer_slug metadata (enabled by default for course.yaml vaults)",
    )
    importer.add_argument(
        "--update",
        action="store_true",
        help="Update existing canonical notes and vault assets in place",
    )
    importer.add_argument(
        "--verify-labs",
        action="store_true",
        help="Run pre-publish GeoGebra compiler across the vault before mutating the database",
    )
    role = sub.add_parser("set-role")
    role.add_argument("email")
    role.add_argument("role", choices=["student", "author", "admin"])
    index = sub.add_parser("index")
    index.add_argument("--slug")
    sub.add_parser("export")
    sub.add_parser("reindex-notes")
    sub.add_parser("migrate-attachments")
    try:
        asyncio.run(run(parser.parse_args()))
    except (ValueError, OSError, HTTPException):
        parser.exit(
            1, "Operation failed; verify configuration and conflicts. Source files unchanged.\n"
        )


if __name__ == "__main__":
    main()
