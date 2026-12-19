"""Unified CLI entrypoint for Math Digital Garden authoring & publishing tools.

Subcommands:
  - `lint`           Dual-engine AST + schema + 6-DAG linter (with lossless `--fix`)
  - `scaffold`       Gate-3 manifest validator, UID allocator & `umko.xref.json` builder
  - `context-packet` Asymmetric 3-zone 16.5K wave context packet builder (`max_hub_in_degree`)
  - `ingest-tex`     Zero-token Channel 1 LaTeX/XePersian -> KaTeX Markdown + SVG + dep graph
  - `export-tex`     UMKO vault -> clean XePersian `.tex` (+ optional sandboxed `xelatex` PDF)
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

from tools.garden import __version__
from tools.garden.export_tex import export_vault_to_tex
from tools.garden.graph_linter import lint_vault
from tools.garden.ingest_tex import ingest_tex_project
from tools.garden.scaffold import build_wave_context_packets, scaffold_from_manifest


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="garden",
        description="Math Digital Garden Dual-Engine CLI Toolchain (UMKO v1.1/v1.2)",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    # 1. garden lint
    p_lint = sub.add_parser("lint", help="Run dual-engine AST + schema + 6-DAG linter on a vault")
    p_lint.add_argument("vault", type=Path, help="Path to vault directory")
    p_lint.add_argument(
        "--fix", action="store_true", help="Apply lossless surgical UTF-16 ISIRI 6219 Persian fixes"
    )
    p_lint.add_argument(
        "--include-templates", action="store_true", help="Also scan Templates/ folder"
    )
    p_lint.add_argument(
        "--skip-style", action="store_true", help="Skip STY-001..STY-007 prose style checks"
    )
    p_lint.add_argument(
        "--no-strict-links", action="store_true", help="Do not warn on external/uncreated wikilinks"
    )
    p_lint.add_argument(
        "--no-cache", action="store_true", help="Do not write .garden-cache/ast-index.json"
    )
    p_lint.add_argument(
        "--uid-registry", type=Path, default=None, help="Optional path to uid-registry.json"
    )
    p_lint.add_argument(
        "--json", action="store_true", dest="as_json", help="Print machine-readable JSON report"
    )

    # 2. garden scaffold
    p_scaf = sub.add_parser(
        "scaffold",
        help="Validate manifest (Gate 3) and scaffold chapter files, _order.yaml & umko.xref.json",
    )
    p_scaf.add_argument("manifest", type=Path, help="Path to _pipeline/manifest.yaml")
    p_scaf.add_argument("--vault", type=Path, required=True, help="Target vault root directory")
    p_scaf.add_argument(
        "--templates-dir", type=Path, default=None, help="Optional path to Templates/ directory"
    )
    p_scaf.add_argument(
        "--overwrite", action="store_true", help="Overwrite existing scaffold files"
    )
    p_scaf.add_argument("--json", action="store_true", dest="as_json", help="Print JSON summary")

    # 3. garden context-packet
    p_pkt = sub.add_parser(
        "context-packet", help="Build 3-zone 16.5K asymmetric wave context packets for WF-03"
    )
    p_pkt.add_argument("manifest", type=Path, help="Path to _pipeline/manifest.yaml")
    p_pkt.add_argument("--vault", type=Path, required=True, help="Vault root directory")
    p_pkt.add_argument(
        "--wave", type=int, required=True, choices=range(1, 7), help="Wave number (1..6)"
    )
    p_pkt.add_argument(
        "--batch-size", type=int, default=5, help="Atoms per stateless worker batch (default: 5)"
    )
    p_pkt.add_argument(
        "--max-hub-degree", type=int, default=15, help="Hub in-degree cap (default: 15)"
    )
    p_pkt.add_argument("--out", type=Path, default=None, help="Optional JSON output path")

    # 4. garden ingest-tex
    p_ing = sub.add_parser(
        "ingest-tex",
        help="0-token Channel 1 LaTeX/XePersian -> KaTeX Markdown + SVG + dependency graph",
    )
    p_ing.add_argument("input_tex", type=Path, help="Path to main .tex file")
    p_ing.add_argument(
        "--out", type=Path, required=True, help="Output directory (e.g. _raw/chapter-01)"
    )
    p_ing.add_argument(
        "--chapter", type=int, default=1, help="Chapter number for [Txx-By] tags (default: 1)"
    )
    p_ing.add_argument(
        "--no-tikz-compile",
        action="store_true",
        help="Emit [FIGURE: ...] placeholders instead of compiling TikZ SVGs",
    )
    p_ing.add_argument("--json", action="store_true", dest="as_json", help="Print JSON summary")

    # 5. garden export-tex
    p_exp = sub.add_parser(
        "export-tex", help="Export UMKO vault to clean XePersian LaTeX (+ optional PDF compilation)"
    )
    p_exp.add_argument("vault", type=Path, help="Path to vault directory")
    p_exp.add_argument(
        "--out", type=Path, required=True, help="Output directory for book.tex / sections/"
    )
    p_exp.add_argument("--title", type=str, default=None, help="Override book title")
    p_exp.add_argument(
        "--author",
        type=str,
        default=None,
        help="Book author line (auto-localized by language when omitted)",
    )
    p_exp.add_argument(
        "--mode",
        choices=("full", "cheatsheet"),
        default="full",
        help="Export mode: full handout or exam cheatsheet",
    )
    p_exp.add_argument(
        "--compile",
        action="store_true",
        help="Run 2 sandboxed passes of xelatex -no-shell-escape to build book.pdf",
    )
    p_exp.add_argument(
        "--font-dir",
        type=Path,
        default=None,
        help="Optional directory containing Vazirmatn-*.ttf / Sahel*.ttf fonts",
    )
    p_exp.add_argument(
        "--lang",
        choices=("fa", "en"),
        default=None,
        help="Override vault language (auto-detected from course.yaml)",
    )
    p_exp.add_argument(
        "--book",
        type=str,
        default=None,
        help="Export only a specific book_slug from course.yaml (e.g. baby-rudin)",
    )
    p_exp.add_argument(
        "--site-url",
        type=str,
        default="https://atomathix.ir",
        help="Base URL for QR codes and interactive lab links (default: https://atomathix.ir)",
    )
    p_exp.add_argument(
        "--font",
        choices=("vazirmatn", "sahel"),
        default="vazirmatn",
        help="Persian body font family (default: vazirmatn)",
    )
    p_exp.add_argument("--json", action="store_true", dest="as_json", help="Print JSON summary")

    # 6. garden compile-labs
    p_comp = sub.add_parser(
        "compile-labs",
        help="Compile all GeoGebra labs in Markdown with Chromium + real GeoGebra engine",
    )
    p_comp.add_argument("target", nargs="+", type=Path, help="Vault directory or .md files")
    p_comp.add_argument("--json", action="store_true", dest="as_json", help="Print JSON report")
    p_comp.add_argument("--no-cache", action="store_true", help="Ignore compilation hash cache")
    p_comp.add_argument(
        "--posters", type=Path, default=None, help="Optional directory to save compiled PNG posters"
    )
    p_comp.add_argument(
        "--timeout", type=int, default=25000, help="Per-lab compile timeout in ms (default: 25000)"
    )

    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if args.command == "lint":
        report = lint_vault(
            args.vault,
            fix=args.fix,
            include_templates=args.include_templates,
            skip_style=args.skip_style,
            strict_links=not args.no_strict_links,
            uid_registry_path=args.uid_registry,
            use_cache=not args.no_cache,
        )
        if args.as_json:
            print(json.dumps(report.to_dict(), ensure_ascii=False, indent=2))
        else:
            print(
                f"garden lint: scanned {report.files_scanned} files "
                f"(fixed={report.fixed_files}, errors={report.error_count}, "
                f"warnings={report.warning_count})"
            )
            for iss in report.issues:
                tag = "ERROR" if iss.severity == "error" else "WARN "
                print(f"  [{tag}] {iss.rule} {iss.file}:{iss.line} — {iss.message}")
        return 1 if report.error_count > 0 else 0

    if args.command == "scaffold":
        res = scaffold_from_manifest(
            args.manifest,
            args.vault,
            templates_dir=args.templates_dir,
            overwrite=args.overwrite,
        )
        payload = {
            "created": len(res.created_files),
            "skipped": len(res.skipped_existing),
            "orderFiles": res.order_files,
            "xrefPath": res.xref_path,
            "slugIndexPath": res.slug_index_path,
            "uidRegistryPath": res.uid_registry_path,
            "createdFiles": res.created_files,
        }
        if args.as_json:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        else:
            print(
                f"garden scaffold: created {len(res.created_files)} files "
                f"(skipped {len(res.skipped_existing)}), {len(res.order_files)} _order.yaml, "
                f"xref={res.xref_path}"
            )
        return 0

    if args.command == "context-packet":
        packets = build_wave_context_packets(
            args.manifest,
            args.vault,
            wave=args.wave,
            batch_size=args.batch_size,
            max_hub_in_degree=args.max_hub_degree,
        )
        text = json.dumps(
            {"wave": args.wave, "packetCount": len(packets), "packets": packets},
            ensure_ascii=False,
            indent=2,
        )
        if args.out:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_text(text + "\n", encoding="utf-8")
            print(
                f"garden context-packet: wrote {len(packets)} packets "
                f"for wave {args.wave} -> {args.out}"
            )
        else:
            print(text)
        return 0

    if args.command == "ingest-tex":
        res = ingest_tex_project(
            args.input_tex,
            args.out,
            chapter_num=args.chapter,
            compile_tikz=not args.no_tikz_compile,
        )
        payload = {
            "outputMarkdown": res.output_markdown,
            "dependencyGraph": res.dependency_graph_path,
            "svgAssets": res.svg_assets,
            "chunks": res.chunks_count,
            "katexChecked": res.katex_checked,
            "katexFailures": res.katex_failures,
        }
        if args.as_json:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        else:
            print(
                f"garden ingest-tex: {res.chunks_count} chunks -> {res.output_markdown} "
                f"(svgs={len(res.svg_assets)}, katex={res.katex_checked} checked / "
                f"{len(res.katex_failures)} failed)"
            )
            for fail in res.katex_failures:
                print(f"  [KATEX-FAIL] {fail.get('expr')!r} -> {fail.get('error')}")
        return 1 if res.katex_failures else 0

    if args.command == "export-tex":
        res = export_vault_to_tex(
            args.vault,
            args.out,
            title=args.title,
            author=args.author,
            mode=args.mode,
            compile_pdf=args.compile,
            font_dir=args.font_dir,
            lang=args.lang,
            book=args.book,
            site_url=args.site_url,
            font=args.font,
        )
        payload = {
            "masterTex": res.master_tex_path,
            "pdfPath": res.pdf_path,
            "notesExported": res.notes_exported,
            "mode": res.mode,
        }
        if args.as_json:
            print(json.dumps(payload, ensure_ascii=False, indent=2))
        else:
            print(
                f"garden export-tex ({res.mode}): exported {res.notes_exported} notes "
                f"-> {res.master_tex_path}" + (f" | PDF: {res.pdf_path}" if res.pdf_path else "")
            )
        return 0

    if args.command == "compile-labs":
        script_path = Path(__file__).resolve().parent / "compile_labs.mjs"
        cmd = ["node", str(script_path), *[str(t) for t in args.target]]
        if args.as_json:
            cmd.append("--json")
        if args.no_cache:
            cmd.append("--no-cache")
        if args.posters:
            cmd.extend(["--posters", str(args.posters)])
        if args.timeout:
            cmd.extend(["--timeout", str(args.timeout)])
        proc = subprocess.run(cmd, check=False)
        return proc.returncode

    return 2


if __name__ == "__main__":
    sys.exit(main())
