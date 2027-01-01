"""UMKO-Native Bilingual LaTeX & Sandboxed PDF Exporter (`garden export-tex`).

Publication-grade XeLaTeX/XePersian book generator inspired by `atomathix-latex`:
  - Full bilingual mode (`fa` with XePersian RTL + Vazirmatn/Sahel + DejaVu Sans Mono,
    and `en` with native LTR TeX Gyre Pagella / Latin Modern + zero Persian leakage)
  - Respects `course.yaml` (v2.0) multi-book parts (`book_slug`, `book_entry` like
    `rudin-overview`), `--book <slug>` standalone filtering, and legacy `_order.yaml`
  - Quote/bracket-balanced UMKO v2.0 directive parser (zero leaked distractors!)
  - Pre-rendered high-DPI GeoGebra & Mermaid PNG posters + scannable QR codes
  - Non-nested, 100% page-breakable ``umkoboxdepth`` box system (zero `tcolorbox` overfulls)
  - TikZ mathematical-graph cover page, circular badge chapter openers, clean running headers
  - Supports `--mode full` and `--mode cheatsheet` + sandboxed `xelatex -no-shell-escape`
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import yaml

from tools.garden.contracts import is_excluded_path

UMKO_EXPORT_LUA = Path(__file__).resolve().parent / "filters" / "umko_export.lua"

_FRONTMATTER_RE = re.compile(r"\A---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)")
_PROTECTED_SPLIT_RE = re.compile(
    r"(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`|\$\$[\s\S]*?\$\$|(?<!\\)\$[^\n$]+?(?<!\\)\$)"
)
_CHEATSHEET_ANCHORS = frozenset(
    {"definition", "property", "statement", "axiom", "pitfall", "counterexample"}
)
_DIR_CLOSE_RE = re.compile(r"^[ \t]*(:{3,})[ \t]*$")

_V2_BOX_DIRECTIVES = frozenset(
    {
        "definition",
        "axiom",
        "property",
        "theorem",
        "lemma",
        "corollary",
        "proof",
        "algorithm",
        "pitfall",
        "solution",
        "answer",
        "remark",
        "abstract",
        "summary",
        "tldr",
        "note",
        "seealso",
        "info",
        "todo",
        "tip",
        "hint",
        "important",
        "success",
        "check",
        "done",
        "question",
        "help",
        "faq",
        "warning",
        "caution",
        "attention",
        "failure",
        "fail",
        "missing",
        "danger",
        "error",
        "bug",
        "example",
        "quote",
        "cite",
        "warrant",
        "quick-check",
    }
)


@dataclass
class ExportTexResult:
    master_tex_path: str
    section_tex_files: list[str]
    pdf_path: str | None
    notes_exported: int
    mode: str


@dataclass
class BookPart:
    book_slug: str
    title: str
    subtitle: str
    chapters: list[tuple[str, list[Path], bool]]


def _escape_tex(text: str) -> str:
    out = text
    for ch, rep in (
        ("\\", r"\textbackslash{}"),
        ("&", r"\&"),
        ("%", r"\%"),
        ("$", r"\$"),
        ("#", r"\#"),
        ("_", r"\_"),
        ("{", r"\{"),
        ("}", r"\}"),
    ):
        out = out.replace(ch, rep)
    return out


def _clean_chapter_heading(raw_title: str, lang: str) -> str:
    """Strip redundant leading 'فصل ۱ ' / 'Chapter 1: ' / 'Rudin Ch 1 — ' prefixes."""
    t = raw_title.strip()
    if lang == "en":
        m = re.match(r"^Rudin\s+Ch(?:apter)?\.?\s*(\d+)\s*[—–\-:]\s*(.+)$", t, re.IGNORECASE)
        if m:
            return f"{m.group(2).strip()} (Rudin Ch. {m.group(1)})"
        t = re.sub(r"^Chapter\s+\d+\s*[—–\-:]\s*", "", t, flags=re.IGNORECASE)
        return t.strip()
    m = re.match(r"^فصل\s+([۰-۹0-9]+)\s+رودین\s*[—–\-:]\s*(.+)$", t)
    if m:
        return f"{m.group(2).strip()} (فصل {m.group(1)} رودین)"
    t = re.sub(r"^فصل\s+[۰-۹0-9]+\s*[—–\-:]?\s*", "", t)
    return t.strip()


def _detect_font_dir(font_family: str, explicit_font_dir: Path | None = None) -> Path | None:
    if explicit_font_dir and explicit_font_dir.is_dir():
        return explicit_font_dir
    home = Path.home()
    if font_family == "sahel":
        candidates = [
            home / ".local" / "share" / "fonts" / "Sahel",
            home / ".local" / "share" / "fonts" / "github-ahmadrasouli-dev-Fonts",
            home / ".local" / "share" / "fonts",
            Path("/usr/share/fonts/sahel"),
        ]
        for cand in candidates:
            if cand.is_dir() and (cand / "Sahel.ttf").is_file():
                return cand
    candidates = [
        home / ".local" / "share" / "fonts" / "Vazirmatn" / "static",
        home / ".local" / "share" / "fonts" / "github-ahmadrasouli-dev-Fonts",
        home / ".local" / "share" / "fonts" / "static",
        Path("/usr/share/fonts/vazirmatn"),
        Path("/usr/share/fonts/truetype/vazirmatn"),
    ]
    for cand in candidates:
        if cand.is_dir() and (cand / "Vazirmatn-Regular.ttf").is_file():
            return cand
    return None


def _detect_mono_font_files() -> tuple[Path | None, Path | None]:
    candidates = [
        Path("/usr/share/fonts/texlive-dejavu"),
        Path("/usr/share/fonts/truetype/dejavu"),
        Path("/usr/share/fonts/dejavu"),
    ]
    for d in candidates:
        reg = d / "DejaVuSansMono.ttf"
        if reg.is_file():
            bold = d / "DejaVuSansMono-Bold.ttf"
            return reg, bold if bold.is_file() else reg
    return None, None


def _parse_dir_attrs(attr_str: str) -> tuple[str, dict[str, str], set[str]]:
    anchor_id = ""
    kv: dict[str, str] = {}
    flags: set[str] = set()
    if not attr_str:
        return anchor_id, kv, flags
    # Extract key="value" / key='value' / key=token FIRST so # or words inside quotes
    # are not mistaken for anchor IDs or bare flags.
    quoted_spans: list[tuple[int, int]] = []
    for m in re.finditer(
        r'([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|\'((?:\\.|[^\'\\])*)\'|([^\s}]+))',
        attr_str,
    ):
        quoted_spans.append(m.span())
        if m.group(2) is not None:
            val = m.group(2)
        elif m.group(3) is not None:
            val = m.group(3)
        else:
            val = m.group(4)
        kv[m.group(1)] = val or ""

    chars = list(attr_str)
    for s, e in quoted_spans:
        for i in range(s, e):
            chars[i] = " "
    cleaned = "".join(chars)

    id_m = re.search(r"#([a-zA-Z0-9_-]+)", cleaned)
    if id_m:
        anchor_id = id_m.group(1)
        cleaned = cleaned[: id_m.start()] + " " + cleaned[id_m.end() :]
    for tok in cleaned.split():
        flags.add(tok)
    return anchor_id, kv, flags


def _parse_directive_open_line(line: str) -> tuple[int, str, str, str] | None:
    """Quote- and bracket-balanced parser for UMKO v2.0 directive opening lines.

    Handles nested brackets in titles (e.g. `::::step[[دام] عنوان]{...}`) and braces
    inside quoted attributes (e.g. `{distractor reason="مثال E = {1/n}"}`).
    Returns `(colons, dtype, title, attr_str)` or `None`.
    """
    m = re.match(r"^[ \t]*(:{3,})([a-zA-Z][a-zA-Z0-9_-]*)", line)
    if not m:
        return None
    colons = len(m.group(1))
    dtype = m.group(2)
    pos = m.end()
    n = len(line)
    title = ""
    attr_str = ""

    # Optional balanced [...] title
    if pos < n and line[pos] == "[":
        depth = 0
        start = pos + 1
        i = pos
        while i < n:
            ch = line[i]
            if ch == "\\":
                i += 2
                continue
            if ch == "[":
                depth += 1
            elif ch == "]":
                depth -= 1
                if depth == 0:
                    title = line[start:i]
                    pos = i + 1
                    break
            i += 1
        else:
            return None

    # Optional balanced {...} attributes (respecting quoted strings!)
    if pos < n and line[pos] == "{":
        depth = 0
        in_quote: str | None = None
        start = pos + 1
        i = pos
        while i < n:
            ch = line[i]
            if in_quote:
                if ch == "\\":
                    i += 2
                    continue
                if ch == in_quote:
                    in_quote = None
            else:
                if ch in ('"', "'"):
                    in_quote = ch
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        attr_str = line[start:i]
                        pos = i + 1
                        break
            i += 1
        else:
            return None

    # Remainder must be trailing whitespace only
    if line[pos:].strip():
        return None
    return colons, dtype, title, attr_str


def _read_frontmatter(path: Path) -> dict[str, Any]:
    raw = path.read_text(encoding="utf-8")
    m = _FRONTMATTER_RE.match(raw)
    if not m:
        return {}
    try:
        data = yaml.safe_load(m.group(1))
        return data if isinstance(data, dict) else {}
    except yaml.YAMLError:
        return {}


def _detect_vault_lang(vault_dir: Path, explicit_lang: str | None = None) -> str:
    if explicit_lang in ("fa", "en"):
        return explicit_lang
    course_file = vault_dir / "course.yaml"
    if course_file.is_file():
        doc = yaml.safe_load(course_file.read_text(encoding="utf-8")) or {}
        cl = str(doc.get("lang") or "").strip().lower()
        if cl in ("fa", "en"):
            return cl
    return "en" if vault_dir.name == "en" else "fa"


def _discover_book_parts(
    vault_dir: Path,
    *,
    lang: str,
    book_filter: str | None = None,
) -> tuple[list[BookPart], dict[str, Any]]:
    """Discover multi-book ordered parts honoring `course.yaml` (v2.0) or legacy `_order.yaml`."""
    root = vault_dir.resolve()
    course_file = root / "course.yaml"

    if course_file.is_file():
        cdoc = yaml.safe_load(course_file.read_text(encoding="utf-8")) or {}
        default_book_slug = str(cdoc.get("course_slug") or root.name).strip()
        default_book_title = (
            str(cdoc.get("title_en") or cdoc.get("title_fa") or default_book_slug)
            if lang == "en"
            else str(cdoc.get("title_fa") or cdoc.get("title_en") or default_book_slug)
        )
        default_subtitle = (
            "Complete Self-Contained Notes, Proofs, Exercises & Interactive Labs"
            if lang == "en"
            else "یادداشت‌های اتمیک، برهان‌های ساختارمند، تمرین‌های حل‌شده و آزمایشگاه‌های تعاملی"
        )

        # Index every publishable `.md` file by frontmatter slug & filename stem
        slug_to_path: dict[str, Path] = {}
        for md_path in sorted(root.rglob("*.md")):
            rel = md_path.relative_to(root)
            if is_excluded_path(rel) or rel.parts[0] in ("assets", "Templates", "Workflows"):
                continue
            fm = _read_frontmatter(md_path)
            slug = str(fm.get("slug") or md_path.stem)
            slug_to_path[slug] = md_path
            slug_to_path[md_path.stem] = md_path

        parts_by_slug: dict[str, BookPart] = {}
        parts_order: list[str] = []
        used: set[Path] = set()

        def ensure_part(b_slug: str, b_title: str, b_entry: str) -> BookPart:
            if b_slug not in parts_by_slug:
                subtitle = (
                    "Companion Edition — Proofs, Intuition, Counterexamples & Full Solutions"
                    if lang == "en"
                    else "نسخهٔ مکمل آموزشی — انگیزهٔ گام‌ها، مثال‌های نقض و حل تشریحی تمرین‌ها"
                )
                parts_by_slug[b_slug] = BookPart(
                    book_slug=b_slug,
                    title=b_title,
                    subtitle=subtitle if b_slug != default_book_slug else default_subtitle,
                    chapters=[],
                )
                parts_order.append(b_slug)
            part = parts_by_slug[b_slug]
            if b_entry and b_entry in slug_to_path:
                entry_path = slug_to_path[b_entry]
                if entry_path not in used:
                    entry_title = (
                        "Roadmap & Study Guide" if lang == "en" else "نقشهٔ راه و راهنمای مطالعه"
                    )
                    part.chapters.append((entry_title, [entry_path], False))
                    used.add(entry_path)
            return part

        overview_slug = str(cdoc.get("overview") or "").strip()
        if not book_filter or book_filter == default_book_slug:
            if overview_slug and overview_slug in slug_to_path:
                p_default = ensure_part(default_book_slug, default_book_title, "")
                ov = slug_to_path[overview_slug]
                ov_title = "Course Overview & Roadmap" if lang == "en" else "معرفی و نقشهٔ راه دوره"
                p_default.chapters.append((ov_title, [ov], False))
                used.add(ov)

        for ch in cdoc.get("chapters") or []:
            if not isinstance(ch, dict):
                continue
            b_slug = str(ch.get("book_slug") or default_book_slug).strip()
            if book_filter and b_slug != book_filter:
                continue
            b_title = (
                str(ch.get("book_title_en") or ch.get("book_title_fa") or default_book_title)
                if lang == "en"
                else str(ch.get("book_title_fa") or ch.get("book_title_en") or default_book_title)
            )
            b_entry = str(ch.get("book_entry") or "").strip()
            part = ensure_part(b_slug, b_title, b_entry)

            raw_ch_title = (
                str(ch.get("title_en") or "") if lang == "en" else str(ch.get("title_fa") or "")
            )
            if not raw_ch_title:
                handout_slug = str(ch.get("handout") or "").strip()
                if handout_slug and handout_slug in slug_to_path:
                    hfm = _read_frontmatter(slug_to_path[handout_slug])
                    raw_ch_title = str(hfm.get("title_en" if lang == "en" else "title_fa") or "")
            if not raw_ch_title:
                raw_ch_title = str(ch.get("title_fa") or ch.get("id") or "Chapter")
            ch_title = _clean_chapter_heading(raw_ch_title, lang)

            ordered_slugs: list[str] = []
            if ch.get("handout"):
                ordered_slugs.append(str(ch["handout"]))
            for grp in ch.get("groups") or []:
                if isinstance(grp, dict):
                    for atom_slug in grp.get("atoms") or []:
                        ordered_slugs.append(str(atom_slug))
            for atom_slug in ch.get("atoms") or []:
                s_atom = str(atom_slug)
                if s_atom not in ordered_slugs:
                    ordered_slugs.append(s_atom)
            if ch.get("cheatsheet"):
                ordered_slugs.append(str(ch["cheatsheet"]))

            ch_paths: list[Path] = []
            for s in ordered_slugs:
                p = slug_to_path.get(s)
                if p and p not in used:
                    ch_paths.append(p)
                    used.add(p)
            if ch_paths:
                ch_id = str(ch.get("id") or "").strip().lower()
                is_numbered = not ch_id.startswith("ch00")
                part.chapters.append((ch_title, ch_paths, is_numbered))

        result_parts = [parts_by_slug[s] for s in parts_order if parts_by_slug[s].chapters]
        if result_parts:
            return result_parts, cdoc

    # Legacy `_order.yaml` fallback
    root_order_file = root / "_order.yaml"
    exclude_names: set[str] = {"README.md", "LICENSE"}
    root_order: list[str] = []
    meta_doc: dict[str, Any] = {}
    if root_order_file.is_file():
        meta_doc = yaml.safe_load(root_order_file.read_text(encoding="utf-8")) or {}
        root_order = [str(x) for x in meta_doc.get("order") or []]
        exclude_names.update(str(x) for x in meta_doc.get("exclude") or [])

    def order_items(parent: Path, entries: list[Path]) -> list[Path]:
        ord_file = parent / "_order.yaml"
        ordered_names: list[str] = []
        local_excl = set(exclude_names)
        if ord_file.is_file():
            d = yaml.safe_load(ord_file.read_text(encoding="utf-8")) or {}
            ordered_names = [str(x) for x in d.get("order") or []]
            local_excl.update(str(x) for x in d.get("exclude") or [])
        elif parent == root:
            ordered_names = root_order

        filtered = [
            e
            for e in entries
            if e.name not in local_excl and not is_excluded_path(e.relative_to(root))
        ]
        rank = {}
        for idx, name in enumerate(ordered_names):
            rank[name] = idx
            if not name.endswith(".md"):
                rank[f"{name}.md"] = idx
        return sorted(filtered, key=lambda p: (rank.get(p.name, rank.get(p.stem, 10_000)), p.name))

    def collect_md_recursive(folder: Path) -> list[Path]:
        children = order_items(folder, list(folder.iterdir()))
        out: list[Path] = []
        for ch in children:
            if ch.is_file() and ch.suffix == ".md":
                out.append(ch)
            elif ch.is_dir() and ch.name not in ("assets", "Templates", "Workflows"):
                out.extend(collect_md_recursive(ch))
        return out

    top_children = order_items(root, list(root.iterdir()))
    chapters_legacy: list[tuple[str, list[Path], bool]] = []
    root_notes: list[Path] = []

    for child in top_children:
        if child.is_file() and child.suffix == ".md":
            root_notes.append(child)
        elif child.is_dir() and child.name not in ("assets", "Templates", "Workflows"):
            ch_notes = collect_md_recursive(child)
            if ch_notes:
                ch_title = re.sub(r"^\d+-", "", child.name).strip()
                chapters_legacy.append((ch_title, ch_notes, True))

    if root_notes:
        intro_title = "Introduction" if lang == "en" else "مقدمه و مبانی"
        chapters_legacy.insert(0, (intro_title, root_notes, True))

    if not chapters_legacy:
        return [], meta_doc
    return [
        BookPart(
            book_slug=root.name,
            title=str(meta_doc.get("title") or root.name),
            subtitle="",
            chapters=chapters_legacy,
        )
    ], meta_doc


def _discover_ordered_notes(vault_dir: Path) -> list[tuple[str, list[Path]]]:
    """Backwards-compatible flat chapter list wrapper."""
    lang = _detect_vault_lang(vault_dir)
    parts, _ = _discover_book_parts(vault_dir, lang=lang)
    return [(t, ps) for part in parts for (t, ps, _) in part.chapters]


def _extract_cheatsheet_blocks(body: str) -> str:
    """Extract canonical cheatsheet blocks (v2.0 `:::` directives and legacy v1.x `^id`)."""
    blocks: list[str] = []

    lines = body.splitlines()
    in_fence = False
    i = 0
    while i < len(lines):
        ln = lines[i]
        if re.match(r"^[ \t]*(`{3,}|~{3,})", ln):
            in_fence = not in_fence
            i += 1
            continue
        if not in_fence:
            parsed = _parse_directive_open_line(ln)
            if parsed:
                colons, _, _, attr_str = parsed
                anchor_id, _, _ = _parse_dir_attrs(attr_str)
                if anchor_id in _CHEATSHEET_ANCHORS:
                    buf = [ln]
                    i += 1
                    while i < len(lines):
                        buf.append(lines[i])
                        cm = _DIR_CLOSE_RE.match(lines[i])
                        if cm and len(cm.group(1)) == colons:
                            break
                        i += 1
                    blocks.append("\n".join(buf))
                    i += 1
                    continue
        i += 1

    pattern = re.compile(
        r"((?:^>.*\n)+)\n\^([a-zA-Z0-9-]+)\s*$",
        re.MULTILINE,
    )
    for m in pattern.finditer(body):
        callout_text, anchor = m.group(1), m.group(2)
        if anchor in _CHEATSHEET_ANCHORS:
            blocks.append(f"{callout_text}\n^{anchor}")
    return "\n\n".join(blocks)


def _escape_pandoc_attr(val: str) -> str:
    return val.replace("\\", "\\\\").replace('"', '\\"')


def _normalize_title_math(title: str, lang: str) -> str:
    """Convert raw ASCII/bare-LaTeX math tokens in titles/headings to valid `$...$` math."""
    t = title.strip()
    if len(t) >= 2 and t.startswith("«") and t.endswith("»"):
        t = t[1:-1].strip()
    cloze_label = "(Cloze)" if lang == "en" else "(تمرین جای‌خالی)"
    t = re.sub(r"\(\s*:cloze\s*\)", cloze_label, t)
    # Remove any internal pipeline citation tags in titles too (e.g. `(bqa-34)`, `` `bqa-43` ``)
    t = re.sub(r"\s*\(\s*`?bqa-\d+`?(?:\s*,\s*`?bqa-\d+`?)*\s*\)", "", t)
    t = re.sub(r",\s*`?bqa-\d+`?", "", t)
    t = re.sub(r"\s*`?bqa-\d+`?\s*([:—–\-)])", r"\1", t)
    t = re.sub(r"\s*`?bqa-\d+`?", "", t)

    # First handle bare compound expressions that contain LaTeX commands outside `$...$`
    def _wrap_exprs(seg: str) -> str:
        s = seg
        # Replace known Unicode math symbols in titles outside math
        s = s.replace("⊆", r"\subseteq ").replace("⊇", r"\supseteq ")
        s = s.replace("∈", r"\in ").replace("∉", r"\notin ")
        s = s.replace("≠", r"\ne ").replace("≤", r"\le ").replace("≥", r"\ge ")
        s = s.replace("→", r"\to ").replace("⇒", r"\implies ").replace("⇔", r"\iff ")
        s = s.replace("∘", r"^\circ")

        # Wrap specific compound math expressions found in Rudin Ch 1–2 headings/titles.
        # ORDER MATTERS: longest patterns first; split on `$...$` to avoid overlap.
        compound_pats = (
            (r"\{0\}\s*U\s*\{1/n\}", r"$\\{0\\} \\cup \\{1/n\\}$"),
            (
                r"\|\\mathbf\{x\}\s*-\s*t\\mathbf\{y\}\|\^2\s*>=\s*0",
                r"$|\\mathbf{x} - t\\mathbf{y}|^2 \\ge 0$",
            ),
            (r"2\^\{-n\}\\delta\s*<\s*r", r"$2^{-n}\\delta < r$"),
            (r"\(E\^\\circ\)\^c\s*=\s*\\overline\{E\^c\}", r"$(E^\\circ)^c = \\overline{E^c}$"),
            (r"d_2\(x,\s*y\)\s*=\s*\\sqrt\{\|x\s*-\s*y\|\}", r"$d_2(x, y) = \\sqrt{|x - y|}$"),
            (r"d_1\(x,\s*y\)\s*=\s*\(x\s*-\s*y\)\^2", r"$d_1(x, y) = (x - y)^2$"),
            (r"d_3\(x,\s*y\)\s*=\s*\|x\^2\s*-\s*y\^2\|", r"$d_3(x, y) = |x^2 - y^2|$"),
            (r"d_4\(x,\s*y\)\s*=\s*\|x\s*-\s*2y\|", r"$d_4(x, y) = |x - 2y|$"),
            (
                r"d_5\(x,\s*y\)\s*=\s*\|x\s*-\s*y\|\s*/\s*\(1\s*\+\s*\|x\s*-\s*y\|\)",
                r"$d_5(x, y) = |x - y|/(1 + |x - y|)$",
            ),
            (r"\|1\+z\|\^2\s*\+\s*\|1-z\|\^2", r"$|1+z|^2 + |1-z|^2$"),
            (r"\bI_x\s*\\subseteq\s*G\b", r"$I_x \\subseteq G$"),
            (r"\bI\s*\\supseteq\s*E\b", r"$I \\supseteq E$"),
            (r"\\sqrt\{\|x\s*-\s*y\|\}", r"$\\sqrt{|x - y|}$"),
            (r"\\pm\s*M", r"$\\pm M$"),
            (r"\bV_n\s*=\s*N_\{r_n\}\(c_n\)", r"$V_n = N_{r_n}(c_n)$"),
            (r"\bN_\{r_n\}\(c_n\)\s*=\s*V_n\b", r"$N_{r_n}(c_n) = V_n$"),
            (r"\bB\s+a_j\s*-\s*C\s+b_j\b", r"$B a_j - C b_j$"),
            (r"\bd\(p,\s*q\)\s*([<>])\s*delta\b", r"$d(p, q) \1 \\delta$"),
            (r"\bE_0\s*=\s*\{bi\s*:\s*b\s*in\s*R\}", r"$E_0 = \\{bi : b \\in \\mathbb{R}\\}$"),
            (r"\b0\^\\#", r"$0^\\#$"),
            (r"\bE\^\\circ\s*=\s*E\b", r"$E^\\circ = E$"),
            (r"\bE\^\\circ\b", r"$E^\\circ$"),
            (r"\bE\^o\b", r"$E^\\circ$"),
            (r"\bP\s*=\s*W\^c\b", r"$P = W^c$"),
            (r"\bV_\{n\+1\}\b", r"$V_{n+1}$"),
            (r"\bK_alpha(?![A-Za-z])", r"$K_\\alpha$"),
            (r"\{V_alpha\}", r"$\\{V_\\alpha\\}$"),
            (r"\ba_j\s*=\s*lambda\s*b_j\b", r"$a_j = \\lambda b_j$"),
            (r"\blog_b\(y\)", r"$\\log_b(y)$"),
            (r"\bb\^\{1/n\}\s*-\s*1\b", r"$b^{1/n} - 1$"),
            (r"\bb\^\{1/n\}", r"$b^{1/n}$"),
            (r"\bb\^n\s*-\s*1\b", r"$b^n - 1$"),
            (r"\bb\^x\s*=\s*y\b", r"$b^x = y$"),
            (r"\bb\^w\s*([<>])\s*y\b", r"$b^w \1 y$"),
            (r"\bx\s*=\s*sup\s*A\b", r"$x = \\sup A$"),
            (r"\bi\^2\s*=\s*-1\b", r"$i^2 = -1$"),
            (r"-1\s*>\s*0", r"$-1 > 0$"),
            (r"\ba\^2\s*-\s*b\^2\b", r"$a^2 - b^2$"),
            (r"\b2ab\b", r"$2ab$"),
            (r"\bz\^2\b", r"$z^2$"),
            (r"\bb_j\s*=\s*0\b", r"$b_j = 0$"),
            (r"\bx_n\b", r"$x_n$"),
            (r"\bI_n\b", r"$I_n$"),
            (r"\bI_x\b", r"$I_x$"),
            (r"\bK_n\b", r"$K_n$"),
            (r"\bE_k'\b", r"$E_k'$"),
            (r"\bE_k\b", r"$E_k$"),
            (r"\ba_x\b", r"$a_x$"),
            (r"\bb_x\b", r"$b_x$"),
            (r"\bG_alpha_i\b", r"$G_{\\alpha_i}$"),
            (r"\bV_alpha_i\b", r"$V_{\\alpha_i}$"),
            (r"\b([knr])\s*>=\s*(\d+)", r"$\1 \\ge \2$"),
            (r"\b([knr])\s*<=\s*(\d+)", r"$\1 \\le \2$"),
            (r"\bx\s*!=\s*0\b", r"$x \\ne 0$"),
            (r"\b([krtx])\s*([=<>])\s*(\d+)\b", r"$\1 \2 \3$"),
            (r"\bt\s*>\s*1\b", r"$t > 1$"),
            (r"\br\^2\b", r"$r^2$"),
            (r"2\^\{sqrt\(2\)\}", r"$2^{\\sqrt{2}}$"),
            (r"\bsqrt\((\d+)\)", r"$\\sqrt{\1}$"),
            (r"\bR\^([0-9kmn]+)\b", r"$\\mathbb{R}^{\1}$"),
            (r"\bR_l\b", r"$\\mathbb{R}_\\ell$"),
            (r"\bl\^2\b", r"$\\ell^2$"),
            (r"\bQ\^k\b", r"$\\mathbb{Q}^k$"),
            (r"\bC\^([0-9n]+)\b", r"$\\mathbb{C}^{\1}$"),
            (r"\bb\^x\b", r"$b^x$"),
            (r"\bb\s*>\s*1\b", r"$b > 1$"),
        )
        # Apply each pattern ONLY to segments still outside `$...$`!
        for pat, rep in compound_pats:
            chunks = re.split(r"(\$[^$]+\$)", s)
            for ci in range(0, len(chunks), 2):
                chunks[ci] = re.sub(pat, rep, chunks[ci])
            s = "".join(chunks)
        # Wrap any leftover bare TeX relation/symbol commands outside math
        chunks = re.split(r"(\$[^$]+\$)", s)
        for ci in range(0, len(chunks), 2):
            chunks[ci] = re.sub(
                r"(\\(?:subseteq|supseteq|in|notin|ne|le|ge|to|implies|iff))\b",
                r"$\1$",
                chunks[ci],
            )
            chunks[ci] = re.sub(
                r"\(a,\s*b\)",
                r"$(a, b)$",
                chunks[ci],
            )
            chunks[ci] = re.sub(
                r"(?<=\s)Q(?=\s|$|،|,|\.)",
                r"$\\mathbb{Q}$",
                chunks[ci],
            )
            if lang == "fa":
                chunks[ci] = re.sub(r"(?<=\s)R(?=\s|$|،|,|\.)", r"$\\mathbb{R}$", chunks[ci])
                chunks[ci] = re.sub(r"(?<=\s)C(?=\s|$|،|,)", r"$\\mathbb{C}$", chunks[ci])
            else:
                chunks[ci] = re.sub(r"(?<=\bin\s)C(?=\s|$|,|\.)", r"$\\mathbb{C}$", chunks[ci])
        return "".join(chunks)

    parts = re.split(r"(\$[^$]+\$)", t)
    out: list[str] = []
    for idx, p in enumerate(parts):
        if idx % 2 == 1:
            out.append(p)
        else:
            out.append(_wrap_exprs(p))
    return "".join(out)


def _replace_unicode_math_outside_latex(body: str) -> str:
    """Convert non-Vazirmatn Unicode math symbols & bare `{x_n}` outside code/math to LaTeX."""
    sym_map = (
        ("⟹", r"$\implies$"),
        ("⟺", r"$\iff$"),
        ("⇒", r"$\implies$"),
        ("⇔", r"$\iff$"),
        ("→", r"$\to$"),
        ("∩", r"$\cap$"),
        ("∪", r"$\cup$"),
        ("⊆", r"$\subseteq$"),
        ("⊇", r"$\supseteq$"),
        ("∈", r"$\in$"),
        ("∉", r"$\notin$"),
        ("≠", r"$\neq$"),
        ("≤", r"$\le$"),
        ("≥", r"$\ge$"),
        ("∅", r"$\emptyset$"),
        ("∞", r"$\infty$"),
        ("√2", r"$\sqrt{2}$"),
        ("√3", r"$\sqrt{3}$"),
        ("×", r"$\times$"),
    )
    parts = _PROTECTED_SPLIT_RE.split(body)
    out: list[str] = []
    for idx, part in enumerate(parts):
        if idx % 2 == 1:
            out.append(part)
            continue
        s = part
        for ch, rep in sym_map:
            if ch in s:
                s = s.replace(ch, rep)
        # Numeric `->` theorem chains (e.g. `2.22 -> 2.23 -> 2.24 -> 2.26`) stay single LTR math!
        s = re.sub(
            r"(?<!\$)\b(\d+\.\d+(?:\s*->\s*\d+\.\d+)+)\b(?!\$)",
            lambda m: "$" + re.sub(r"\s*->\s*", r" \\to ", m.group(1)) + "$",
            s,
        )
        # Any remaining spaced ASCII arrow ` -> ` outside code/math
        s = re.sub(r"(?<!\S)->(?!\S)", r"$\\to$", s)
        # Bare `{x_n}` in prose (e.g. Bergman remark on Rudin 2.7)
        s = re.sub(r"(?<!\$)\{([a-zA-Z]_[a-zA-Z0-9]+)\}(?!\$)", r"$\\{\1\\}$", s)
        out.append(s)
    return "".join(out)


def _normalize_ascii_math_prose(text: str, lang: str = "fa") -> str:
    """Convert plain-ASCII & Unicode math fragments in quiz/sidenote prose to inline LaTeX."""
    if not text:
        return ""
    # Preserve inline backticks and existing `$...$` segments untouched
    tok_split = re.compile(r"(`[^`\n]+`|\$[^$\n]+\$)")
    parts = tok_split.split(text)

    # Ordered longest/most-specific rules first; re-split on `$...$` between passes
    # so no pattern ever nests `$` inside an already-wrapped `$...$` span.
    pats: tuple[tuple[str, str], ...] = (
        # Long quiz & Dedekind / topology compound expressions
        (r"alpha\s*\+\s*beta\s*=\s*0\*", r"$\\alpha + \\beta = 0^*$"),
        (r"w\s*=\s*-v/2\s*>\s*[0۰]", r"$w = -v/2 > 0$"),
        (r"p\s*=\s*-\(n\s*\+\s*2\)w", r"$p = -(n+2)w$"),
        (r"v\s*=\s*nw\s*\+\s*p", r"$v = nw + p$"),
        (r"p\s*\+\s*nw\s*=\s*v", r"$p + nw = v$"),
        (r"\(n\s*\+\s*1\)w", r"$(n+1)w$"),
        (r"\bnw\b", r"$nw$"),
        (r"(?<![A-Za-z0-9])0\*", r"$0^*$"),
        (
            r"nx\s*<\s*m\s*<=\s*nx\s*\+\s*1\s*<\s*nx\s*\+\s*n\(y\s*-\s*x\)\s*=\s*ny",
            r"$nx < m \\le nx + 1 < nx + n(y - x) = ny$",
        ),
        (
            r"b\^n\s*-\s*a\^n\s*<\s*\(b\s*-\s*a\)\s*n\s*b\^\{n-1\}",
            r"$b^n - a^n < (b - a) n b^{n-1}$",
        ),
        (
            r"\(z\s*\+\s*w\)\(bar\s+z\s*\+\s*bar\s+w\)\s*\+\s*"
            r"\(z\s*-\s*w\)\(bar\s+z\s*-\s*bar\s+w\)",
            r"$(z+w)(\\bar z + \\bar w) + (z-w)(\\bar z - \\bar w)$",
        ),
        (
            r"\{\(sqrt\(2\)\s*\+\s*1/n,\s*sqrt\(3\)\)\s*(?:∩|intersect)\s*Q\}",
            r"$\\{(\\sqrt{2} + 1/n, \\sqrt{3}) \\cap \\mathbb{Q}\\}$",
        ),
        (
            r"K\s*=\s*Q\s*(?:∩|intersect)\s*\[sqrt\(2\),\s*sqrt\(3\)\]",
            r"$K = \\mathbb{Q} \\cap [\\sqrt{2}, \\sqrt{3}]$",
        ),
        (
            r"K\s*=\s*Q\s*(?:∩|intersect)\s*\(sqrt\(2\),\s*sqrt\(3\)\)",
            r"$K = \\mathbb{Q} \\cap (\\sqrt{2}, \\sqrt{3})$",
        ),
        (
            r"\{y\s+in\s+Y\s*:\s*\|y\s*-\s*2\|\s*<\s*0\.5\}\s*=\s*\(1\.5,\s*2\]",
            r"$\\{y \\in Y : |y - 2| < 0.5\\} = (1.5, 2]$",
        ),
        (
            r"\{p\s*>\s*0\s*:\s*exists\s+r\s*>\s*0\s+with\s+\(p\+r\)\^\{-1\}\s+not\s+in\s+alpha\}",
            r"$\\{p > 0 : \\exists r > 0 \\text{ with } (p+r)^{-1} \\notin \\alpha\\}$",
        ),
        (
            r"\{p\s*>\s*0\s*:\s*exists\s+r\s*>\s*0",
            r"$\\{p > 0 : \\exists r > 0$",
        ),
        (r"\{p\s+in\s+Q\s*:\s*p\s*<=\s*0\}", r"$\\{p \\in \\mathbb{Q} : p \\le 0\\}$"),
        (r"\{p\s+in\s+Q\s*:\s*p\^2\s*<\s*2\}", r"$\\{p \\in \\mathbb{Q} : p^2 < 2\\}$"),
        (r"\{x\s*:\s*min\(d\(0,x\),1\)\s*<=\s*1\}", r"$\\{x : \\min(d(0,x), 1) \\le 1\\}$"),
        (
            r"N_\{r,Y\}\(p\)\s*=\s*N_\{r,X\}\(p\)\s*intersect\s*Y",
            r"$N_{r,Y}(p) = N_{r,X}(p) \\cap Y$",
        ),
        (r"delta\s*=\s*r\s*-\s*d\(p_0,\s*q\)\s*>\s*0", r"$\\delta = r - d(p_0, q) > 0$"),
        (r"c\s+d1\s*<=\s*d2\s*<=\s*C\s+d1", r"$c d_1 \\le d_2 \\le C d_1$"),
        (
            r"Re\(z\)\s*<=\s*\|Re\(z\)\|\s*<=\s*\|z\|",
            r"$\\operatorname{Re}(z) \\le |\\operatorname{Re}(z)| \\le |z|$",
        ),
        (r"\|x\|\s*<=\s*\|([pq])\|\s*\+\s*R\s*=\s*M", r"$|x| \\le |\1| + R = M$"),
        (r"2\|z\|\^2\s*\+\s*2\|w\|\^2", r"$2|z|^2 + 2|w|^2$"),
        (r"\|x\s*-\s*t\s*y\|\^2\s*=\s*0", r"$|x - ty|^2 = 0$"),
        (r"\|x\s*-\s*t\s*y\|\^2", r"$|x - ty|^2$"),
        (
            r"t\s*=\s*\(x\s*\.\s*y\)/\|y\|\^2",
            r"$t = (\\mathbf{x}\\cdot\\mathbf{y})/|\\mathbf{y}|^2$",
        ),
        (r"K_n\s*=\s*\{x_n,\s*x_\{n\+1\},\s*\.\.\.\}", r"$K_n = \\{x_n, x_{n+1}, \\dots\\}$"),
        (r"X\s*=\s*\{x_1,\s*x_2,\s*\.\.\.\}", r"$X = \\{x_1, x_2, \\dots\\}$"),
        (r"K_n\s*=\s*\[n,\s*\+?(?:infinity|infty)\)", r"$K_n = [n, +\\infty)$"),
        (r"K_n\s*=\s*\(0,\s*1/n\)", r"$K_n = (0, 1/n)$"),
        (r"E\s*=\s*\[0,\s*infinity\)", r"$E = [0, \\infty)$"),
        (r"G\s*=\s*\(-sqrt\(2\),\s*sqrt\(2\)\)", r"$G = (-\\sqrt{2}, \\sqrt{2})$"),
        (r"\(-sqrt\(2\),\s*sqrt\(2\)\)", r"$(-\\sqrt{2}, \\sqrt{2})$"),
        (r"E\s*=\s*Y\s*intersect\s*G", r"$E = Y \\cap G$"),
        (r"Y\s*=\s*\(0,\s*2\]", r"$Y = (0, 2]$"),
        (r"E\s*=\s*\(0,\s*1\)", r"$E = (0, 1)$"),
        (r"sup\(A\s*intersect\s*\[x,\s*y\]\)", r"$\\sup(A \\cap [x, y])$"),
        (r"\(y\s*\+\s*h\)\^n\s*-\s*y\^n", r"$(y + h)^n - y^n$"),
        (r"\(y\s*\+\s*h\)\^n", r"$(y + h)^n$"),
        (r"n\(y\s*\+\s*1\)\^\{n-1\}", r"$n(y + 1)^{n-1}$"),
        (r"\(p\+r\)\^\{-1\}", r"$(p+r)^{-1}$"),
        (r"\(x\s*-\s*delta,\s*x\s*\+\s*delta\)", r"$(x - \\delta, x + \\delta)$"),
        (r"\(alpha,\s*beta\)", r"$(\\alpha, \\beta)$"),
        (r"\(a_k,\s*b_k\)", r"$(a_k, b_k)$"),
        (r"\(1\.5,\s*2\]", r"$(1.5, 2]$"),
        (r"\bA\s*=>\s*B\b", r"$A \\implies B$"),
        (r"\bA\s*=>", r"$A \\implies$"),
        (r"\bA\s*intersect\s*B\b", r"$A \\cap B$"),
        (r"\bA\s*union\s*B\b", r"$A \\cup B$"),
        (r"\binf\s+E\s*<=\s*x\s*<=\s*sup\s+E\b", r"$\\inf E \\le x \\le \\sup E$"),
        (r"\binf\s+E\s*=\s*sup\s+L\b", r"$\\inf E = \\sup L$"),
        (r"\bsup\s+L\s*=\s*inf\s+E\b", r"$\\sup L = \\inf E$"),
        (r"\by\s*=\s*sup\s+E\b", r"$y = \\sup E$"),
        (r"\binf\s+E\s*=\s*0\b", r"$\\inf E = 0$"),
        (r"\bx\s*<\s*m/n\s*<\s*y\b", r"$x < m/n < y$"),
        (r"\bx\s*-\s*y\^n\b", r"$x - y^n$"),
        (r"\by\s*-\s*x\s*<=\s*1\b", r"$y - x \\le 1$"),
        (r"\b1\s*=\s*1\^2\s*>\s*0\b", r"$1 = 1^2 > 0$"),
        (r"\bi\^2\s*=\s*-1\s*<\s*0\b", r"$i^2 = -1 < 0$"),
        (r"(?<!\$)-1\s*<\s*0(?!\$)", r"$-1 < 0$"),
        (r"\bb\s*=\s*y\s*\+\s*h\s*<\s*y\s*\+\s*1\b", r"$b = y + h < y + 1$"),
        (r"\by\s*\+\s*h\b", r"$y + h$"),
        (r"\by\s*>\s*1\b", r"$y > 1$"),
        (r"\ba\s*=\s*y\b", r"$a = y$"),
        (r"\ba\s*<=\s*b\b", r"$a \\le b$"),
        (r"\ba\s*<\s*b\b", r"$a < b$"),
        (r"\bc\s*>=\s*0\b", r"$c \\ge 0$"),
        (r"\bp\s*=\s*2\b", r"$p = 2$"),
        (r"\bx\s*=\s*t\s*y\b", r"$x = ty$"),
        (r"\bm\s*>\s*nx\b", r"$m > nx$"),
        (r"\bx\s*=\s*0\.1\b", r"$x = 0.1$"),
        (r"\by\s*=\s*0\.2\b", r"$y = 0.2$"),
        (r"\bn\(y\s*-\s*x\)\s*>\s*1\b", r"$n(y - x) > 1$"),
        (r"\bN_\{r,X\}\(p\)", r"$N_{r,X}(p)$"),
        (r"\bN_\{r,Y\}\(p\)", r"$N_{r,Y}(p)$"),
        (r"\bN_r\(p\)", r"$N_r(p)$"),
        (r"\bN_R\(p\)", r"$N_R(p)$"),
        (r"\bB_1\(0\)", r"$B_1(0)$"),
        (r"\bmin\(d,\s*1\)", r"$\\min(d, 1)$"),
        (r"\balpha\^\{-1\}", r"$\\alpha^{-1}$"),
        (r"\b3\^\{-([mn])\}", r"$3^{-\1}$"),
        (r"\(-1\)\^n", r"$(-1)^n$"),
        (r"\b2\^\{sqrt\(2\)\}", r"$2^{\\sqrt{2}}$"),
        (r"\bsqrt\((\d+)\)", r"$\\sqrt{\1}$"),
        (r"\b2\^k\b", r"$2^k$"),
        (r"\bR\^([0-9kmn]+)\b", r"$\\mathbb{R}^{\1}$"),
        (r"\bR\+(?=\s|$|،|,|\.|;|:|\))", r"$\\mathbb{R}^+$"),
        (r"\bR_l\b", r"$\\mathbb{R}_\\ell$"),
        (r"\bl\^2\b", r"$\\ell^2$"),
        (r"\bQ\^k\b", r"$\\mathbb{Q}^k$"),
        (r"\bq_k\b", r"$q_k$"),
        (r"\bE_n\b", r"$E_n$"),
        (r"\bZ\s+in\s+R\b", r"$\\mathbb{Z} \\subset \\mathbb{R}$"),
        (r"\b(?:intersect)\b", r"$\\cap$"),
        (r"=>", r"$\\implies$"),
        (r"<=>", r"$\\iff$"),
        (r"\balpha\b", r"$\\alpha$"),
        (r"\bbeta\b", r"$\\beta$"),
        (r"\bgamma\b", r"$\\gamma$"),
        (r"\bdelta\b", r"$\\delta$"),
        (r"\b([a-zA-Z])\s*<=\s*([a-zA-Z0-9]+)", r"$\1 \\le \2$"),
        (r"\b([a-zA-Z])\s*>=\s*([a-zA-Z0-9]+)", r"$\1 \\ge \2$"),
        (r"<=", r"$\\le$"),
        (r">=", r"$\\ge$"),
    )

    out: list[str] = []
    for idx, part in enumerate(parts):
        if idx % 2 == 1:
            out.append(part)
            continue
        s = part
        for pat, rep in pats:
            chunks = re.split(r"(\$[^$]+\$)", s)
            for ci in range(0, len(chunks), 2):
                chunks[ci] = re.sub(pat, rep, chunks[ci])
            s = "".join(chunks)
        # Convert standalone `Q`, `R`, `C` safely (avoid touching `Q&A`!)
        chunks = re.split(r"(\$[^$]+\$)", s)
        for ci in range(0, len(chunks), 2):
            chunks[ci] = re.sub(r"(?<![A-Za-z\\])Q(?![A-Za-z&])", r"$\\mathbb{Q}$", chunks[ci])
            if lang == "fa":
                chunks[ci] = re.sub(
                    r"(?<=\s)([RC])(?=\s|$|،|,|\.|;|:|\))",
                    lambda m: r"$\mathbb{R}$" if m.group(1) == "R" else r"$\mathbb{C}$",
                    chunks[ci],
                )
                chunks[ci] = re.sub(
                    r"(?<=\s)([xyzntmvwESYKGF])(?=\s|$|،|,|\.|؛|\))",
                    r"$\1$",
                    chunks[ci],
                )
            else:
                chunks[ci] = re.sub(
                    r"(?<=\b(?:in|of|on)\s)R(?=\s|$|,|\.|;|:|\))",
                    r"$\\mathbb{R}$",
                    chunks[ci],
                )
                chunks[ci] = re.sub(
                    r"(?<=\b(?:in|is)\s)C(?=\s|$|,|\.|;|:|\))",
                    r"$\\mathbb{C}$",
                    chunks[ci],
                )
        s = "".join(chunks)
        # Replace remaining Unicode math symbols in prose
        out.append(_replace_unicode_math_outside_latex(s))
    return "".join(out)


def _normalize_ascii_math_feedback(text: str) -> str:
    """Backwards-compatible wrapper for quiz YAML feedback math normalization."""
    return _normalize_ascii_math_prose(text, "fa")


def _strip_pipeline_tags(body: str) -> str:
    """Remove internal pipeline IDs like `(bqa-26)` or `` `bqa-43` `` from PDF prose only."""
    fenced_split_re = re.compile(r"(```[\s\S]*?```|~~~[\s\S]*?~~~)")
    parts = fenced_split_re.split(body)
    out: list[str] = []
    for idx, part in enumerate(parts):
        if idx % 2 == 1:
            out.append(part)
            continue
        s = part
        s = re.sub(r"\s*\(\s*`?bqa-\d+`?(?:\s*,\s*`?bqa-\d+`?)*\s*\)", "", s)
        s = re.sub(r",\s*`?bqa-\d+`?", "", s)
        s = re.sub(r"\s*`?bqa-\d+`?\s*([:—–\-)])", r"\1", s)
        s = re.sub(r"\s*`?bqa-\d+`?", "", s)
        s = re.sub(r"\s*\(\s*`?is_constructive:\s*(?:true|false)`?\s*\)", "", s)
        s = re.sub(r"`#H(\d+)`", r"$H_\1$", s)
        out.append(s)
    return "".join(out)


def _rewrite_v2_container_directives(body: str, note_slug: str, *, lang: str) -> str:
    """Rewrite UMKO v2.0 `:::type[title]{#id ...}` into Pandoc Fenced Divs for `umko_export.lua`."""
    lines = body.splitlines()
    out: list[str] = []
    in_fence = False
    fence_char = ""
    fence_len = 0
    stack: list[tuple[int, bool, bool]] = []  # (colons, emitted_div, skip_subtree)
    skip_depth = 0

    for ln in lines:
        fm = re.match(r"^[ \t]*(`{3,}|~{3,})", ln)
        if fm:
            ch, flen = fm.group(1)[0], len(fm.group(1))
            if not in_fence:
                in_fence, fence_char, fence_len = True, ch, flen
            elif (
                ch == fence_char
                and flen >= fence_len
                and re.match(r"^[ \t]*(`{3,}|~{3,})[ \t]*$", ln)
            ):
                in_fence = False
            if skip_depth == 0:
                out.append(ln)
            continue
        if in_fence:
            if skip_depth == 0:
                out.append(ln)
            continue

        parsed = _parse_directive_open_line(ln)
        if parsed:
            colons, raw_dtype, raw_title, attr_str = parsed
            dtype = raw_dtype.lower()
            title = _normalize_title_math(raw_title, lang)
            anchor_id, kv, flags = _parse_dir_attrs(attr_str)
            fence = ":" * colons

            if skip_depth > 0:
                stack.append((colons, False, True))
                skip_depth += 1
                continue

            if dtype in ("step", "fade-step"):
                is_dist = "distractor" in flags or kv.get("distractor") == "true"
                if is_dist:
                    stack.append((colons, False, True))
                    skip_depth += 1
                    continue
                attrs = f'.umko-step title="{_escape_pandoc_attr(title)}"'
                out.append(f"\n{fence} {{{attrs}}}\n")
                stack.append((colons, True, False))
                continue

            if dtype in _V2_BOX_DIRECTIVES:
                if dtype == "warrant":
                    mapped_type = "hint"
                    default_title = "Justification" if lang == "en" else "توجیه گام"
                elif dtype == "quick-check":
                    mapped_type = "question"
                    default_title = "Quick Check" if lang == "en" else "پرسش سریع"
                else:
                    mapped_type = dtype
                    default_title = ""
                use_title = title or default_title
                attrs = f'.umko-box type="{mapped_type}" title="{_escape_pandoc_attr(use_title)}"'
                if anchor_id:
                    attrs += f' label="umko-{note_slug}:{anchor_id}"'
                out.append(f"\n{fence} {{{attrs}}}\n")
                stack.append((colons, True, False))
                continue

            if dtype in ("tab", "pane"):
                out.append(f"\n**{title}:**\n" if title else "")
                stack.append((colons, False, False))
                continue

            stack.append((colons, False, False))
            continue

        cm = _DIR_CLOSE_RE.match(ln)
        if cm and stack:
            colons = len(cm.group(1))
            if stack[-1][0] == colons:
                _, emitted_div, was_skip = stack.pop()
                if was_skip:
                    skip_depth = max(0, skip_depth - 1)
                elif emitted_div:
                    out.append(f"\n{':' * colons}\n")
                continue

        if skip_depth == 0:
            out.append(ln)

    return "\n".join(out)


def _png_aspect_ratio(path: Path) -> float | None:
    """Return height/width aspect ratio from a PNG IHDR header without PIL."""
    try:
        data = path.read_bytes()[:24]
        if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n":
            return None
        w, h = struct.unpack(">II", data[16:24])
        return (h / w) if w > 0 else None
    except OSError:
        return None


def _load_json_manifest(path: Path) -> dict[str, str]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _preprocess_umko_markdown_for_latex(
    raw: str,
    note_slug: str,
    lookup: dict[str, str],
    slug_to_title: dict[str, str] | None = None,
    *,
    mode: str = "full",
    include_solutions: bool = True,
    lang: str = "fa",
    site_url: str = "https://atomathix.ir",
) -> tuple[str, str]:
    """Convert UMKO v1.x/v2.0 Markdown extensions into clean Pandoc-ready Markdown."""
    titles_map = slug_to_title or {}
    m = _FRONTMATTER_RE.match(raw)
    fm: dict[str, Any] = {}
    body = raw
    if m:
        try:
            fm = yaml.safe_load(m.group(1)) or {}
        except yaml.YAMLError:
            fm = {}
        body = raw[m.end() :]

    raw_title = (
        str(fm.get("title_en") or fm.get("title_fa") or note_slug)
        if lang == "en"
        else str(fm.get("title_fa") or fm.get("title_en") or note_slug)
    )
    title_display = _normalize_title_math(raw_title, lang)

    if mode == "cheatsheet":
        extracted = _extract_cheatsheet_blocks(body)
        if not extracted:
            return title_display, ""
        body = f"# {title_display}\n\n{extracted}\n"
    elif not re.search(r"(?m)^#\s+\S", body):
        body = f"# {title_display}\n\n{body.lstrip()}"
    else:
        body = re.sub(
            r"(?m)^(#{1,4}\s+)(.+)$",
            lambda hm: f"{hm.group(1)}{_normalize_title_math(hm.group(2), lang)}",
            body,
        )

    # 0. Clean internal pipeline tags (e.g. bqa-26) in PDF prose only
    body = _strip_pipeline_tags(body)

    # 0b. Strip leading redundant numbering on h2/h3 inside notes (`## ۱. تعریف` -> `## تعریف`)
    # since `secnumdepth=1` gives clean unnumbered subsections.
    # (Leave explicit chapter/theorem numbers like `## ۲.۳۲` untouched!)

    # 1. Transform fenced `quiz` blocks into clean numbered MCQ callouts
    def _quiz_repl(match: re.Match[str]) -> str:
        try:
            q = yaml.safe_load(match.group(1)) or {}
        except yaml.YAMLError:
            err_lbl = "Self-Check (YAML error)" if lang == "en" else "خودآزمایی (خطای YAML)"
            return f"\n> [!question] {err_lbl}\n"
        prompt = str(q.get("prompt") or "").strip()
        opts = q.get("options") or []
        q_title = "Self-Check" if lang == "en" else "خودآزمایی تعاملی"
        lines = [f"> [!question] {q_title}", ">", f"> {prompt}", ">"]
        correct_idx = None
        correct_fb = ""
        for idx, opt in enumerate(opts, start=1):
            if not isinstance(opt, dict):
                continue
            lines.append(f"> {idx}. {str(opt.get('text') or '').strip()}")
            if opt.get("correct") is True:
                correct_idx = idx
                fb_raw = str(opt.get("feedback") or "").strip()
                correct_fb = _normalize_ascii_math_prose(fb_raw, lang)
        if include_solutions and correct_idx is not None:
            ans_title = "Answer Key" if lang == "en" else "کلید پاسخ"
            opt_lbl = f"Option {correct_idx}" if lang == "en" else f"گزینهٔ {correct_idx}"
            lines.extend(["", f"> [!answer] {ans_title}", ">", f"> **{opt_lbl}:** {correct_fb}"])
        return "\n" + "\n".join(lines) + "\n"

    body = re.sub(r"```quiz\s*\n([\s\S]*?)```", _quiz_repl, body)

    # 2. Transform interactive web blocks & Mermaid diagrams into lab boxes + QR + PNG posters
    repo_root = Path(__file__).resolve().parents[2]
    data_dir = repo_root / "frontend" / "src" / "data"
    ggb_posters = _load_json_manifest(data_dir / "geogebra-posters.json")
    mmd_posters = _load_json_manifest(data_dir / "mermaid-posters.json")
    url_slug = (
        f"{note_slug}--en" if (lang == "en" and not note_slug.endswith("--en")) else note_slug
    )
    clean_site_url = site_url.rstrip("/")

    def _visual_repl(match: re.Match[str]) -> str:
        fence_lang = match.group(1).lower()
        content = match.group(2)
        caption = ""
        cap_m = re.search(r"caption:\s*[\"']([^\"']+)[\"']", content)
        if cap_m:
            caption = cap_m.group(1).strip()
        id_m = re.search(r"(?:^|\n)\s*id:\s*[\"']?([a-zA-Z0-9_-]+)[\"']?", content)
        lab_id = id_m.group(1) if id_m else ""

        if lang == "en":
            label_map = {
                "geogebra": "Interactive GeoGebra Lab",
                "ggb": "Interactive GeoGebra Lab",
                "mathplot": "Interactive MathPlot Figure",
                "microlab": "Interactive Microlab",
                "mafs": "Interactive Mafs Figure",
                "jsxgraph": "Interactive JSXGraph Figure",
                "fletcher": "Fletcher Commutative Diagram",
                "mermaid": "Conceptual Roadmap Diagram",
            }
            default_desc = "Open the interactive version online by scanning the QR code."
        else:
            label_map = {
                "geogebra": "آزمایشگاه تعاملی جئوجبرا",
                "ggb": "آزمایشگاه تعاملی جئوجبرا",
                "mathplot": "نمودار تعاملی MathPlot",
                "microlab": "آزمایشگاه تعاملی",
                "mafs": "نمودار تعاملی Mafs",
                "jsxgraph": "نمودار هندسی JSXGraph",
                "fletcher": "دیاگرام جابه‌جایی Fletcher",
                "mermaid": "نمودار ساختاری و نقشهٔ مفهومی",
            }
            default_desc = "برای اجرای نسخهٔ تعاملی، کد QR را اسکن کنید یا روی نشانی زیر کلیک کنید."

        title = label_map.get(fence_lang, f"Interactive {fence_lang}")
        online_url = f"{clean_site_url}/notes/{url_slug}" if note_slug else f"{clean_site_url}/labs"

        abs_poster = ""
        if fence_lang == "mermaid":
            h = hashlib.sha256(content.strip().encode("utf-8")).hexdigest()[:16]
            rel_poster = mmd_posters.get(f"hash:{h}", "")
            if rel_poster:
                cand = repo_root / "frontend" / "public" / rel_poster.lstrip("/")
                if cand.is_file():
                    abs_poster = str(cand)
        else:
            rel_poster = ggb_posters.get(f"id:{lab_id}", "") if lab_id else ""
            if rel_poster and rel_poster.lower().endswith((".png", ".jpg", ".jpeg")):
                cand = repo_root / "frontend" / "public" / rel_poster.lstrip("/")
                if cand.is_file():
                    abs_poster = str(cand)

        desc = caption or ("" if abs_poster and fence_lang == "mermaid" else default_desc)
        maxh = "0.40\\textheight"
        if abs_poster and abs_poster.lower().endswith(".png"):
            ratio = _png_aspect_ratio(Path(abs_poster))
            if ratio is not None:
                if fence_lang == "mermaid":
                    if ratio > 1.15:
                        maxh = "0.74\\textheight"
                    elif ratio > 0.70:
                        maxh = "0.56\\textheight"
                elif ratio > 0.85:
                    maxh = "0.50\\textheight"
                else:
                    maxh = "0.45\\textheight"

        legend_lines: list[str] = []
        legend_colors: list[str] = []
        panel_paths: list[str] = []
        panel_labels: list[str] = []
        if fence_lang in {"geogebra", "ggb", "mathplot", "microlab"}:
            try:
                parsed_cfg = yaml.safe_load(content)
            except Exception:
                parsed_cfg = None
            raw_pdf_states = parsed_cfg.get("pdfStates") if isinstance(parsed_cfg, dict) else None
            if lab_id and isinstance(raw_pdf_states, list) and len(raw_pdf_states) >= 2:
                rel_panels = ggb_posters.get(f"panels:{lab_id}", [])
                if isinstance(rel_panels, list) and len(rel_panels) >= 2:
                    for idx, rel_p in enumerate(rel_panels[: len(raw_pdf_states)]):
                        if not isinstance(rel_p, str):
                            continue
                        cand = repo_root / "frontend" / "public" / rel_p.lstrip("/")
                        if cand.is_file():
                            panel_paths.append(str(cand))
                            st_entry = raw_pdf_states[idx] if idx < len(raw_pdf_states) else {}
                            if isinstance(st_entry, dict):
                                lbl = str(st_entry.get("label") or f"({idx + 1})")
                            else:
                                lbl = f"({idx + 1})"
                            panel_labels.append(lbl.replace("|", "/"))
            raw_explain = parsed_cfg.get("explain") if isinstance(parsed_cfg, dict) else None
            if isinstance(raw_explain, list):
                for entry in raw_explain[:4]:
                    if isinstance(entry, str) and entry.strip():
                        legend_colors.append("")
                        legend_lines.append(f"- {entry.strip()}")
                    elif isinstance(entry, dict):
                        txt = str(entry.get("text") or "").strip()
                        if not txt:
                            continue
                        color = str(entry.get("color") or "").strip().lstrip("#")
                        tag = str(entry.get("tag") or "").strip()
                        if not re.fullmatch(r"[0-9a-fA-F]{6}", color):
                            color = ""
                        legend_colors.append(color.upper())
                        if tag:
                            legend_lines.append(f"- **{tag}:** {txt}")
                        else:
                            legend_lines.append(f"- {txt}")

        colors_attr = ",".join(legend_colors)
        panel_attr = ""
        if len(panel_paths) >= 2:
            panel_attr = (
                f' panels="{_escape_pandoc_attr("|".join(panel_paths))}"'
                f' panel_labels="{_escape_pandoc_attr("|".join(panel_labels))}"'
            )
        attrs = (
            f'.umko-lab title="{_escape_pandoc_attr(title)}" '
            f'url="{_escape_pandoc_attr(online_url)}" '
            f'poster="{_escape_pandoc_attr(abs_poster)}" '
            f'maxh="{maxh}" '
            f'colors="{colors_attr}" '
            f'caption="{_escape_pandoc_attr(desc)}"{panel_attr}'
        )
        if legend_lines:
            return f"\n:::: {{{attrs}}}\n" + "\n".join(legend_lines) + "\n::::\n"
        return f"\n:::: {{{attrs}}}\n::::\n"

    body = re.sub(
        r"```(geogebra|ggb|mathplot|microlab|mafs|jsxgraph|fletcher|mermaid)\s*\n([\s\S]*?)```",
        _visual_repl,
        body,
    )

    # 3. Normalize `python runnable` -> `python`
    body = re.sub(r"```python\s+runnable\b", "```python", body)

    # 4. Strip HTML comments before directive & inline processing
    body = re.sub(r"<!--[\s\S]*?-->", "", body)

    # 5. Rewrite UMKO v2.0 container directives (:::theorem, :::::proof, ::::step, :::warrant, ...)
    body = _rewrite_v2_container_directives(body, note_slug, lang=lang)

    # 5b. Process inline UMKO v2.0 directives outside fenced code blocks
    # (allows inline backticks like `:sidenote[Use the `mode` slider ...]`!).
    fenced_only_split = re.compile(r"(```[\s\S]*?```|~~~[\s\S]*?~~~)")
    inline_dir_re = re.compile(
        r":(hyp|goal|param|cloze|sidenote)\["
        r"((?:[^\[\]\n]|\[\[[^\]\n]*\]\]|\[[^\[\]\n]*\])*)\]"
        r"(?:\{([^}\n]*)\})?"
    )

    def _process_inline_dirs_in_chunk(chunk: str) -> str:
        def _repl(dm: re.Match[str]) -> str:
            # Skip if match starts inside an inline code span (odd backticks earlier on same line)
            line_start = chunk.rfind("\n", 0, dm.start()) + 1
            if chunk[line_start : dm.start()].count("`") % 2 == 1:
                return dm.group(0)
            dname, text, attr_str = dm.group(1), dm.group(2), dm.group(3) or ""
            aid, _, _ = _parse_dir_attrs(attr_str)
            if dname in ("hyp", "goal"):
                tag = f"**({aid})** " if aid else ""
                return f"{tag}{text}"
            if dname == "cloze":
                return f"**{text}**"
            if dname == "param":
                return f"*{text}*"
            if dname == "sidenote":
                return f"^[{_normalize_ascii_math_prose(text, lang)}]"
            return text

        return inline_dir_re.sub(_repl, chunk)

    code_parts = fenced_only_split.split(body)
    for cidx in range(0, len(code_parts), 2):
        code_parts[cidx] = _process_inline_dirs_in_chunk(code_parts[cidx])
    body = "".join(code_parts)

    # 5c. Replace non-Vazirmatn Unicode math symbols & bare `{x_n}` outside code/math (0 tofu!)
    body = _replace_unicode_math_outside_latex(body)

    # 6. Process wikilinks outside code blocks/spans (allowing `$...$` inside link aliases!),
    #    then process legacy block anchors strictly outside code/math!
    code_only_split = re.compile(r"(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)")

    def _wiki_repl(wm: re.Match[str]) -> str:
        is_embed = wm.group(1) == "!"
        inner = wm.group(2).strip()
        has_alias = "|" in inner
        raw_t, alias = inner.split("|", 1) if has_alias else (inner, "")
        raw_t = raw_t.strip()
        alias = alias.strip()
        t_file, t_anch = raw_t.split("#", 1) if "#" in raw_t else (raw_t, "")
        t_file = t_file.strip()
        t_anch = t_anch.strip()
        target_slug = lookup.get(t_file.lower(), note_slug if not t_file else "")
        if is_embed and not target_slug:
            attach_lbl = "Attachment" if lang == "en" else "رسانهٔ پیوست"
            return f"*({attach_lbl}: {t_file})*"
        label = f"umko-{target_slug}" if target_slug else ""
        if label and t_anch:
            clean_anch = t_anch[1:] if t_anch.startswith("^") else t_anch
            label = f"{label}:{clean_anch}"
        if has_alias and alias:
            display = alias.lstrip("#^")
        elif target_slug and target_slug in titles_map:
            display = titles_map[target_slug]
        else:
            display = t_file
        if label:
            return f"[{display}](#{label})"
        return display

    wiki_parts = code_only_split.split(body)
    for widx in range(0, len(wiki_parts), 2):
        wiki_parts[widx] = re.sub(
            r"(!?)\[\[([^\]\n]+)\]\](?:\{[^}\n]+\})?",
            _wiki_repl,
            wiki_parts[widx],
        )
    body = "".join(wiki_parts)

    parts = _PROTECTED_SPLIT_RE.split(body)
    processed_parts: list[str] = []
    for idx, part in enumerate(parts):
        if idx % 2 == 1:
            processed_parts.append(part)
            continue
        s = re.sub(
            r"(?m)^[ \t]*\^([a-zA-Z0-9-]+)[ \t]*$",
            lambda bm: f"\\phantomsection\\label{{umko-{note_slug}:{bm.group(1)}}}",
            part,
        )
        processed_parts.append(s)

    return title_display, "".join(processed_parts)


def _prepare_local_fonts(
    out_dir: Path,
    font_dir: Path | None,
    *,
    lang: str,
    font_family: str = "vazirmatn",
) -> tuple[bool, bool, str]:
    """Copy static TTF fonts into `<out_dir>/fonts/` for self-contained XeLaTeX builds.

    Returns `(has_local_text_fonts, has_local_mono_fonts, resolved_family)`.
    """
    dest = out_dir / "fonts"
    dest.mkdir(parents=True, exist_ok=True)

    mono_reg, mono_bold = _detect_mono_font_files()
    has_mono = False
    if mono_reg:
        shutil.copy2(mono_reg, dest / "DejaVuSansMono.ttf")
        if mono_bold:
            shutil.copy2(mono_bold, dest / "DejaVuSansMono-Bold.ttf")
        has_mono = (dest / "DejaVuSansMono.ttf").is_file()

    if lang == "en":
        return False, has_mono, "en"

    detected = _detect_font_dir(font_family, font_dir)
    if not detected:
        return False, has_mono, font_family

    if font_family == "sahel" and (detected / "Sahel.ttf").is_file():
        for fname in ("Sahel.ttf", "Sahel-Bold.ttf", "Sahel-Light.ttf", "Sahel-SemiBold.ttf"):
            src = detected / fname
            if src.is_file():
                shutil.copy2(src, dest / fname)
        return (dest / "Sahel.ttf").is_file(), has_mono, "sahel"

    for fname in (
        "Vazirmatn-Regular.ttf",
        "Vazirmatn-Bold.ttf",
        "Vazirmatn-Light.ttf",
        "Vazirmatn-SemiBold.ttf",
    ):
        src = detected / fname
        if src.is_file():
            shutil.copy2(src, dest / fname)
    return (dest / "Vazirmatn-Regular.ttf").is_file(), has_mono, "vazirmatn"


def _build_color_and_box_defs(lang: str) -> str:
    """Harmonized academic palette + non-nested page-breakable ``umkoboxdepth`` box system."""
    is_en = lang == "en"
    open_interactive = (
        "Open interactive version:" if is_en else "اجرای نسخهٔ تعاملی:"
    )
    spine_side = "leftrule=1.1mm, rightrule=0.2mm" if is_en else "rightrule=1.1mm, leftrule=0.2mm"
    marker = r"\triangleright" if is_en else r"\triangleleft"
    mp_rule = (
        ""
        if is_en
        else (
            r"\def\mpfootnoterule{"
            r"\kern-3pt\hbox to\linewidth{\hfill\rule{0.4\linewidth}{0.4pt}}\kern2.6pt}"
        )
    )

    return rf"""
\definecolor{{umkoPrimary}}{{HTML}}{{163A5F}}
\definecolor{{umkoAccent}}{{HTML}}{{C97A16}}
\definecolor{{umkoTeal}}{{HTML}}{{0F6B6B}}
\definecolor{{umkoGreen}}{{HTML}}{{1E6B45}}
\definecolor{{umkoCrimson}}{{HTML}}{{A62C2B}}
\definecolor{{umkoPurple}}{{HTML}}{{5B3E8C}}
\definecolor{{umkoSlate}}{{HTML}}{{475569}}
\definecolor{{umkoLink}}{{HTML}}{{1D4E89}}
\definecolor{{umkoUrl}}{{HTML}}{{0F6B6B}}
\definecolor{{umkoCodeBg}}{{HTML}}{{F1F5F9}}
\definecolor{{umkoCodeBorder}}{{HTML}}{{CBD5E1}}

\makeatletter
\tcbset{{
  enhanced,
  breakable,
  boxrule=0.4pt,
  arc=2mm,
  left=4mm, right=4mm, top=2.6mm, bottom=2.6mm,
  fonttitle=\bfseries\small,
  before=\par\if@nobreak\else\addpenalty{{-50}}\fi\addvspace{{3.2mm}}\noindent,
  after skip=3.2mm,
  toptitle=1.4mm, bottomtitle=1.4mm,
  parbox=false,
  before upper={{\renewcommand{{\thempfootnote}}{{\fnsymbol{{mpfootnote}}}}{mp_rule}}},
  pad at break=2mm,
  overlay broken={{}}
}}

\newcount\umkoboxdepth
\umkoboxdepth=0

\newcommand{{\umkoDefineBox}}[4]{{%
  \newenvironment{{#1}}[1]{{%
    \ifnum\umkoboxdepth=0\relax
      \advance\umkoboxdepth by 1\relax
      \begin{{tcolorbox}}[colback=#2, colframe=#3, title={{##1}}, #4]%
    \else
      \advance\umkoboxdepth by 1\relax
      \par\medskip
      \noindent\textcolor{{#3}}{{\textbf{{${marker}$~##1}}}}\par\nopagebreak[4]\smallskip
      \begin{{list}}{{}}{{
        \setlength{{\leftmargin}}{{{"4mm" if is_en else "1.5mm"}}}
        \setlength{{\rightmargin}}{{{"1.5mm" if is_en else "4mm"}}}
        \setlength{{\topsep}}{{0pt}}
        \setlength{{\partopsep}}{{0pt}}
        \setlength{{\parsep}}{{0.4em}}
        \setlength{{\itemsep}}{{0pt}}
        \@beginparpenalty=10000
      }}\item\relax
    \fi
  }}{{%
    \ifnum\umkoboxdepth=1\relax
      \end{{tcolorbox}}%
      \advance\umkoboxdepth by -1\relax
    \else
      \end{{list}}%
      \advance\umkoboxdepth by -1\relax
      \par\medskip
    \fi
  }}%
}}
\makeatother

% Core mathematical boxes
\umkoDefineBox{{definitionbox}}{{umkoTeal!5}}{{umkoTeal}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{axiombox}}{{umkoPrimary!6}}{{umkoPrimary}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{propertybox}}{{umkoPurple!5}}{{umkoPurple}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{theorembox}}{{umkoPrimary!6}}{{umkoPrimary}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{lemmabox}}{{umkoGreen!5}}{{umkoGreen}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{corollarybox}}{{umkoPurple!5}}{{umkoPurple}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{proofbox}}{{umkoSlate!4}}{{umkoSlate!85!black}}
  {{colbacktitle=umkoSlate!14, coltitle=umkoSlate!95!black, {spine_side}, boxrule=0.3pt}}
\umkoDefineBox{{algorithmbox}}{{umkoPrimary!5}}{{umkoPrimary!85!black}}{{coltitle=white}}

% Pedagogical, exam & warning boxes
\umkoDefineBox{{pitfallbox}}{{umkoCrimson!5}}{{umkoCrimson}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{solutionbox}}{{umkoGreen!5}}{{umkoGreen}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{answerbox}}{{umkoGreen!7}}{{umkoGreen}}{{coltitle=white}}
\umkoDefineBox{{remarkbox}}{{umkoSlate!4}}{{umkoSlate!70!black}}
  {{colbacktitle=umkoSlate!12, coltitle=umkoSlate!95!black, boxrule=0.3pt}}
\umkoDefineBox{{tldrbox}}{{umkoPurple!5}}{{umkoPurple!85!black}}{{coltitle=white}}
\umkoDefineBox{{notebox}}{{umkoPrimary!4}}{{umkoPrimary!80!black}}
  {{colbacktitle=umkoPrimary!12, coltitle=umkoPrimary, boxrule=0.3pt}}
\umkoDefineBox{{infobox}}{{umkoTeal!4}}{{umkoTeal!85!black}}
  {{colbacktitle=umkoTeal!12, coltitle=umkoTeal, boxrule=0.3pt}}
\umkoDefineBox{{tipbox}}{{umkoAccent!6}}{{umkoAccent!90!black}}{{coltitle=white}}
\umkoDefineBox{{hintbox}}{{umkoAccent!5}}{{umkoAccent!80!black}}
  {{colbacktitle=umkoAccent!16, coltitle=umkoAccent!55!black, boxrule=0.3pt}}
\umkoDefineBox{{successbox}}{{umkoGreen!5}}{{umkoGreen!85!black}}{{coltitle=white}}
\umkoDefineBox{{questionbox}}{{umkoAccent!6}}{{umkoAccent!95!black}}
  {{coltitle=white, {spine_side}}}
\umkoDefineBox{{warningbox}}{{umkoAccent!8}}{{umkoAccent!85!black}}{{coltitle=white}}
\umkoDefineBox{{dangerbox}}{{umkoCrimson!6}}{{umkoCrimson}}{{coltitle=white, {spine_side}}}
\umkoDefineBox{{examplebox}}{{umkoPurple!4}}{{umkoPurple!75!black}}
  {{colbacktitle=umkoPurple!12, coltitle=umkoPurple, boxrule=0.3pt}}
\umkoDefineBox{{quotebox}}{{umkoSlate!3}}{{umkoSlate!55!black}}
  {{colbacktitle=umkoSlate!10, coltitle=umkoSlate!90!black, boxrule=0.25pt}}

% Visual lab / Mermaid box with QR code & scaled PNG poster
\newenvironment{{visuallabbox}}[2]{{%
  \begin{{tcolorbox}}[
    breakable=false,
    colback=white,
    colframe=umkoTeal,
    colbacktitle=umkoTeal,
    coltitle=white,
    title={{#1}},
    boxrule=0.5pt,
    top=2.5mm, bottom=2.5mm, left=3.5mm, right=3.5mm,
    after upper={{%
      \par\vspace{{5pt}}{{\color{{umkoTeal!30}}\hrule height 0.4pt}}\vspace{{5pt}}
      \noindent\begin{{minipage}}[c]{{1.7cm}}
        \centering\qrcode[height=1.45cm]{{#2}}
      \end{{minipage}}\hfill
      \begin{{minipage}}[c]{{\dimexpr\linewidth-2.1cm\relax}}
        {{\footnotesize\color{{umkoSlate}} {open_interactive}\par
        \textcolor{{umkoUrl}}{{\href{{#2}}{{\nolinkurl{{#2}}}}}}}}
      \end{{minipage}}
    }}
  ]%
}}{{%
  \end{{tcolorbox}}%
}}

% Inline code pill for Persian tokens (avoids LMMono missing glyphs!)
\newcommand{{\umkoperscode}}[1]{{\colorbox{{umkoCodeBg}}{{\strut\footnotesize #1}}}}

% Styled code block container (subtle slate card with rounded corners)
\newenvironment{{umkocodebox}}{{%
  \begin{{tcolorbox}}[
    breakable,
    colback=umkoCodeBg,
    colframe=umkoCodeBorder,
    boxrule=0.4pt,
    arc=1.5mm,
    left=3mm, right=3mm, top=2mm, bottom=2mm,
    before upper={{\small}}
  ]%
}}{{%
  \end{{tcolorbox}}%
}}
"""


def _build_cover_page(
    title: str,
    subtitle: str,
    author: str,
    site_url: str,
    lang: str,
    mode: str,
) -> str:
    is_en = lang == "en"
    mode_badge = (
        ("Exam Cheatsheet Edition" if mode == "cheatsheet" else "Complete Study Edition")
        if is_en
        else (
            "نسخهٔ چکیده‌نامه و مرور شب امتحان"
            if mode == "cheatsheet"
            else "نسخهٔ جامع مطالعه و خودآموز"
        )
    )
    eco_label = "Atomathix Digital Garden" if is_en else "باغ دانش ریاضیات Atomathix"
    scan_note = (
        "Interactive graph, GeoGebra labs & live updates"
        if is_en
        else "گراف دانش، آزمایشگاه‌های تعاملی و به‌روزرسانی‌های آنلاین"
    )
    edition_line = "December 2026" if is_en else "آذر ۱۴۰۵"
    stripe_x1 = "current page.north west" if is_en else "current page.north east"
    stripe_x2 = (
        "$(current page.south west) + (1.9cm, 0)$"
        if is_en
        else "$(current page.south east) + (-1.9cm, 0)$"
    )
    accent_x1 = (
        "$(current page.north west) + (1.9cm, 0)$"
        if is_en
        else "$(current page.north east) + (-1.9cm, 0)$"
    )
    accent_x2 = (
        "$(current page.south west) + (2.06cm, 0)$"
        if is_en
        else "$(current page.south east) + (-2.06cm, 0)$"
    )
    short_url = re.sub(r"^https?://", "", site_url.rstrip("/"))
    url_display = (
        rf"\texttt{{{_escape_tex(short_url)}}}"
        if is_en
        else rf"\lr{{\textbf{{{_escape_tex(short_url)}}}}}"
    )

    return rf"""\begin{{titlepage}}
\newgeometry{{top=1.5cm, bottom=1.5cm, left=1.8cm, right=1.8cm}}
\begin{{tikzpicture}}[remember picture, overlay]
  \fill[white] (current page.south west) rectangle (current page.north east);
  \fill[umkoPrimary] ({stripe_x1}) rectangle ({stripe_x2});
  \fill[umkoAccent] ({accent_x1}) rectangle ({accent_x2});

  \begin{{scope}}[shift={{(current page.north west)}}, opacity=0.22, color=umkoPrimary]
    \tikzstyle{{gnode}}=[
      circle, fill=umkoPrimary!12, draw=umkoPrimary,
      thick, inner sep=3pt, font=\normalsize
    ]
    \tikzstyle{{gedge}}=[draw=umkoPrimary!45, line width=1pt]
    \node[gnode] (N1) at (3.2, -2.0) {{$\pi$}};
    \node[gnode] (N2) at (6.8, -1.2) {{}};
    \node[gnode] (N3) at (10.5, -2.4) {{$\forall$}};
    \node[gnode] (N4) at (14.8, -1.4) {{$\mathbb{{R}}$}};
    \node[gnode] (N5) at (17.2, -3.5) {{$\in$}};
    \node[gnode] (N6) at (4.5, -4.6) {{$\Sigma$}};
    \node[gnode] (N7) at (8.5, -5.8) {{$\infty$}};
    \node[gnode] (N8) at (13.2, -5.0) {{$\subset$}};
    \node[gnode] (N9) at (6.2, -7.2) {{$\emptyset$}};
    \node[gnode] (N10) at (15.8, -7.0) {{$\int$}};
    \draw[gedge] (N1) -- (N2) -- (N3) -- (N4) -- (N5);
    \draw[gedge] (N1) -- (N6) -- (N7) -- (N3);
    \draw[gedge] (N3) -- (N8) -- (N4);
    \draw[gedge] (N6) -- (N9) -- (N7) -- (N8) -- (N10);
    \draw[gedge] (N8) -- (N5);
  \end{{scope}}
\end{{tikzpicture}}

\begin{{center}}
\vspace*{{4.8cm}}

{{\colorbox{{umkoAccent!14}}{{\strut\hspace{{0.6em}}%
\small\bfseries\color{{umkoAccent!75!black}} {_escape_tex(mode_badge)}%
\hspace{{0.6em}}}}}}

\vspace{{0.9cm}}

{{\fontsize{{30}}{{40}}\selectfont\bfseries\color{{umkoPrimary}} {_escape_tex(title)}}}

\vspace{{0.65cm}}

{{\large\color{{umkoTeal}} {_escape_tex(subtitle)}}}

\vspace{{1.1cm}}

\textcolor{{umkoAccent}}{{\rule{{9.5cm}}{{1.8pt}}}}

\vspace{{1.2cm}}

{{\large\bfseries\color{{umkoSlate}} {_escape_tex(author)}}}

\vfill

\begin{{tcolorbox}}[
  enhanced,
  breakable=false,
  colback=umkoPrimary!4,
  colframe=umkoPrimary,
  width=9.2cm,
  arc=3mm,
  boxrule=0.6mm,
  halign=center,
  top=4mm, bottom=4mm
]
  {{\large\bfseries\color{{umkoPrimary}} {_escape_tex(eco_label)}}}\\[0.35cm]
  \qrcode[height=2.2cm]{{{site_url.rstrip("/")}}}\\[0.25cm]
  \href{{{site_url.rstrip("/")}}}{{{url_display}}}\\[0.15cm]
  {{\footnotesize\color{{umkoSlate}} {_escape_tex(scan_note)}}}
\end{{tcolorbox}}

\vspace{{0.5cm}}
{{\small\color{{umkoSlate}} {_escape_tex(edition_line)}}}
\end{{center}}
\restoregeometry
\end{{titlepage}}
"""


def _build_guide_page(site_url: str, lang: str) -> str:
    clean_url = site_url.rstrip("/")
    bare_url = _escape_tex(re.sub(r"^https?://", "", clean_url))
    if lang == "en":
        return rf"""\thispagestyle{{empty}}
\vspace*{{\fill}}
\begin{{tcolorbox}}[colback=umkoPrimary!3, colframe=umkoPrimary,
  title={{How to Use This Book Alongside Atomathix}}]
This textbook is generated directly from the modular atomic knowledge vault of
\textbf{{Atomathix Digital Garden}}:
\begin{{enumerate}}
  \item \textbf{{Linear deep study (this PDF):}} Every definition, theorem,
  motivation box, structured proof, counterexample, and worked exercise is
  ordered pedagogically for distraction-free reading and printing.
  \item \textbf{{Interactive knowledge graph \& 3-layer visual labs (web):}} Visit
  \href{{{clean_url}}}{{\texttt{{{bare_url}}}}} or scan any QR code inside a
  diagram strip to launch live MathPlot v2, Microlab, and GeoGebra labs,
  Exam Drill (collapsible self-test proofs), bilingual EN/FA toggle, and
  prerequisite dependency graphs.
  \item \textbf{{Preface \& annotated sources:}} See the opening unnumbered
  chapters for the pedagogical philosophy, source introductions, and study guides.
\end{{enumerate}}
\end{{tcolorbox}}
\vspace{{0.6cm}}
\begin{{tcolorbox}}[colback=white, colframe=umkoSlate!60,
  title={{License \& Attribution}}]
Authored and typeset within the Atomathix ecosystem under
\textbf{{CC BY-NC-SA 4.0}} for non-commercial educational use. Sources and
companion references are cited inside each chapter.
\end{{tcolorbox}}
\vspace*{{\fill}}
\clearpage
"""
    return rf"""\thispagestyle{{empty}}
\vspace*{{\fill}}
\begin{{tcolorbox}}[colback=umkoPrimary!3, colframe=umkoPrimary,
  title={{راهنمای استفاده از این کتاب در کنار پایگاه دانش \lr{{Atomathix}}}}]
این کتاب به‌صورت مستقیم از مخزن یادداشت‌های اتمیک پایگاه دانش
\textbf{{\lr{{Atomathix}}}} تولید شده است:
\begin{{enumerate}}
  \item \textbf{{مطالعهٔ خطی و عمیق (همین نسخهٔ \lr{{PDF}}):}} تمام تعاریف،
  قضایا، جعبه‌های شهود و انگیزه، برهان‌های ساختارمند، مثال‌های نقض و حل تشریحی
  تمرین‌ها به ترتیب آموزشی چیده شده‌اند تا برای مطالعهٔ پیوسته و چاپ مناسب باشند.
  \item \textbf{{گراف دانش و آزمایشگاه‌های تعاملی سه‌لایه (وب‌سایت):}} با مراجعه به
  \href{{{clean_url}}}{{\lr{{\texttt{{{bare_url}}}}}}} یا اسکن کد \lr{{QR}}
  درون نوارهای چندپنلهٔ آزمایشگاه، می‌توانید نمودارهای زندهٔ \lr{{MathPlot v2}}،
  \lr{{Microlab}} و \lr{{GeoGebra}}، حالت خودآزمایی، تغییر زبان فارسی/انگلیسی و
  گراف پیش‌نیاز قضایا را ببینید.
  \item \textbf{{پیش‌گفتار و معرفی کامل منابع:}} برای آشنایی با فلسفهٔ طراحی،
  معرفی آثار مرجع و راهنمای مطالعه، فصل‌های بدون شمارهٔ آغازین این کتاب را ببینید.
\end{{enumerate}}
\end{{tcolorbox}}
\vspace{{0.6cm}}
\begin{{tcolorbox}}[colback=white, colframe=umkoSlate!60,
  title={{حقوق نشر و ارجاع}}]
این اثر در اکوسیستم آموزشی \lr{{Atomathix}} و تحت مجوز
\lr{{CC BY-NC-SA 4.0}} برای استفادهٔ غیرتجاری و آموزشی منتشر شده است. منابع و
کتاب‌های مرجع هر بخش در متن و حاشیهٔ درس‌ها ذکر شده‌اند.
\end{{tcolorbox}}
\vspace*{{\fill}}
\clearpage
"""


def _build_umko_preamble(
    title: str,
    author: str,
    has_local_fonts: bool,
    has_local_mono: bool,
    *,
    lang: str,
    font_family: str,
) -> str:
    is_en = lang == "en"
    mono_block = (
        r"\setmonofont[Path=./fonts/, Extension=.ttf, Scale=0.84, "
        r"UprightFont=DejaVuSansMono, BoldFont=DejaVuSansMono-Bold]{DejaVuSansMono}"
        if has_local_mono
        else r"\setmonofont[Scale=0.84]{DejaVu Sans Mono}"
    )

    if is_en:
        sec_label_fmt = r"\thesection"
        toc_section_fmt = r"""\makeatletter
\renewcommand*\l@section{\@dottedtocline{1}{1.5em}{3.3em}}
\makeatother"""
        lang_and_font_block = rf"""\usepackage{{fontspec}}
\setmainfont{{TeX Gyre Pagella}}[Scale=0.98]
\setsansfont{{TeX Gyre Heros}}[Scale=0.92]
{mono_block}
\linespread{{1.22}}
\def\partname{{Part}}
\def\chaptername{{Chapter}}
\def\contentsname{{Contents}}"""
        ch_align = r"\raggedright"
        sec_align = r"\raggedright"
        hdr_l = r"{\linespread{1.0}\selectfont\small\color{umkoSlate}\nouppercase{\leftmark}}"
        hdr_r = r"{\linespread{1.0}\selectfont\bfseries\color{umkoPrimary}\thepage}"
        ch_tikz = r"""
    \begin{tikzpicture}
      \draw[umkoPrimary, line width=2.2pt] (0, 0) -- (14.2, 0);
      \node[circle, draw=umkoAccent, line width=1.8pt, fill=umkoPrimary,
            minimum size=2.0cm, inner sep=0pt] (chapnode) at (0,0)
        {\color{white}\fontsize{32}{38}\selectfont\bfseries\thechapter};
      \node[fill=white, text=umkoPrimary, inner sep=2pt, anchor=south]
        at (chapnode.north) {\footnotesize\bfseries Chapter};
      \fill[umkoAccent] (14.2, 0) circle (3pt);
    \end{tikzpicture}"""
        part_fmt = r"""\titleformat{\part}[display]
  {\centering\normalfont\Huge\bfseries\color{umkoPrimary}}
  {{\large\color{umkoAccent}\bfseries PART~\thepart}}
  {14pt}
  {\fontsize{28}{36}\selectfont\color{umkoPrimary}}
  [{\vspace{10pt}\textcolor{umkoAccent}{\rule{7cm}{2pt}}}]"""
    else:
        if has_local_fonts and font_family == "sahel":
            fa_fonts = (
                r"\settextfont[Path=./fonts/, Extension=.ttf, Scale=0.94, "
                r"UprightFont=Sahel, BoldFont=Sahel-Bold, "
                r"ItalicFont=Sahel-Light, BoldItalicFont=Sahel-SemiBold]{Sahel}" "\n"
                r"\setlatintextfont[Path=./fonts/, Extension=.ttf, Scale=0.94, "
                r"UprightFont=Sahel, BoldFont=Sahel-Bold]{Sahel}" "\n"
                r"\settextdigitfont[Path=./fonts/, Extension=.ttf, Scale=0.94]{Sahel}" "\n"
                r"\defpersianfont\umkolinkfont[Path=./fonts/, Extension=.ttf, Scale=0.94, "
                r"Color=1D4E89, UprightFont=Sahel, BoldFont=Sahel-Bold]{Sahel}" "\n"
                r"\deflatinfont\umkolinklatin[Path=./fonts/, Extension=.ttf, Scale=0.94, "
                r"Color=1D4E89, UprightFont=Sahel, BoldFont=Sahel-Bold]{Sahel}" "\n"
                r"\defpersianfont\umkourlfont[Path=./fonts/, Extension=.ttf, Scale=0.94, "
                r"Color=0F6B6B, UprightFont=Sahel, BoldFont=Sahel-Bold]{Sahel}" "\n"
                r"\deflatinfont\umkourllatin[Path=./fonts/, Extension=.ttf, Scale=0.94, "
                r"Color=0F6B6B, UprightFont=Sahel, BoldFont=Sahel-Bold]{Sahel}"
            )
        elif has_local_fonts:
            fa_fonts = (
                r"\settextfont[Path=./fonts/, Extension=.ttf, Scale=0.93, "
                r"UprightFont=Vazirmatn-Regular, BoldFont=Vazirmatn-Bold, "
                r"ItalicFont=Vazirmatn-Light, BoldItalicFont=Vazirmatn-SemiBold]"
                r"{Vazirmatn-Regular}" "\n"
                r"\setlatintextfont[Path=./fonts/, Extension=.ttf, Scale=0.93, "
                r"UprightFont=Vazirmatn-Regular, BoldFont=Vazirmatn-Bold]{Vazirmatn-Regular}" "\n"
                r"\settextdigitfont[Path=./fonts/, Extension=.ttf, Scale=0.93]{Vazirmatn-Regular}"
                "\n"
                r"\defpersianfont\umkolinkfont[Path=./fonts/, Extension=.ttf, Scale=0.93, "
                r"Color=1D4E89, UprightFont=Vazirmatn-Regular, BoldFont=Vazirmatn-Bold]"
                r"{Vazirmatn-Regular}" "\n"
                r"\deflatinfont\umkolinklatin[Path=./fonts/, Extension=.ttf, Scale=0.93, "
                r"Color=1D4E89, UprightFont=Vazirmatn-Regular, BoldFont=Vazirmatn-Bold]"
                r"{Vazirmatn-Regular}" "\n"
                r"\defpersianfont\umkourlfont[Path=./fonts/, Extension=.ttf, Scale=0.93, "
                r"Color=0F6B6B, UprightFont=Vazirmatn-Regular, BoldFont=Vazirmatn-Bold]"
                r"{Vazirmatn-Regular}" "\n"
                r"\deflatinfont\umkourllatin[Path=./fonts/, Extension=.ttf, Scale=0.93, "
                r"Color=0F6B6B, UprightFont=Vazirmatn-Regular, BoldFont=Vazirmatn-Bold]"
                r"{Vazirmatn-Regular}"
            )
        else:
            fa_fonts = (
                r"\settextfont[Scale=0.93]{Vazirmatn}" "\n"
                r"\setlatintextfont[Scale=0.93]{Vazirmatn}" "\n"
                r"\settextdigitfont[Scale=0.93]{Vazirmatn}" "\n"
                r"\defpersianfont\umkolinkfont[Scale=0.93, Color=1D4E89]{Vazirmatn}" "\n"
                r"\deflatinfont\umkolinklatin[Scale=0.93, Color=1D4E89]{Vazirmatn}" "\n"
                r"\defpersianfont\umkourlfont[Scale=0.93, Color=0F6B6B]{Vazirmatn}" "\n"
                r"\deflatinfont\umkourllatin[Scale=0.93, Color=0F6B6B]{Vazirmatn}"
            )

        sec_label_fmt = r"\beginL\thesection\endL"
        toc_section_fmt = r"""\makeatletter
\renewcommand*\l@section[2]{%
  \begingroup
  \renewcommand*\numberline[1]{\hb@xt@\@tempdima{\beginL##1\endL\hfil}}%
  \@dottedtocline{1}{1.5em}{3.3em}{#1}{#2}%
  \endgroup
}
\makeatother"""
        lang_and_font_block = rf"""\usepackage{{xepersian}}
{fa_fonts}
{mono_block}
\makeatletter
\newcommand{{\umkolinkstyle}}{{%
  \umkolinkfont\let\xepersian@textdigitfont\umkolinkfont\let\latinfont\umkolinklatin}}
\newcommand{{\umkourlstyle}}{{%
  \umkourlfont\let\xepersian@textdigitfont\umkourlfont\let\latinfont\umkourllatin}}
\renewcommand{{\footnoterule}}{{%
  \kern-3pt\hbox to\textwidth{{\hfill\rule{{0.35\textwidth}}{{0.4pt}}}}\kern2.6pt}}
\makeatother
\linespread{{1.46}}
\def\partname{{بخش}}
\def\chaptername{{فصل}}
\def\contentsname{{فهرست مطالب}}"""
        ch_align = r"\raggedleft"
        sec_align = r"\raggedleft"
        hdr_l = r"{\linespread{1.0}\selectfont\bfseries\color{umkoPrimary}\thepage}"
        hdr_r = r"{\linespread{1.0}\selectfont\small\color{umkoSlate}\nouppercase{\leftmark}}"
        ch_tikz = r"""
    \begin{tikzpicture}
      \draw[umkoPrimary, line width=2.2pt] (0, 0) -- (-14.2, 0);
      \node[circle, draw=umkoAccent, line width=1.8pt, fill=umkoPrimary,
            minimum size=2.0cm, inner sep=0pt] (chapnode) at (0,0)
        {\color{white}\fontsize{32}{38}\selectfont\bfseries\thechapter};
      \node[fill=white, text=umkoPrimary, inner sep=2pt, anchor=south]
        at (chapnode.north) {\footnotesize\bfseries فصل};
      \fill[umkoAccent] (-14.2, 0) circle (3pt);
    \end{tikzpicture}"""
        part_fmt = r"""\titleformat{\part}[display]
  {\centering\normalfont\Huge\bfseries\color{umkoPrimary}}
  {{\large\color{umkoAccent}\bfseries بخش~\thepart}}
  {14pt}
  {\fontsize{28}{36}\selectfont\color{umkoPrimary}}
  [{\vspace{10pt}\textcolor{umkoAccent}{\rule{7cm}{2pt}}}]"""

    color_and_boxes = _build_color_and_box_defs(lang)

    return rf"""\documentclass[11pt,a4paper,oneside]{{book}}
\tracinglostchars=0
\usepackage{{amsmath, amssymb, amsthm, amscd}}
\allowdisplaybreaks
\usepackage{{graphicx}}
\usepackage[svgnames,table]{{xcolor}}
\usepackage{{geometry}}
\geometry{{top=24mm, bottom=24mm, left=21mm, right=21mm, headheight=24pt, footskip=12mm}}
\usepackage{{calc}}
\usepackage{{etoolbox}}
\usepackage{{booktabs, array, longtable, multirow}}
\setlength{{\extrarowheight}}{{2pt}}
\setlength{{\LTpre}}{{6pt}}
\setlength{{\LTpost}}{{8pt}}
\newlength{{\umkotblw}}
\usepackage{{needspace}}
\usepackage{{adjustbox}}
\usepackage{{tikz}}
\usetikzlibrary{{calc, positioning, shapes.geometric}}
\usepackage{{qrcode}}
\usepackage{{titlesec}}
\usepackage{{fancyhdr}}
\usepackage{{fancyvrb}}
\usepackage{{enumitem}}
\setlist{{itemsep=0.22em, topsep=0.35em}}
\newcounter{{none}}
\def\LTcaptype{{table}}
\renewcommand{{\arraystretch}}{{1.3}}
\providecommand{{\tightlist}}{{\setlength{{\itemsep}}{{0pt}}\setlength{{\parskip}}{{0pt}}}}
\providecommand{{\pandocbounded}}[1]{{#1}}
\usepackage[most]{{tcolorbox}}
\usepackage[
  hidelinks,
  unicode=true,
  bookmarks=true,
  bookmarksopen=true,
  bookmarksopenlevel=1,
  bookmarksnumbered=true,
  pdfauthor={{{_escape_tex(author)}}},
  pdftitle={{{_escape_tex(title)}}}
]{{hyperref}}
{color_and_boxes}
{lang_and_font_block}

\setlength{{\parindent}}{{0pt}}
\setlength{{\parskip}}{{0.55em}}
\emergencystretch=3em
\clubpenalty=10000
\widowpenalty=10000
\displaywidowpenalty=10000
\setcounter{{secnumdepth}}{{1}}
\setcounter{{tocdepth}}{{1}}
{toc_section_fmt}

% Running headers & footers
\pagestyle{{fancy}}
\fancyhf{{}}
\fancyhead[L]{{{hdr_l}}}
\fancyhead[R]{{{hdr_r}}}
\renewcommand{{\headrulewidth}}{{0.5pt}}
\renewcommand{{\chaptermark}}[1]{{\markboth{{\thechapter.\ #1}}{{}}}}
\fancypagestyle{{plain}}{{\fancyhf{{}}\fancyfoot[C]{{\small\color{{umkoSlate}}\thepage}}\renewcommand{{\headrulewidth}}{{0pt}}}}

% Clean chapter, part & section headings
{part_fmt}

\titleformat{{\chapter}}[display]
  {{\normalfont\huge\bfseries}}
  {{{ch_tikz}}}
  {{12pt}}
  {{{ch_align}\fontsize{{24}}{{32}}\selectfont\bfseries\color{{umkoPrimary}}}}
  [\vspace{{6pt}}]
\titleformat{{name=\chapter,numberless}}[display]
  {{\normalfont\huge\bfseries}}
  {{\textcolor{{umkoAccent}}{{\rule{{5cm}}{{2pt}}}}}}
  {{8pt}}
  {{{ch_align}\fontsize{{24}}{{32}}\selectfont\bfseries\color{{umkoPrimary}}}}
  [\vspace{{6pt}}]
\titlespacing*{{\chapter}}{{0pt}}{{10pt}}{{22pt}}

\titleformat{{\section}}
  {{{sec_align}\Large\bfseries\color{{umkoPrimary}}}}
  {{{sec_label_fmt}}}
  {{0.7em}}
  {{}}
\titlespacing*{{\section}}{{0pt}}{{18pt plus 4pt minus 2pt}}{{8pt}}

\titleformat{{\subsection}}
  {{{sec_align}\large\bfseries\color{{umkoTeal}}}}
  {{}}
  {{0pt}}
  {{}}
\titlespacing*{{\subsection}}{{0pt}}{{13pt plus 3pt minus 2pt}}{{5pt}}
\pretocmd{{\subsection}}{{\ifnum\umkoboxdepth=0\Needspace{{6\baselineskip}}\fi}}{{}}{{}}

\titleformat{{\subsubsection}}
  {{{sec_align}\normalsize\bfseries\color{{umkoSlate}}}}
  {{}}
  {{0pt}}
  {{}}
\titlespacing*{{\subsubsection}}{{0pt}}{{9pt plus 2pt minus 1pt}}{{3pt}}

\title{{\textbf{{\Huge {_escape_tex(title)}}}}}
\author{{\Large {_escape_tex(author)}}}
\date{{\today}}
"""


def export_vault_to_tex(
    vault_dir: Path,
    output_dir: Path,
    *,
    title: str | None = None,
    author: str | None = None,
    mode: str = "full",
    compile_pdf: bool = False,
    font_dir: Path | None = None,
    lang: str | None = None,
    book: str | None = None,
    site_url: str = "https://atomathix.ir",
    font: str = "vazirmatn",
) -> ExportTexResult:
    """Export an UMKO vault to clean bilingual XeLaTeX/XePersian `.tex` (and optional PDF)."""
    if not shutil.which("pandoc"):
        raise RuntimeError("pandoc binary is required for garden export-tex")

    root = vault_dir.resolve()
    out_dir = output_dir.resolve()
    sections_dir = out_dir / "sections"
    sections_dir.mkdir(parents=True, exist_ok=True)

    resolved_lang = _detect_vault_lang(root, lang)
    parts, meta_doc = _discover_book_parts(root, lang=resolved_lang, book_filter=book)
    if not parts:
        raise ValueError(f"No publishable Markdown notes found in {root}")

    resolved_author = author or (
        "Atomathix Math Digital Garden"
        if resolved_lang == "en"
        else "پایگاه دانش ریاضیات Atomathix"
    )

    # Build slug lookup table & localized display title map
    lookup: dict[str, str] = {}
    slug_to_title: dict[str, str] = {}
    note_slugs: dict[Path, str] = {}
    for part in parts:
        for _, notes, _ in part.chapters:
            for idx, np in enumerate(notes):
                fm = _read_frontmatter(np)
                slug = str(fm.get("slug") or f"note-{idx}")
                safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", slug).strip("-") or f"note-{idx}"
                note_slugs[np] = safe_slug
                lookup[np.stem.lower()] = safe_slug
                lookup[safe_slug.lower()] = safe_slug
                if fm.get("title_fa"):
                    lookup[str(fm["title_fa"]).strip().lower()] = safe_slug
                if fm.get("title_en"):
                    lookup[str(fm["title_en"]).strip().lower()] = safe_slug
                display_t = (
                    str(fm.get("title_en") or fm.get("title_fa") or safe_slug).strip()
                    if resolved_lang == "en"
                    else str(fm.get("title_fa") or fm.get("title_en") or safe_slug).strip()
                )
                slug_to_title[safe_slug] = _normalize_title_math(display_t, resolved_lang)

    book_title = title
    if not book_title:
        if len(parts) > 1:
            book_title = (
                "From Foundations to Real Analysis (Rudin)"
                if resolved_lang == "en"
                else "از مبانی منطق و مجموعه‌ها تا آنالیز ریاضی (رودین)"
            )
        elif book and len(parts) == 1:
            book_title = parts[0].title
        elif resolved_lang == "en":
            book_title = str(meta_doc.get("title_en") or meta_doc.get("title") or root.name)
        else:
            book_title = str(meta_doc.get("title_fa") or meta_doc.get("title") or root.name)
    if mode == "cheatsheet":
        suffix = (
            " — Exam Cheatsheet"
            if resolved_lang == "en"
            else " — کتابچه مرور شب امتحان"
        )
        book_title = f"{book_title}{suffix}"

    book_subtitle = (
        parts[0].subtitle
        if len(parts) == 1 and parts[0].subtitle
        else (
            "From Logic & Proofs to Real Numbers & Metric Topology"
            if resolved_lang == "en"
            else "از منطق و استراتژی‌های برهان تا اعداد حقیقی و توپولوژی متری"
        )
    )

    section_tex_files: list[str] = []
    part_entries: list[tuple[str, list[tuple[str, list[str], bool]]]] = []

    for part in parts:
        ch_entries: list[tuple[str, list[str], bool]] = []
        for ch_title, notes, is_numbered in part.chapters:
            ch_rel_inputs: list[str] = []
            for np in notes:
                slug = note_slugs[np]
                raw = np.read_text(encoding="utf-8")
                _, preprocessed = _preprocess_umko_markdown_for_latex(
                    raw,
                    slug,
                    lookup,
                    slug_to_title,
                    mode=mode,
                    lang=resolved_lang,
                    site_url=site_url,
                )
                if not preprocessed.strip():
                    continue

                sec_path = sections_dir / f"{slug}.tex"
                with tempfile.NamedTemporaryFile(
                    "w", encoding="utf-8", suffix=".md", delete=False
                ) as tf:
                    tf.write(preprocessed)
                    tmp_md = Path(tf.name)
                try:
                    cmd = [
                        "pandoc",
                        str(tmp_md),
                        "-f",
                        "markdown-yaml_metadata_block+tex_math_dollars+lists_without_preceding_blankline",
                        "-t",
                        "latex",
                        "--no-highlight",
                        "-M",
                        f"lang={resolved_lang}",
                        "-M",
                        f"site_url={site_url.rstrip('/')}",
                        f"--lua-filter={UMKO_EXPORT_LUA}",
                        "--top-level-division=section",
                        "-o",
                        str(sec_path),
                    ]
                    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
                    if proc.returncode != 0:
                        raise RuntimeError(f"Pandoc export failed on {np}:\n{proc.stderr}")
                finally:
                    tmp_md.unlink(missing_ok=True)

                tex_body = sec_path.read_text(encoding="utf-8")
                sec_path.write_text(
                    f"\\phantomsection\\label{{umko-{slug}}}\n{tex_body}", encoding="utf-8"
                )
                rel_input = f"sections/{slug}.tex"
                ch_rel_inputs.append(rel_input)
                section_tex_files.append(str(sec_path))

            if ch_rel_inputs:
                ch_entries.append((ch_title, ch_rel_inputs, is_numbered))
        if ch_entries:
            part_entries.append((part.title, ch_entries))

    has_local_fonts, has_local_mono, resolved_family = _prepare_local_fonts(
        out_dir, font_dir, lang=resolved_lang, font_family=font
    )
    preamble = _build_umko_preamble(
        book_title,
        resolved_author,
        has_local_fonts,
        has_local_mono,
        lang=resolved_lang,
        font_family=resolved_family,
    )

    master_lines = [
        preamble,
        r"\begin{document}",
        _build_cover_page(
            book_title,
            book_subtitle,
            resolved_author,
            site_url,
            resolved_lang,
            mode,
        ),
        r"\frontmatter",
    ]
    if mode == "full":
        master_lines.append(_build_guide_page(site_url, resolved_lang))
    master_lines.extend(
        [
            r"\tableofcontents",
            r"\mainmatter",
            "",
        ]
    )

    multi_part = len(part_entries) > 1
    for p_idx, (part_title, ch_entries) in enumerate(part_entries):
        if multi_part:
            master_lines.append(f"\\part{{{_escape_tex(part_title)}}}")
            if p_idx > 0:
                master_lines.append(r"\setcounter{chapter}{0}")
            master_lines.append("")
        for ch_title, rel_inputs, is_numbered in ch_entries:
            escaped_ch = _escape_tex(ch_title)
            if is_numbered:
                master_lines.append(r"\setcounter{secnumdepth}{1}")
                master_lines.append(f"\\chapter{{{escaped_ch}}}")
                for ri in rel_inputs:
                    master_lines.append(f"\\input{{{ri}}}")
            else:
                master_lines.append(r"\setcounter{secnumdepth}{0}")
                master_lines.append(f"\\phantomsection\\chapter*{{{escaped_ch}}}")
                master_lines.append(f"\\addcontentsline{{toc}}{{chapter}}{{{escaped_ch}}}")
                master_lines.append(f"\\markboth{{{escaped_ch}}}{{}}")
                for ri in rel_inputs:
                    master_lines.append(f"\\input{{{ri}}}")
                master_lines.append(r"\setcounter{secnumdepth}{1}")
            master_lines.append("")
    master_lines.append(r"\end{document}")

    master_tex = out_dir / "book.tex"
    master_tex.write_text("\n".join(master_lines) + "\n", encoding="utf-8")

    pdf_path: str | None = None
    if compile_pdf:
        if not shutil.which("xelatex"):
            raise RuntimeError("xelatex binary not found in PATH")
        for pass_idx in range(1, 4):
            p = subprocess.run(
                ["xelatex", "-no-shell-escape", "-interaction=nonstopmode", "book.tex"],
                cwd=out_dir,
                env={**os.environ, "openin_any": "p", "openout_any": "p"},
                capture_output=True,
                text=True,
                timeout=180,
                check=False,
            )
            if p.returncode != 0:
                log_path = out_dir / "book.log"
                excerpt = ""
                if log_path.is_file():
                    log_lines = log_path.read_text(encoding="utf-8", errors="ignore").splitlines()
                    err_hits = [ln for ln in log_lines if ln.startswith("!")]
                    excerpt = "\n".join(err_hits[:10] or log_lines[-30:])
                raise RuntimeError(f"XeLaTeX pass {pass_idx}/3 failed:\n{excerpt}")
            # Run a 3rd pass only if LaTeX still requests a rerun after pass 2
            if pass_idx >= 2:
                log_path = out_dir / "book.log"
                log_txt = (
                    log_path.read_text(encoding="utf-8", errors="ignore")
                    if log_path.is_file()
                    else ""
                )
                if "Rerun to get" not in log_txt and "Column widths have changed" not in log_txt:
                    break
        pdf_file = out_dir / "book.pdf"
        if pdf_file.is_file():
            pdf_path = str(pdf_file)

    return ExportTexResult(
        master_tex_path=str(master_tex),
        section_tex_files=section_tex_files,
        pdf_path=pdf_path,
        notes_exported=len(section_tex_files),
        mode=mode,
    )
