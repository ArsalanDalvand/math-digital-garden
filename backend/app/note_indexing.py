"""Populate flexible PostgreSQL frontmatter JSONB, tsvector, and note_edges."""

from __future__ import annotations

from collections.abc import Callable, Iterable
from typing import Any
from uuid import UUID

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.jupyter import extract_ipynb_index_data, is_ipynb_content
from backend.app.knowledge_schema import (
    extract_frontmatter,
    extract_note_edges,
    normalize_lookup_key,
)
from backend.app.models import CanonicalNote, NoteEdge


def _str_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(v).strip() for v in value if isinstance(v, (str, int, float)) and str(v).strip()]


def _note_locale(note: Any, fm: dict[str, Any] | None = None) -> str:
    """Infer note locale ('en' or 'fa') from render_meta, slug suffix, or frontmatter."""
    render_meta = getattr(note, "render_meta", None)
    if isinstance(render_meta, dict):
        rm_lang = render_meta.get("lang")
        if isinstance(rm_lang, str) and rm_lang.strip().lower() in {"fa", "en"}:
            return rm_lang.strip().lower()
    slug = str(getattr(note, "slug", "") or "")
    if slug.endswith("--en"):
        return "en"
    if isinstance(fm, dict):
        fm_lang = fm.get("lang")
        if isinstance(fm_lang, str) and fm_lang.strip().lower() in {"fa", "en"}:
            return fm_lang.strip().lower()
    return "fa"


def _build_lookup_tables(
    notes: Iterable[Any],
) -> tuple[
    dict[str, str],
    dict[str, str],
    set[str],
    dict[str, dict[str, str]],
    dict[str, set[str]],
]:
    exact_slugs: dict[str, str] = {}
    global_exact: dict[str, str] = {}
    global_ambiguous: set[str] = set()
    lang_exact: dict[str, dict[str, str]] = {"fa": {}, "en": {}}
    lang_ambiguous: dict[str, set[str]] = {"fa": set(), "en": set()}

    def register_into(
        table: dict[str, str],
        ambig: set[str],
        candidate: str,
        slug: str,
        *,
        allow_override: bool = False,
    ) -> None:
        key = normalize_lookup_key(candidate)
        if not key:
            return
        if allow_override:
            table[key] = slug
            ambig.discard(key)
            return
        if key in table and table[key] != slug:
            ambig.add(key)
        else:
            table[key] = slug

    prepared: list[tuple[Any, dict[str, Any], str]] = []
    for note in notes:
        fm = getattr(note, "frontmatter", None) or {}
        if not fm and getattr(note, "current_content", None):
            fm, _ = extract_frontmatter(note.current_content)
        prepared.append((note, fm, _note_locale(note, fm)))

    # First register non-ambiguous secondary keys (titles, stems, relative paths, aliases)
    for note, fm, lang in prepared:
        slug = note.slug
        l_exact = lang_exact.setdefault(lang, {})
        l_ambig = lang_ambiguous.setdefault(lang, set())

        def reg_secondary(
            candidate: str,
            _slug: str = slug,
            _l_exact: dict[str, str] = l_exact,
            _l_ambig: set[str] = l_ambig,
        ) -> None:
            register_into(global_exact, global_ambiguous, candidate, _slug)
            register_into(_l_exact, _l_ambig, candidate, _slug)

        title = getattr(note, "title", "") or ""
        rel_path = getattr(note, "relative_path", "") or ""
        if title:
            reg_secondary(title)
        if rel_path:
            if rel_path.endswith(".md"):
                no_ext = rel_path[:-3]
            elif rel_path.endswith(".ipynb"):
                no_ext = rel_path[:-6]
            else:
                no_ext = rel_path
            parts = no_ext.split("/")
            if len(parts) > 1:
                reg_secondary("/".join(parts[1:]))
            reg_secondary(no_ext)
            stem = parts[-1]
            if stem:
                reg_secondary(stem)
        for alias in _str_list(fm.get("aliases")):
            reg_secondary(alias)
        title_fa = fm.get("title_fa")
        if isinstance(title_fa, str) and title_fa:
            reg_secondary(title_fa)
        title_en = fm.get("title_en")
        if isinstance(title_en, str) and title_en:
            reg_secondary(title_en)

    # Exact canonical slugs and UIDs always win cleanly (preferring canonical non-'--en'
    # entries in the global table so Persian links never get hijacked by '--en' peers)
    for note, fm, lang in prepared:
        slug = note.slug
        l_exact = lang_exact.setdefault(lang, {})
        l_ambig = lang_ambiguous.setdefault(lang, set())

        slug_key = normalize_lookup_key(slug)
        if slug_key:
            exact_slugs[slug_key] = slug
        notes_slug_key = normalize_lookup_key(f"notes/{slug}")
        if notes_slug_key:
            exact_slugs[notes_slug_key] = slug

        register_into(global_exact, global_ambiguous, slug, slug, allow_override=True)
        register_into(global_exact, global_ambiguous, f"notes/{slug}", slug, allow_override=True)
        register_into(l_exact, l_ambig, slug, slug, allow_override=True)
        register_into(l_exact, l_ambig, f"notes/{slug}", slug, allow_override=True)

        is_en_peer = slug.endswith("--en") or lang == "en"

        fm_slug = fm.get("slug")
        if isinstance(fm_slug, str) and fm_slug.strip():
            register_into(l_exact, l_ambig, fm_slug, slug, allow_override=True)
            fm_key = normalize_lookup_key(fm_slug)
            has_canonical = fm_key in global_exact and not global_exact[fm_key].endswith("--en")
            if not (is_en_peer and has_canonical):
                register_into(global_exact, global_ambiguous, fm_slug, slug, allow_override=True)

        uid = fm.get("uid")
        if isinstance(uid, str) and uid:
            register_into(l_exact, l_ambig, uid, slug, allow_override=True)
            uid_key = normalize_lookup_key(uid)
            has_canonical_uid = (
                uid_key in global_exact and not global_exact[uid_key].endswith("--en")
            )
            if not (is_en_peer and has_canonical_uid):
                register_into(global_exact, global_ambiguous, uid, slug, allow_override=True)

    return exact_slugs, global_exact, global_ambiguous, lang_exact, lang_ambiguous


def build_note_lookup(
    notes: Iterable[Any], *, preferred_lang: str | None = None
) -> Callable[[str], str | None]:
    """Build deterministic target-name resolver matching frontend wikilink resolution."""
    exact_slugs, global_exact, global_ambiguous, lang_exact, lang_ambiguous = _build_lookup_tables(
        notes
    )
    pref = (
        preferred_lang.strip().lower()
        if isinstance(preferred_lang, str) and preferred_lang.strip()
        else None
    )

    def resolve(target: str) -> str | None:
        clean = target.strip()
        if clean.startswith("/"):
            clean = clean[1:]
        key = normalize_lookup_key(clean)
        if not key:
            return None
        if pref == "en":
            en_slug = exact_slugs.get(f"{key}--en")
            if en_slug is not None:
                return en_slug
            en_table = lang_exact.get("en", {})
            en_ambig = lang_ambiguous.get("en", set())
            if key not in en_ambig and key in en_table:
                return en_table[key]
        elif pref:
            p_table = lang_exact.get(pref, {})
            p_ambig = lang_ambiguous.get(pref, set())
            if key not in p_ambig and key in p_table:
                return p_table[key]
        if key in exact_slugs:
            return exact_slugs[key]
        if key in global_ambiguous:
            return None
        return global_exact.get(key)

    return resolve


def build_search_text(
    note_title: str, book_slug: str, chapter_slug: str, fm: dict[str, Any], body: str
) -> str:
    tokens = [
        note_title,
        book_slug,
        chapter_slug,
        str(fm.get("title_fa") or ""),
        str(fm.get("title_en") or ""),
        str(fm.get("slogan_fa") or ""),
        str(fm.get("slogan_en") or ""),
        " ".join(_str_list(fm.get("tags"))),
        " ".join(_str_list(fm.get("aliases"))),
        body,
    ]
    return "\n".join(part for part in tokens if part)


async def sync_note_index(
    db: AsyncSession,
    note: CanonicalNote,
    resolve_slug: Callable[[str], str | None],
    slug_to_id: dict[str, UUID],
) -> int:
    """Update a note's JSONB frontmatter, tsvector, and outgoing note_edges rows."""
    if is_ipynb_content(note.current_content):
        fm, body, ipynb_links = extract_ipynb_index_data(note.current_content)
        edge_triples = extract_note_edges("", fm, resolve_slug=resolve_slug, current_slug=note.slug)
        for target in ipynb_links:
            resolved = resolve_slug(target)
            if resolved and resolved != note.slug:
                edge_triples.append((resolved, "wikilink", "wikilink"))
    else:
        fm, body = extract_frontmatter(note.current_content)
        edge_triples = extract_note_edges(
            note.current_content,
            fm,
            resolve_slug=resolve_slug,
            current_slug=note.slug,
        )
    note.frontmatter = fm
    search_text = build_search_text(note.title, note.book_slug, note.chapter_slug, fm, body)

    try:
        dialect_name = db.get_bind().dialect.name
    except Exception:
        dialect_name = "postgresql"

    update_values: dict[str, Any] = {"frontmatter": fm}
    if dialect_name == "postgresql":
        update_values["search_vector"] = func.to_tsvector("simple", search_text)

    await db.execute(
        update(CanonicalNote)
        .where(CanonicalNote.id == note.id)
        .values(**update_values)
    )

    await db.execute(delete(NoteEdge).where(NoteEdge.source_note_id == note.id))
    rows_to_insert: list[dict[str, Any]] = []
    seen_edges: set[tuple[UUID, str, str]] = set()
    for target_slug, rel_type, edge_source in edge_triples:
        target_id = slug_to_id.get(target_slug)
        if target_id is None or target_id == note.id:
            continue
        key = (target_id, rel_type, edge_source)
        if key in seen_edges:
            continue
        seen_edges.add(key)
        rows_to_insert.append(
            {
                "source_note_id": note.id,
                "target_note_id": target_id,
                "relation_type": rel_type,
                "edge_source": edge_source,
            }
        )

    if rows_to_insert:
        if dialect_name == "postgresql":
            await db.execute(
                pg_insert(NoteEdge)
                .values(rows_to_insert)
                .on_conflict_do_nothing(constraint="uq_note_edges_quad")
            )
        else:
            await db.execute(insert(NoteEdge).values(rows_to_insert))
    return len(rows_to_insert)


async def reindex_all_notes(db: AsyncSession) -> dict[str, int]:
    """Recompute frontmatter JSONB, search_vector, and note_edges across all canonical notes."""
    notes = (
        await db.scalars(select(CanonicalNote).order_by(CanonicalNote.slug))
    ).all()
    if not notes:
        return {"notes": 0, "edges": 0}

    exact_slugs, global_exact, global_ambiguous, lang_exact, lang_ambiguous = _build_lookup_tables(
        notes
    )

    def make_resolver(pref: str) -> Callable[[str], str | None]:
        def resolve(target: str) -> str | None:
            clean = target.strip()
            if clean.startswith("/"):
                clean = clean[1:]
            key = normalize_lookup_key(clean)
            if not key:
                return None
            if pref == "en":
                en_slug = exact_slugs.get(f"{key}--en")
                if en_slug is not None:
                    return en_slug
                en_table = lang_exact.get("en", {})
                en_ambig = lang_ambiguous.get("en", set())
                if key not in en_ambig and key in en_table:
                    return en_table[key]
            else:
                p_table = lang_exact.get(pref, {})
                p_ambig = lang_ambiguous.get(pref, set())
                if key not in p_ambig and key in p_table:
                    return p_table[key]
            if key in exact_slugs:
                return exact_slugs[key]
            if key in global_ambiguous:
                return None
            return global_exact.get(key)

        return resolve

    resolvers = {"fa": make_resolver("fa"), "en": make_resolver("en")}
    slug_to_id = {note.slug: note.id for note in notes}

    total_edges = 0
    for note in notes:
        fm = getattr(note, "frontmatter", None) or {}
        raw_content = getattr(note, "current_content", None)
        if not fm and raw_content and not is_ipynb_content(raw_content):
            fm, _ = extract_frontmatter(raw_content)
        locale = _note_locale(note, fm)
        total_edges += await sync_note_index(db, note, resolvers[locale], slug_to_id)

    return {"notes": len(notes), "edges": total_edges}
