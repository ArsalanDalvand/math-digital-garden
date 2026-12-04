"""Zero-token LaTeX/XePersian Ingestion Pipeline (`garden ingest-tex`, Report #1 Channel 1)."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DOC_LINTER_MJS = Path(__file__).resolve().parent / "doc_linter.mjs"
MATH_KB_LUA = Path(__file__).resolve().parent / "filters" / "math_kb.lua"

# Pandoc XePersian shim so Pandoc does not choke on XePersian layout/BiDi commands
XEPERSIAN_SHIM_TEX = r"""
\providecommand{\lr}[1]{#1}
\providecommand{\rl}[1]{#1}
\providecommand{\latinfont}{}
\providecommand{\persianfont}{}
\providecommand{\settextfont}[2][]{}
\providecommand{\setlatintextfont}[2][]{}
\providecommand{\setdigitfont}[2][]{}
\providecommand{\DefaultMathsDigits}{}
\providecommand{\PersianMathsDigits}{}
"""

_DECLARE_MATH_OP_RE = re.compile(
    r"\\DeclareMathOperator\*?\s*\{\s*(\\[a-zA-Z]+)\s*\}\s*\{([^}]*)\}"
)
_LET_RELAX_RE = re.compile(r"\\let\s*(\\[a-zA-Z]+)\s*\\relax\s*")
_NEW_DOC_CMD_SIMPLE_RE = re.compile(
    r"\\NewDocumentCommand\s*\{\s*(\\[a-zA-Z]+)\s*\}\s*\{\s*(m*)\s*\}\s*\{([^}]*)\}"
)
_TIKZ_ENV_RE = re.compile(
    r"\\begin\{(tikzpicture|tikzcd)\}([\s\S]*?)\\end\{\1\}",
    re.MULTILINE,
)
_MATH_BLOCK_SPLIT_RE = re.compile(r"(```[\s\S]*?```|\$\$[\s\S]*?\$\$|(?<!\\)\$[^\n$]+?(?<!\\)\$)")
_PERSIAN_DIGIT_TRANS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
_ARABIC_PRES_RE = re.compile(r"[\uFB50-\uFDFF\uFE70-\uFEFF]+")


@dataclass
class IngestTexResult:
    output_markdown: str
    dependency_graph_path: str
    svg_assets: list[str]
    chunks_count: int
    katex_checked: int
    katex_failures: list[dict[str, Any]]


def normalize_latex_source(tex: str) -> str:
    """
    Pre-normalize LaTeX/XePersian source before Pandoc (Report #1):
      - Rewrite \\DeclareMathOperator{\\Op}{Op} -> \\newcommand{\\Op}{\\operatorname{Op}}
      - Remove \\let\\Re\\relax (Pandoc bug #4846) and convert simple xparse \\NewDocumentCommand
      - Strip destructive layout macros and inject xepersian_shim.tex right before \\begin{document}
    """
    out = tex
    # 1. Rewrite \DeclareMathOperator -> \newcommand{\Op}{\operatorname{...}}
    out = _DECLARE_MATH_OP_RE.sub(
        lambda m: rf"\newcommand{{{m.group(1)}}}{{\operatorname{{{m.group(2)}}}}}",
        out,
    )
    # 2. Strip \let\Cmd\relax (Pandoc #4846)
    out = _LET_RELAX_RE.sub("", out)

    # 3. Convert simple \NewDocumentCommand{\foo}{mm}{...} -> \newcommand{\foo}[2]{...}
    def _xparse_repl(m: re.Match[str]) -> str:
        cmd, args_spec, body = m.group(1), m.group(2), m.group(3)
        n = len(args_spec)
        if n == 0:
            return rf"\newcommand{{{cmd}}}{{{body}}}"
        return rf"\newcommand{{{cmd}}}[{n}]{{{body}}}"

    out = _NEW_DOC_CMD_SIMPLE_RE.sub(_xparse_repl, out)

    # 4. Comment out xepersian/fontspec package loads for Pandoc macro expansion
    out = re.sub(r"\\usepackage(?:\[[^\]]*\])?\{(?:xepersian|fontspec|polyglossia)\}", "", out)

    # 5. Inject xepersian shim before \begin{document}
    if r"\begin{document}" in out:
        out = out.replace(r"\begin{document}", XEPERSIAN_SHIM_TEX + "\n\\begin{document}", 1)
    else:
        out = XEPERSIAN_SHIM_TEX + "\n" + out

    return out


def normalize_markdown_math_safe(md: str) -> str:
    """
    Math-boundary-safe Persian/Unicode normalizer (Report #1):
      - NEVER runs global NFKC (preserves ℝ, ², etc.)
      - Outside math/code: targeted NFKC on Arabic Presentation Forms, ISIRI 6219 ك/ي,
        strip U+200B/U+200D, preserve U+200C
      - Inside math: convert leaked Persian/Arabic digits back to ASCII 0-9
    """
    parts = _MATH_BLOCK_SPLIT_RE.split(md)
    out: list[str] = []
    for idx, part in enumerate(parts):
        if not part:
            continue
        if idx % 2 == 1:
            # Protected math or fenced code
            if part.startswith("$"):
                part = part.translate(_PERSIAN_DIGIT_TRANS)
                part = part.replace("\u200b", "").replace("\u200d", "")
            out.append(part)
        else:
            s = _ARABIC_PRES_RE.sub(lambda m: unicodedata.normalize("NFKC", m.group(0)), part)
            s = (
                s.replace("\u0643", "\u06a9")
                .replace("\u064a", "\u06cc")
                .replace("\u0649", "\u06cc")
                .replace("\u06c0", "\u0647\u0654")
                .replace("\u0640", "")
                .replace("\u200b", "")
                .replace("\u200d", "")
                .replace("\x00", "")
                .replace("\ufffd", "")
            )
            out.append(s)
    return "".join(out)


def _extract_and_compile_tikz(
    tex: str,
    svg_out_dir: Path,
    *,
    compile_svg: bool = True,
) -> tuple[str, list[str], dict[str, str]]:
    """Extract tikzpicture/tikzcd and compile via xelatex -no-pdf + dvisvgm --currentcolor.

    Returns `(tex_with_sentinels, generated_svg_paths, sentinel_to_markdown)` so Pandoc does
    not backslash-escape `![[...]]` or `[FIGURE: ...]` embeds.
    """
    generated: list[str] = []
    sentinels: dict[str, str] = {}
    counter = 0

    def repl(m: re.Match[str]) -> str:
        nonlocal counter
        counter += 1
        env_name = m.group(1)
        full_block = m.group(0)
        digest = hashlib.sha256(full_block.encode("utf-8")).hexdigest()[:10]
        svg_name = f"tex-fig-{counter:02d}-{digest}.svg"
        svg_path = svg_out_dir / svg_name
        token = f"GARDENFIGSENTINEL{counter:03d}TOKEN"

        if compile_svg and shutil.which("xelatex") and shutil.which("dvisvgm"):
            svg_out_dir.mkdir(parents=True, exist_ok=True)
            standalone_tex = (
                "\\documentclass[border=2pt]{standalone}\n"
                "\\usepackage{amsmath,amssymb,tikz}\n"
                + ("\\usepackage{tikz-cd}\n" if env_name == "tikzcd" else "")
                + "\\begin{document}\n"
                + full_block
                + "\n\\end{document}\n"
            )
            with tempfile.TemporaryDirectory(prefix="garden_tikz_") as td:
                td_path = Path(td)
                tex_file = td_path / "fig.tex"
                tex_file.write_text(standalone_tex, encoding="utf-8")
                p1 = subprocess.run(
                    [
                        "xelatex",
                        "-no-pdf",
                        "-no-shell-escape",
                        "-interaction=nonstopmode",
                        "fig.tex",
                    ],
                    cwd=td_path,
                    capture_output=True,
                    text=True,
                    timeout=30,
                    check=False,
                )
                xdv_file = td_path / "fig.xdv"
                if p1.returncode == 0 and xdv_file.is_file():
                    p2 = subprocess.run(
                        [
                            "dvisvgm",
                            "--no-fonts",
                            "--exact-bbox",
                            "--bbox=min",
                            "--currentcolor",
                            str(xdv_file),
                            "-o",
                            str(svg_path),
                        ],
                        cwd=td_path,
                        capture_output=True,
                        text=True,
                        timeout=30,
                        check=False,
                    )
                    if p2.returncode == 0 and svg_path.is_file():
                        generated.append(str(svg_path))
                        sentinels[token] = f"![[{svg_name}]]"
                        return f"\n\n{token}\n\n"

        sentinels[token] = f"[FIGURE: {env_name} #{counter} ({svg_name})]"
        return f"\n\n{token}\n\n"

    updated = _TIKZ_ENV_RE.sub(repl, tex)
    return updated, generated, sentinels


def chunk_markdown_blocks(md: str, chapter_num: int = 1) -> tuple[str, int]:
    """Tag logical blocks/sections with traceable `[Txx-By]` chunk identifiers."""
    sections = re.split(r"(?m)(?=^#{1,3}\s+)", md.strip())
    tagged: list[str] = []
    block_idx = 0
    for sec in sections:
        sec_clean = sec.strip()
        if not sec_clean:
            continue
        block_idx += 1
        tag = f"[T{chapter_num:02d}-B{block_idx}]"
        tagged.append(f"{tag}\n\n{sec_clean}")
    return "\n\n---\n\n".join(tagged) + "\n", block_idx


def verify_katex_hard_gate(md: str) -> tuple[int, list[dict[str, Any]]]:
    """Run KaTeX hard gate (`macros: {}`, `throwOnError: true`) via doc_linter.mjs."""
    no_code = re.sub(r"```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`", "", md)
    exprs: list[dict[str, Any]] = []
    # Display math $$...$$
    for m in re.finditer(r"\$\$([\s\S]*?)\$\$", no_code):
        body = m.group(1).strip()
        if body:
            exprs.append({"expr": body, "displayMode": True})
    # Inline math $...$ (strip display math first)
    without_display = re.sub(r"\$\$[\s\S]*?\$\$", "", no_code)
    for m in re.finditer(r"(?<!\\)\$([^\n$]+?)(?<!\\)\$", without_display):
        body = m.group(1).strip()
        if body:
            exprs.append({"expr": body, "displayMode": False})

    if not exprs:
        return 0, []

    proc = subprocess.run(
        ["node", str(DOC_LINTER_MJS), "--check-katex", "-"],
        input=json.dumps(exprs),
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"KaTeX check runner failed: {proc.stderr}")
    results = json.loads(proc.stdout)
    failures = [r for r in results if not r.get("ok")]
    return len(results), failures


def ingest_tex_project(
    input_tex: Path,
    output_dir: Path,
    *,
    chapter_num: int = 1,
    compile_tikz: bool = True,
) -> IngestTexResult:
    """Execute the full Channel 1 zero-token `.tex` ingestion pipeline."""
    src = input_tex.resolve()
    if not src.is_file():
        raise FileNotFoundError(f"Input .tex file not found: {src}")
    if not shutil.which("pandoc"):
        raise RuntimeError("pandoc binary is required for garden ingest-tex")

    out_dir = output_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    svg_dir = out_dir / "svg"

    # Step 1: Flatten `\input`/`\include` with `latexpand` if available
    if shutil.which("latexpand"):
        p_exp = subprocess.run(
            ["latexpand", str(src.name)],
            cwd=src.parent,
            capture_output=True,
            text=True,
            check=False,
        )
        raw_tex = (
            p_exp.stdout
            if p_exp.returncode == 0 and p_exp.stdout.strip()
            else src.read_text(encoding="utf-8")
        )
    else:
        raw_tex = src.read_text(encoding="utf-8")

    # Step 2: Normalize macros / XePersian shims
    norm_tex = normalize_latex_source(raw_tex)

    # Step 3: Extract & optionally compile tikz/tikzcd -> SVG (`currentColor`)
    tex_no_tikz, svg_assets, fig_sentinels = _extract_and_compile_tikz(
        norm_tex, svg_dir, compile_svg=compile_tikz
    )

    # Step 4: Pandoc with `latex+latex_macros` -> `markdown-raw_tex` + `math_kb.lua`
    dep_graph_path = out_dir / "dependency_graph.json"
    env = dict(os.environ)
    env["GARDEN_DEP_GRAPH_OUT"] = str(dep_graph_path)

    with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".tex", delete=False) as tf:
        tf.write(tex_no_tikz)
        tmp_tex = Path(tf.name)

    try:
        cmd = [
            "pandoc",
            str(tmp_tex),
            "-f",
            "latex+latex_macros",
            "-t",
            "markdown-raw_tex",
            "--wrap=none",
            f"--lua-filter={MATH_KB_LUA}",
        ]
        p_pan = subprocess.run(cmd, env=env, capture_output=True, text=True, check=False)
        if p_pan.returncode != 0:
            raise RuntimeError(f"Pandoc ingest failed:\n{p_pan.stderr}")
        md_raw = p_pan.stdout
    finally:
        tmp_tex.unlink(missing_ok=True)

    # Restore exact unescaped `![[...svg]]` or `[FIGURE: ...]` embeds
    for token, replacement in fig_sentinels.items():
        md_raw = md_raw.replace(token, replacement)

    # Ensure dependency_graph.json exists even if no labels/refs found
    if not dep_graph_path.is_file():
        dep_graph_path.write_text(
            json.dumps(
                {"provenance": "deterministic_ref", "labels": [], "references": []}, indent=2
            ),
            encoding="utf-8",
        )

    # Step 5: Math-boundary-safe Persian normalization + `[Txx-By]` chunking
    md_clean = normalize_markdown_math_safe(md_raw)
    md_chunked, chunks_count = chunk_markdown_blocks(md_clean, chapter_num=chapter_num)

    out_md = out_dir / "متن-پاکسازی-شده.md"
    out_md.write_text(md_chunked, encoding="utf-8")

    # Step 6: KaTeX Hard Gate (`macros: {}`, `throwOnError: true`)
    katex_checked, katex_failures = verify_katex_hard_gate(md_chunked)

    return IngestTexResult(
        output_markdown=str(out_md),
        dependency_graph_path=str(dep_graph_path),
        svg_assets=svg_assets,
        chunks_count=chunks_count,
        katex_checked=katex_checked,
        katex_failures=katex_failures,
    )
