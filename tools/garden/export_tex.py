"""UMKO-Native XePersian LaTeX & Sandboxed PDF Exporter (`garden export-tex`).

Integrates the battle-tested XePersian + tcolorbox architecture of `md-latex` directly with
UMKO v1.1/v1.2 vaults:
  - Respects `_order.yaml` ordering & excludes `_raw/`, `_pipeline/`, `_drafts/`, `_templates/`
  - Supports `--mode full` (complete handout/book) and `--mode cheatsheet` (auto-extracts
    `^definition`, `^property`, `^statement`, `^axiom`, `^pitfall` blocks)
  - Transforms `::::tabs`, `quiz` YAML blocks, `^block-id` anchors, typed wikilinks
    (`[[target|alias]]{rel=...}` strictly outside math/code!), and interactive lab blocks
    (`geogebra`/`mafs`/`jsxgraph`/`fletcher`/`mermaid`/`python runnable`) cleanly
  - Optional `--compile` runs 2 passes of `xelatex -no-shell-escape -interaction=nonstopmode`
    with auto-detected Vazirmatn static TTF fonts!
"""

from __future__ import annotations

import json
import os
import re
import shutil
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


@dataclass
class ExportTexResult:
    master_tex_path: str
    section_tex_files: list[str]
    pdf_path: str | None
    notes_exported: int
    mode: str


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


def _detect_vazirmatn_dir(explicit_font_dir: Path | None = None) -> Path | None:
    candidates = [
        explicit_font_dir,
        Path.home() / ".local" / "share" / "fonts" / "Vazirmatn" / "static",
        Path.home() / ".local" / "share" / "fonts" / "static",
        Path("/usr/share/fonts/vazirmatn"),
        Path("/usr/share/fonts/truetype/vazirmatn"),
    ]
    for cand in candidates:
        if cand and cand.is_dir() and (cand / "Vazirmatn-Regular.ttf").is_file():
            return cand
    return None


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

_DIR_OPEN_RE = re.compile(
    r"^[ \t]*(:{3,})([a-zA-Z][a-zA-Z0-9_-]*)(?:\[(.*)\])?(?:\{([^}]*)\})?[ \t]*$"
)
_DIR_CLOSE_RE = re.compile(r"^[ \t]*(:{3,})[ \t]*$")


def _discover_ordered_notes(vault_dir: Path) -> list[tuple[str, list[Path]]]:
    """Discover ordered `.md` notes honoring `course.yaml` (v2.0) or legacy `_order.yaml`."""
    root = vault_dir.resolve()
    course_file = root / "course.yaml"

    if course_file.is_file():
        cdoc = yaml.safe_load(course_file.read_text(encoding="utf-8")) or {}
        # Index every publishable `.md` file by frontmatter slug & filename stem
        slug_to_path: dict[str, Path] = {}
        for md_path in sorted(root.rglob("*.md")):
            rel = md_path.relative_to(root)
            if is_excluded_path(rel) or rel.parts[0] in ("assets", "Templates", "Workflows"):
                continue
            raw = md_path.read_text(encoding="utf-8")
            m = _FRONTMATTER_RE.match(raw)
            fm: dict[str, Any] = {}
            if m:
                try:
                    fm = yaml.safe_load(m.group(1)) or {}
                except yaml.YAMLError:
                    fm = {}
            slug = str(fm.get("slug") or md_path.stem)
            slug_to_path[slug] = md_path
            slug_to_path[md_path.stem] = md_path

        chapters: list[tuple[str, list[Path]]] = []
        used: set[Path] = set()
        overview_slug = str(cdoc.get("overview") or "").strip()
        if overview_slug and overview_slug in slug_to_path:
            ov = slug_to_path[overview_slug]
            chapters.append(("معرفی و نقشه راه دوره", [ov]))
            used.add(ov)

        for ch in cdoc.get("chapters") or []:
            if not isinstance(ch, dict):
                continue
            ch_title = str(ch.get("title_fa") or ch.get("id") or "فصل")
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
                chapters.append((ch_title, ch_paths))

        if chapters:
            return chapters

    root_order_file = root / "_order.yaml"
    exclude_names: set[str] = {"README.md", "LICENSE"}
    root_order: list[str] = []

    if root_order_file.is_file():
        doc = yaml.safe_load(root_order_file.read_text(encoding="utf-8")) or {}
        root_order = [str(x) for x in doc.get("order") or []]
        exclude_names.update(str(x) for x in doc.get("exclude") or [])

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
    chapters_legacy: list[tuple[str, list[Path]]] = []
    root_notes: list[Path] = []

    for child in top_children:
        if child.is_file() and child.suffix == ".md":
            root_notes.append(child)
        elif child.is_dir() and child.name not in ("assets", "Templates", "Workflows"):
            ch_notes = collect_md_recursive(child)
            if ch_notes:
                ch_title = re.sub(r"^\d+-", "", child.name).strip()
                chapters_legacy.append((ch_title, ch_notes))

    if root_notes:
        chapters_legacy.insert(0, ("مقدمه و مبانی", root_notes))
    return chapters_legacy


def _parse_dir_attrs(attr_str: str) -> tuple[str, dict[str, str], set[str]]:
    anchor_id = ""
    kv: dict[str, str] = {}
    flags: set[str] = set()
    if not attr_str:
        return anchor_id, kv, flags
    id_m = re.search(r"#([a-zA-Z0-9_-]+)", attr_str)
    if id_m:
        anchor_id = id_m.group(1)
    for m in re.finditer(r'([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s}]+))', attr_str):
        kv[m.group(1)] = m.group(2) or m.group(3) or m.group(4) or ""
    cleaned = re.sub(r"#[a-zA-Z0-9_-]+", "", attr_str)
    cleaned = re.sub(r'[a-zA-Z0-9_-]+\s*=\s*(?:"[^"]*"|\'[^\']*\'|[^\s}]+)', "", cleaned)
    for tok in cleaned.split():
        flags.add(tok)
    return anchor_id, kv, flags


def _extract_cheatsheet_blocks(body: str) -> str:
    """Extract canonical cheatsheet blocks (v2.0 `:::` directives and legacy v1.x `^id`)."""
    blocks: list[str] = []

    # 1. UMKO v2.0 `:::type[...]{#definition|#statement|...}` blocks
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
            om = _DIR_OPEN_RE.match(ln)
            if om:
                colons = len(om.group(1))
                anchor_id, _, _ = _parse_dir_attrs(om.group(4) or "")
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

    # 2. Legacy v1.x blockquote callout followed by blank line and `^anchor`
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


def _rewrite_v2_container_directives(body: str, note_slug: str) -> str:
    """Rewrite UMKO v2.0 `:::type[title]{#id ...}` into Pandoc Fenced Divs for `umko_export.lua`."""
    lines = body.splitlines()
    out: list[str] = []
    in_fence = False
    fence_char = ""
    fence_len = 0
    stack: list[tuple[int, bool]] = []  # (colons, emitted_div)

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
            out.append(ln)
            continue
        if in_fence:
            out.append(ln)
            continue

        om = _DIR_OPEN_RE.match(ln)
        if om:
            colons = len(om.group(1))
            dtype = om.group(2).lower()
            title = (om.group(3) or "").strip()
            anchor_id, kv, flags = _parse_dir_attrs(om.group(4) or "")
            fence = ":" * colons

            if dtype in ("step", "fade-step"):
                is_dist = "distractor" in flags or kv.get("distractor") == "true"
                attrs = f'.umko-step title="{_escape_pandoc_attr(title)}"'
                if is_dist:
                    attrs += ' distractor="true"'
                out.append(f"\n{fence} {{{attrs}}}\n")
                stack.append((colons, True))
                continue

            if dtype in _V2_BOX_DIRECTIVES:
                mapped_type = (
                    "hint"
                    if dtype == "warrant"
                    else ("question" if dtype == "quick-check" else dtype)
                )
                default_title = (
                    "توجیه گام"
                    if dtype == "warrant"
                    else ("پرسش سریع" if dtype == "quick-check" else "")
                )
                use_title = title or default_title
                attrs = f'.umko-box type="{mapped_type}" title="{_escape_pandoc_attr(use_title)}"'
                if anchor_id:
                    attrs += f' label="umko-{note_slug}:{anchor_id}"'
                out.append(f"\n{fence} {{{attrs}}}\n")
                stack.append((colons, True))
                continue

            if dtype == "tab":
                out.append(f"\n**{title}:**\n" if title else "")
                stack.append((colons, False))
                continue

            # Transparent layout wrappers (`tabs`, `split`, `pane`, `convention-note`)
            stack.append((colons, False))
            continue

        cm = _DIR_CLOSE_RE.match(ln)
        if cm and stack:
            colons = len(cm.group(1))
            if stack[-1][0] == colons:
                _, emitted_div = stack.pop()
                if emitted_div:
                    out.append(f"\n{':' * colons}\n")
                continue

        out.append(ln)

    return "\n".join(out)


def _preprocess_umko_markdown_for_latex(
    raw: str,
    note_slug: str,
    lookup: dict[str, str],
    slug_to_title: dict[str, str] | None = None,
    *,
    mode: str = "full",
    include_solutions: bool = True,
) -> tuple[str, str]:
    """Convert UMKO v1.x/v2.0 Markdown extensions into clean Pandoc-ready Markdown for XePersian."""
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

    title_fa = str(fm.get("title_fa") or note_slug)

    if mode == "cheatsheet":
        extracted = _extract_cheatsheet_blocks(body)
        if not extracted:
            return title_fa, ""
        body = f"# {title_fa}\n\n{extracted}\n"
    elif not re.search(r"(?m)^#\s+\S", body):
        # UMKO v2.0 bodies omit duplicate `# H1`; prepend section heading for LaTeX book hierarchy
        body = f"# {title_fa}\n\n{body.lstrip()}"

    # 1. Transform fenced `quiz` blocks into clean numbered MCQ callouts
    def _quiz_repl(match: re.Match[str]) -> str:
        try:
            q = yaml.safe_load(match.group(1)) or {}
        except yaml.YAMLError:
            return "\n> [!question] خودآزمایی (خطای YAML)\n"
        prompt = q.get("prompt", "")
        opts = q.get("options") or []
        lines = ["> [!question] خودآزمایی تعاملی", f"> {prompt}", ">"]
        correct_idx = None
        correct_fb = ""
        for idx, opt in enumerate(opts, start=1):
            if not isinstance(opt, dict):
                continue
            lines.append(f"> {idx}. {opt.get('text', '')}")
            if opt.get("correct") is True:
                correct_idx = idx
                correct_fb = opt.get("feedback", "")
        if include_solutions and correct_idx is not None:
            lines.extend(["", "> [!answer] کلید خودآزمایی", f"> گزینهٔ {correct_idx}: {correct_fb}"])
        return "\n" + "\n".join(lines) + "\n"

    body = re.sub(r"```quiz\s*\n([\s\S]*?)```", _quiz_repl, body)

    # 2. Transform interactive web blocks into clean print callouts (+ optional raster poster)
    _repo_root = Path(__file__).resolve().parents[2]
    _poster_manifest_path = _repo_root / "frontend" / "src" / "data" / "geogebra-posters.json"
    _poster_manifest: dict[str, str] = {}
    if _poster_manifest_path.exists():
        try:
            _poster_manifest = json.loads(_poster_manifest_path.read_text(encoding="utf-8"))
        except Exception:
            _poster_manifest = {}

    def _visual_repl(match: re.Match[str]) -> str:
        lang = match.group(1).lower()
        content = match.group(2)
        caption = ""
        cap_m = re.search(r"caption:\s*[\"']([^\"']+)[\"']", content)
        if cap_m:
            caption = cap_m.group(1)
        id_m = re.search(r"(?:^|\n)\s*id:\s*[\"']?([a-zA-Z0-9_-]+)[\"']?", content)
        lab_id = id_m.group(1) if id_m else ""
        label_map = {
            "geogebra": "آزمایشگاه تعاملی جئوجبرا",
            "ggb": "آزمایشگاه تعاملی جئوجبرا",
            "mathplot": "نمودار تعاملی MathPlot",
            "mafs": "نمودار تعاملی Mafs",
            "jsxgraph": "نمودار هندسی JSXGraph",
            "fletcher": "دیاگرام جابجایی Fletcher",
            "mermaid": "نمودار ساختاری Mermaid",
        }
        title = label_map.get(lang, f"بلوک تعاملی {lang}")
        desc = caption or "نسخهٔ تعاملی این نمودار در صفحهٔ آنلاین پایگاه دانش قابل اجرا است."
        online_url = f"https://atomathix.ir/notes/{note_slug}" if note_slug else "https://atomathix.ir/labs"

        poster_line = ""
        rel_poster = _poster_manifest.get(f"id:{lab_id}", "") if lab_id else ""
        if rel_poster and rel_poster.lower().endswith((".png", ".jpg", ".jpeg")):
            abs_poster = _repo_root / "frontend" / "public" / rel_poster.lstrip("/")
            if abs_poster.exists():
                poster_line = f"\n> ![{desc}]({abs_poster})\n>"

        return f"\n> [!info] {title}{poster_line}\n> {desc} — نسخهٔ تعاملی: `{online_url}`\n"

    body = re.sub(
        r"```(geogebra|ggb|mathplot|mafs|jsxgraph|fletcher|mermaid)\s*\n([\s\S]*?)```",
        _visual_repl,
        body,
    )

    # 3. Normalize `python runnable` -> `python`
    body = re.sub(r"```python\s+runnable\b", "```python", body)

    # 4. Strip HTML comments before directive & inline processing
    body = re.sub(r"<!--[\s\S]*?-->", "", body)

    # 5. Rewrite UMKO v2.0 container directives (:::theorem, :::::proof, ::::step, :::warrant, ...)
    body = _rewrite_v2_container_directives(body, note_slug)

    # 5b. Process inline UMKO v2.0 directives outside code blocks (allowing $...$ inside [...])
    code_only_split = re.compile(r"(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)")

    def _inline_dir_repl(dm: re.Match[str]) -> str:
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
            return f"^[{text}]"
        return text

    code_parts = code_only_split.split(body)
    for cidx in range(0, len(code_parts), 2):
        code_parts[cidx] = re.sub(
            r":(hyp|goal|param|cloze|sidenote)\[((?:[^\[\]\n]|\[\[[^\]\n]*\]\]|\[[^\[\]\n]*\])*)\](?:\{([^}\n]*)\})?",
            _inline_dir_repl,
            code_parts[cidx],
        )
    body = "".join(code_parts)

    # 6. Process legacy block anchors & wikilinks strictly outside code/math!
    parts = _PROTECTED_SPLIT_RE.split(body)
    processed_parts: list[str] = []
    for idx, part in enumerate(parts):
        if idx % 2 == 1:
            processed_parts.append(part)
            continue
        s = part

        # Legacy standalone block anchors `^block-id` -> \phantomsection\label{umko-<slug>:<id>}
        s = re.sub(
            r"(?m)^[ \t]*\^([a-zA-Z0-9-]+)[ \t]*$",
            lambda bm: f"\\phantomsection\\label{{umko-{note_slug}:{bm.group(1)}}}",
            s,
        )

        # Convert wikilinks `[[target#anchor|alias]]{rel=...}` strictly outside math/code!
        def _wiki_repl(wm: re.Match[str]) -> str:
            is_embed = wm.group(1) == "!"
            inner = wm.group(2).strip()
            has_alias = "|" in inner
            if has_alias:
                raw_t, alias = inner.split("|", 1)
            else:
                raw_t, alias = inner, ""
            raw_t = raw_t.strip()
            alias = alias.strip()
            if "#" in raw_t:
                t_file, t_anch = raw_t.split("#", 1)
            else:
                t_file, t_anch = raw_t, ""
            t_file = t_file.strip()
            t_anch = t_anch.strip()
            target_slug = lookup.get(t_file.lower(), note_slug if not t_file else "")
            if is_embed and not target_slug:
                return f"*(رسانهٔ پیوست: {t_file})*"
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

        s = re.sub(r"(!?)\[\[([^\]\n]+)\]\](?:\{[^}\n]+\})?", _wiki_repl, s)
        processed_parts.append(s)

    return title_fa, "".join(processed_parts)


def _prepare_local_fonts(out_dir: Path, font_dir: Path | None) -> bool:
    """Copy Vazirmatn static TTFs into `<out_dir>/fonts/` for self-contained XeLaTeX builds."""
    detected = _detect_vazirmatn_dir(font_dir)
    if not detected:
        return False
    dest = out_dir / "fonts"
    dest.mkdir(parents=True, exist_ok=True)
    needed = [
        "Vazirmatn-Regular.ttf",
        "Vazirmatn-Bold.ttf",
        "Vazirmatn-Light.ttf",
        "Vazirmatn-SemiBold.ttf",
    ]
    for fname in needed:
        src = detected / fname
        if src.is_file():
            shutil.copy2(src, dest / fname)
    return (dest / "Vazirmatn-Regular.ttf").is_file()


def _build_umko_preamble(title: str, author: str, has_local_fonts: bool) -> str:
    if has_local_fonts:
        font_block = (
            "\\settextfont[Path=./fonts/, Extension=.ttf, "
            "UprightFont=Vazirmatn-Regular, BoldFont=Vazirmatn-Bold, "
            "ItalicFont=Vazirmatn-Light, BoldItalicFont=Vazirmatn-SemiBold]{Vazirmatn-Regular}\n"
            "\\setlatintextfont[Path=./fonts/, Extension=.ttf, "
            "UprightFont=Vazirmatn-Regular, BoldFont=Vazirmatn-Bold]{Vazirmatn-Regular}\n"
            "\\setdigitfont[Path=./fonts/, Extension=.ttf]{Vazirmatn-Regular}\n"
        )
    else:
        font_block = "\\settextfont{Vazirmatn}\n\\setlatintextfont{Vazirmatn}\n"

    return rf"""\documentclass[12pt,a4paper,oneside]{{book}}
\tracinglostchars=0
\usepackage{{amsmath, amssymb, amsthm, amscd}}
\usepackage{{graphicx}}
\usepackage[svgnames]{{xcolor}}
\usepackage{{geometry}}
\geometry{{top=2.2cm, bottom=2.2cm, left=1.8cm, right=1.8cm, headheight=16pt}}
\usepackage[colorlinks=true, linkcolor=NavyBlue, urlcolor=Teal, citecolor=DarkGreen]{{hyperref}}
\usepackage{{calc}}
\usepackage{{booktabs, array, longtable}}
\newcounter{{none}}
\renewcommand{{\arraystretch}}{{1.25}}
\providecommand{{\tightlist}}{{\setlength{{\itemsep}}{{0pt}}\setlength{{\parskip}}{{0pt}}}}
\providecommand{{\pandocbounded}}[1]{{#1}}
\usepackage{{fancyvrb}}
\usepackage[most]{{tcolorbox}}
\tcbset{{
  enhanced, breakable, boxrule=0.45mm, arc=2.5mm,
  left=4mm, right=4mm, top=3mm, bottom=3mm,
  fonttitle=\bfseries, before skip=4mm, after skip=4mm
}}

\newtcolorbox{{definitionbox}}[1]{{colback=Teal!5, colframe=Teal!75!black, title={{#1}}}}
\newtcolorbox{{axiombox}}[1]{{colback=Cyan!6, colframe=Cyan!70!black, title={{#1}}}}
\newtcolorbox{{propertybox}}[1]{{colback=Indigo!5, colframe=Indigo!70!black, title={{#1}}}}
\newtcolorbox{{theorembox}}[1]{{colback=Blue!5, colframe=Blue!75!black, title={{#1}}}}
\newtcolorbox{{lemmabox}}[1]{{colback=ForestGreen!5, colframe=ForestGreen!75!black, title={{#1}}}}
\newtcolorbox{{corollarybox}}[1]{{colback=Violet!5, colframe=Violet!70!black, title={{#1}}}}
\newtcolorbox{{proofbox}}[1]{{colback=Gray!5, colframe=Gray!65!black, title={{#1}}}}
\newtcolorbox{{algorithmbox}}[1]{{colback=SkyBlue!6, colframe=SkyBlue!75!black, title={{#1}}}}
\newtcolorbox{{pitfallbox}}[1]{{colback=DarkOrange!8, colframe=DarkOrange!80!black, title={{#1}}}}
\newtcolorbox{{solutionbox}}[1]{{colback=Green!5, colframe=Green!70!black, title={{#1}}}}
\newtcolorbox{{answerbox}}[1]{{colback=LimeGreen!7, colframe=ForestGreen!75!black, title={{#1}}}}
\newtcolorbox{{remarkbox}}[1]{{colback=Gray!6, colframe=Gray!60!black, title={{#1}}}}
\newtcolorbox{{tldrbox}}[1]{{colback=Purple!5, colframe=Purple!70!black, title={{#1}}}}
\newtcolorbox{{notebox}}[1]{{colback=RoyalBlue!5, colframe=RoyalBlue!75!black, title={{#1}}}}
\newtcolorbox{{infobox}}[1]{{colback=Cyan!5, colframe=Cyan!75!black, title={{#1}}}}
\newtcolorbox{{tipbox}}[1]{{colback=Orange!6, colframe=Orange!80!black, title={{#1}}}}
\newtcolorbox{{hintbox}}[1]{{colback=Gold!8, colframe=DarkGoldenrod!85!black, title={{#1}}}}
\newtcolorbox{{successbox}}[1]{{colback=Green!6, colframe=Green!75!black, title={{#1}}}}
\newtcolorbox{{questionbox}}[1]{{colback=DarkOrange!6, colframe=DarkOrange!80!black, title={{#1}}}}
\newtcolorbox{{warningbox}}[1]{{colback=Orange!8, colframe=OrangeRed!80!black, title={{#1}}}}
\newtcolorbox{{dangerbox}}[1]{{colback=Red!6, colframe=Crimson!80!black, title={{#1}}}}
\newtcolorbox{{examplebox}}[1]{{colback=MediumOrchid!6, colframe=DarkOrchid!75!black, title={{#1}}}}
\newtcolorbox{{quotebox}}[1]{{colback=Gray!4, colframe=Gray!55!black, title={{#1}}}}

\usepackage{{xepersian}}
{font_block}
\linespread{{1.35}}
\setcounter{{secnumdepth}}{{2}}
\setcounter{{tocdepth}}{{2}}
\def\chaptername{{فصل}}
\def\contentsname{{فهرست مطالب}}

\title{{\textbf{{\Huge {_escape_tex(title)}}}}}
\author{{\Large {_escape_tex(author)}}}
\date{{\today}}
"""


def export_vault_to_tex(
    vault_dir: Path,
    output_dir: Path,
    *,
    title: str | None = None,
    author: str = "پایگاه دانش ریاضیات",
    mode: str = "full",
    compile_pdf: bool = False,
    font_dir: Path | None = None,
) -> ExportTexResult:
    """Export an UMKO vault to clean XePersian `.tex` (and optional sandboxed PDF)."""
    if not shutil.which("pandoc"):
        raise RuntimeError("pandoc binary is required for garden export-tex")

    root = vault_dir.resolve()
    out_dir = output_dir.resolve()
    sections_dir = out_dir / "sections"
    sections_dir.mkdir(parents=True, exist_ok=True)

    chapters = _discover_ordered_notes(root)
    if not chapters:
        raise ValueError(f"No publishable Markdown notes found in {root}")

    # Build slug lookup table & title_fa map (for automatic [[slug]] display resolution)
    lookup: dict[str, str] = {}
    slug_to_title: dict[str, str] = {}
    note_slugs: dict[Path, str] = {}
    for _, notes in chapters:
        for idx, np in enumerate(notes):
            raw = np.read_text(encoding="utf-8")
            m = _FRONTMATTER_RE.match(raw)
            fm: dict[str, Any] = {}
            if m:
                try:
                    fm = yaml.safe_load(m.group(1)) or {}
                except yaml.YAMLError:
                    fm = {}
            slug = str(fm.get("slug") or f"note-{idx}")
            safe_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", slug).strip("-") or f"note-{idx}"
            note_slugs[np] = safe_slug
            lookup[np.stem.lower()] = safe_slug
            lookup[safe_slug.lower()] = safe_slug
            if fm.get("title_fa"):
                t_fa = str(fm["title_fa"]).strip()
                lookup[t_fa.lower()] = safe_slug
                slug_to_title[safe_slug] = t_fa

    book_title = title
    if not book_title:
        course_yaml = root / "course.yaml"
        root_order = root / "_order.yaml"
        if course_yaml.is_file():
            doc = yaml.safe_load(course_yaml.read_text(encoding="utf-8")) or {}
            book_title = doc.get("title_fa") or doc.get("title")
        elif root_order.is_file():
            doc = yaml.safe_load(root_order.read_text(encoding="utf-8")) or {}
            book_title = doc.get("title")
    book_title = book_title or root.name
    if mode == "cheatsheet":
        book_title = f"{book_title} — کتابچه مرور شب امتحان"

    section_tex_files: list[str] = []
    chapter_inputs: list[tuple[str, list[str]]] = []

    for ch_title, notes in chapters:
        ch_rel_inputs: list[str] = []
        for np in notes:
            slug = note_slugs[np]
            raw = np.read_text(encoding="utf-8")
            _, preprocessed = _preprocess_umko_markdown_for_latex(
                raw, slug, lookup, slug_to_title, mode=mode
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
                    "markdown-yaml_metadata_block+tex_math_dollars",
                    "-t",
                    "latex",
                    "--no-highlight",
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

            # Prepend canonical UMKO section label
            tex_body = sec_path.read_text(encoding="utf-8")
            sec_path.write_text(
                f"\\phantomsection\\label{{umko-{slug}}}\n{tex_body}", encoding="utf-8"
            )
            rel_input = f"sections/{slug}.tex"
            ch_rel_inputs.append(rel_input)
            section_tex_files.append(str(sec_path))

        if ch_rel_inputs:
            chapter_inputs.append((ch_title, ch_rel_inputs))

    has_local_fonts = _prepare_local_fonts(out_dir, font_dir)
    preamble = _build_umko_preamble(book_title, author, has_local_fonts)
    master_lines = [
        preamble,
        r"\begin{document}",
        r"\maketitle",
        r"\tableofcontents",
        r"\mainmatter",
        "",
    ]
    for ch_title, rel_inputs in chapter_inputs:
        master_lines.append(f"\\chapter{{{_escape_tex(ch_title)}}}")
        for ri in rel_inputs:
            master_lines.append(f"\\input{{{ri}}}")
        master_lines.append("")
    master_lines.append(r"\end{document}")

    master_tex = out_dir / "book.tex"
    master_tex.write_text("\n".join(master_lines) + "\n", encoding="utf-8")

    pdf_path: str | None = None
    if compile_pdf:
        if not shutil.which("xelatex"):
            raise RuntimeError("xelatex binary not found in PATH")
        for pass_idx in range(1, 3):
            p = subprocess.run(
                ["xelatex", "-no-shell-escape", "-interaction=nonstopmode", "book.tex"],
                cwd=out_dir,
                env={**os.environ, "openin_any": "p", "openout_any": "p"},
                capture_output=True,
                text=True,
                timeout=120,
                check=False,
            )
            if p.returncode != 0:
                log_path = out_dir / "book.log"
                excerpt = ""
                if log_path.is_file():
                    log_lines = log_path.read_text(encoding="utf-8", errors="ignore").splitlines()
                    err_hits = [ln for ln in log_lines if ln.startswith("!")]
                    excerpt = "\n".join(err_hits[:10] or log_lines[-30:])
                raise RuntimeError(f"XeLaTeX pass {pass_idx}/2 failed:\n{excerpt}")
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
