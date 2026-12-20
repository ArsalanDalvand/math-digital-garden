"""Comprehensive end-to-end TDD suite for the `garden` Dual-Engine CLI toolchain."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

from tools.garden.cli import main as garden_main
from tools.garden.export_tex import export_vault_to_tex
from tools.garden.graph_linter import check_six_normalized_dags, lint_vault
from tools.garden.ingest_tex import ingest_tex_project
from tools.garden.scaffold import (
    UidRegistry,
    build_wave_context_packets,
    scaffold_from_manifest,
    validate_manifest,
)

REPO_ROOT = Path(__file__).resolve().parent.parent


def _note(fm: dict, body: str) -> str:
    dumped = yaml.safe_dump(fm, allow_unicode=True, sort_keys=False)
    return f"---\n{dumped}---\n\n{body.strip()}\n"


def _base_fm(
    uid: str,
    slug: str,
    title_fa: str,
    kind: str = "concept",
    subtype: str = "structure",
    **extra,
) -> dict:
    fm = {
        "uid": uid,
        "kind": kind,
        "subtype": subtype,
        "slug": slug,
        "status": "reviewed",
        "schema_version": "1.1.0",
        "title_fa": title_fa,
        "title_en": slug.replace("-", " ").title(),
        "slogan_fa": f"شعار کوتاه برای {title_fa}",
        "msc_primary": "20A05",
        "tracks": ["pure_university"],
        "level": "L3_undergrad_core",
        "bloom_cognitive": "understand",
        "bloom_knowledge": "conceptual",
        "authors": ["human:arsalan-dalvand"],
    }
    fm.update(extra)
    return fm


# ---------------------------------------------------------------------------
# 1. All 6 Direction-Normalized DAG Subgraphs (Report #6)
# ---------------------------------------------------------------------------


def test_six_normalized_dags_detect_real_cycles_without_false_positives() -> None:
    # SG1: Circular proof (proof-a->thm-a & uses thm-b; proof-b->thm-b & uses thm-a)
    sg1_cycle = check_six_normalized_dags(
        [
            ("proof-a", "rel_proves", "thm-a"),
            ("proof-a", "rel_depends_proof", "thm-b"),
            ("proof-b", "rel_proves", "thm-b"),
            ("proof-b", "rel_depends_proof", "thm-a"),
        ]
    )
    assert any(sg == "SG1_proof_acyclicity" for sg, _ in sg1_cycle)

    # SG3: Valid opposite-direction pair (abelian-group extends group; group generalizes it)
    # MUST NOT trigger a false 2-node cycle!
    sg3_valid = check_six_normalized_dags(
        [
            ("abelian-group", "rel_extends", "group"),
            ("group", "rel_generalizes", "abelian-group"),
        ]
    )
    assert sg3_valid == []

    # SG3: True hierarchy cycle (`a` extends `b`, `b` extends `a`) MUST be caught!
    sg3_cycle = check_six_normalized_dags(
        [
            ("struct-a", "rel_extends", "struct-b"),
            ("struct-b", "rel_extends", "struct-a"),
        ]
    )
    assert any(sg == "SG3_structure_hierarchy" for sg, _ in sg3_cycle)

    # SG5a: Valid pair (`lesson` transcludes `def-group` AND `def-group` rel_is_part_of `lesson`)
    # MUST NOT trigger a false 2-node cycle!
    sg5a_valid = check_six_normalized_dags(
        [
            ("lesson-1", "transcludes", "group"),
            ("group", "rel_is_part_of", "lesson-1"),
        ]
    )
    assert sg5a_valid == []

    # SG5a: Real composition cycle MUST be caught
    sg5a_cycle = check_six_normalized_dags(
        [
            ("col-a", "transcludes", "col-b"),
            ("col-b", "transcludes", "col-a"),
        ]
    )
    assert any(sg == "SG5a_composition" for sg, _ in sg5a_cycle)

    # SG2, SG4, SG5b cycles
    others = check_six_normalized_dags(
        [
            ("d1", "rel_depends_def", "d2"),
            ("d2", "rel_depends_sig", "d1"),
            ("c1", "rel_requires", "c2"),
            ("c2", "rel_requires", "c1"),
            ("v1", "superseded_by", "v2"),
            ("v2", "superseded_by", "v1"),
        ]
    )
    sgs = {sg for sg, _ in others}
    assert {"SG2_sig_def_theory", "SG4_pedagogical_prereq", "SG5b_versioning"} <= sgs


# ---------------------------------------------------------------------------
# 2. Dual-Engine `garden lint` (Schema, DEF-001/002, Python AST, Notebooks, --fix)
# ---------------------------------------------------------------------------


def test_garden_lint_catches_divergence_links_python_notebook_assets_and_fixes_persian(
    tmp_path: Path,
) -> None:
    # Layer-0 Theory with conv_nat: excludes_zero vs includes_zero
    (tmp_path / "نظریه-الف.md").write_text(
        _note(
            _base_fm(
                "MK-2A3B4C",
                "theory-alpha",
                "نظریه الف",
                kind="theory",
                subtype="axiomatic_theory",
                conv_nat="excludes_zero",
            ),
            "# نظریه الف\n\nمتن نظریه.",
        ),
        encoding="utf-8",
    )
    (tmp_path / "نظریه-ب.md").write_text(
        _note(
            _base_fm(
                "MK-2A3B4D",
                "theory-beta",
                "نظریه ب",
                kind="theory",
                subtype="axiomatic_theory",
                conv_nat="includes_zero",
            ),
            "# نظریه ب\n\nمتن نظریه.",
        ),
        encoding="utf-8",
    )
    # Disambiguation Hub (Layer 2)
    (tmp_path / "حلقه-هاب.md").write_text(
        _note(
            _base_fm(
                "MK-2A3B4E",
                "ring-hub",
                "حلقه هاب",
                is_disambiguation_hub=True,
                theory_scope="[[theory-beta]]",
            ),
            "# حلقه هاب\n\n> [!definition] تعریف\n> متن\n\n^definition",
        ),
        encoding="utf-8",
    )
    # Note violating DEF-001, LNK-001, PY-001, REL-001 + dirty Persian prose for --fix
    bad_note_path = tmp_path / "قضیه-خراب.md"
    bad_note_path.write_text(
        _note(
            _base_fm(
                "MK-2A3B4F",
                "broken-thm",
                "قضیه خراب",
                kind="assertion",
                subtype="theorem",
                rel_depends_sig=["[[ring-hub]]"],
                rel_specializes=["[[ring-hub]]"],
            ),
            (
                "# قضیه خراب\n\n"
                "اين متن مي شود با لینک ممنوع [[_raw/ch01]] و لنگر شکسته [[ring-hub#^missing]].\n\n"
                "```python runnable\ndef oops(:\n    pass\n```"
            ),
        ),
        encoding="utf-8",
    )
    # Collection with conv_* conflict (DEF-002)
    (tmp_path / "درسنامه-تضاد.md").write_text(
        _note(
            _base_fm(
                "MK-2A3B4G",
                "conflict-lesson",
                "درسنامه تضاد",
                kind="collection",
                subtype="lesson",
                theory_scope="[[theory-alpha]]",
            ),
            "# درسنامه تضاد\n\n![[ring-hub#^definition]]",
        ),
        encoding="utf-8",
    )
    # Notebook with duplicate cell.id & missing outputs
    nb = {
        "cells": [
            {
                "cell_type": "markdown",
                "id": "dup-cell",
                "metadata": {},
                "source": [
                    "---\n",
                    "uid: MK-2A3B4H\n",
                    "kind: code_kernel\n",
                    "subtype: verification\n",
                    "slug: nb-test\n",
                    "status: draft\n",
                    "title_fa: نوت‌بوک تست\n",
                    "title_en: Test Notebook\n",
                    "slogan_fa: تست\n",
                    "msc_primary: 20A05\n",
                    "tracks: [pure_university]\n",
                    "level: L3_undergrad_core\n",
                    "bloom_cognitive: apply\n",
                    "bloom_knowledge: procedural\n",
                    "authors: [human:arsalan-dalvand]\n",
                    "---\n",
                ],
            },
            {
                "cell_type": "code",
                "id": "dup-cell",
                "metadata": {},
                "source": ["x = 1 + 2\n"],
                "outputs": [],
            },
        ],
        "metadata": {},
        "nbformat": 4,
        "nbformat_minor": 5,
    }
    (tmp_path / "نوت‌بوک-تست.ipynb").write_text(json.dumps(nb), encoding="utf-8")

    # Forbidden Obsidian default asset name
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "Pasted image 20260101.png").write_bytes(b"fake")

    report = lint_vault(tmp_path, fix=True, skip_style=True, use_cache=False)
    rules = {i.rule for i in report.issues}

    assert "DEF-001" in rules
    assert "DEF-002" in rules
    assert "REL-001" in rules
    assert "LNK-001" in rules
    assert "LNK-003" in rules
    assert "PY-001" in rules
    assert "NB-003" in rules
    assert "NB-004" in rules
    assert "AST-001" in rules
    assert report.fixed_files == 1
    assert "این متن می\u200cشود" in bad_note_path.read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# 3. `garden scaffold` + `UidRegistry` + `garden context-packet` (Hub Capping)
# ---------------------------------------------------------------------------


def test_scaffold_gate3_and_asymmetric_context_packet_hub_capping(tmp_path: Path) -> None:
    raw_dir = tmp_path / "_raw"
    raw_dir.mkdir()
    (raw_dir / "ch01.md").write_text(
        "[T01-B1]\nتعریف گروه\n\n[T01-B2]\nقضیه لاگرانژ\n", encoding="utf-8"
    )

    # Incomplete coverage_map MUST fail Gate 3
    bad_manifest = {
        "schema_version": "1.1.0",
        "raw_source_file": "_raw/ch01.md",
        "coverage_map": [{"chunk": "T01-B1", "action": "extract", "targets": ["group"]}],
        "atoms": [
            {
                "slug": "group",
                "title_fa": "گروه",
                "kind": "concept",
                "subtype": "structure",
            }
        ],
    }
    errs = validate_manifest(bad_manifest, tmp_path)
    assert any("T01-B2" in e for e in errs)

    # Full valid manifest with a high-degree hub (`real-numbers`) to test hub capping
    atoms = [
        {
            "slug": "set-axiom",
            "title_fa": "اصل مجموعه",
            "kind": "axiom",
            "subtype": "foundational",
            "template": "BP-20",
            "wave": 1,
        },
        {
            "slug": "real-numbers",
            "title_fa": "اعداد حقیقی",
            "kind": "concept",
            "subtype": "structure",
            "template": "BP-01",
            "wave": 1,
            "rel_depends_sig": ["[[set-axiom]]"],
        },
        {
            "slug": "group",
            "title_fa": "گروه",
            "kind": "concept",
            "subtype": "structure",
            "template": "BP-01",
            "wave": 1,
            "rel_depends_sig": ["[[real-numbers]]"],
        },
        {
            "slug": "lagrange-theorem",
            "title_fa": "قضیه لاگرانژ",
            "kind": "assertion",
            "subtype": "theorem",
            "template": "BP-03",
            "wave": 2,
            "rel_depends_sig": ["[[group]]", "[[real-numbers]]"],
        },
    ]
    # Add 3 extra dependents of `real-numbers` so its in-degree > max_hub_in_degree=2
    for idx in range(3):
        atoms.append(
            {
                "slug": f"client-{idx}",
                "title_fa": f"مفهوم کمکی {idx}",
                "kind": "concept",
                "subtype": "structure",
                "wave": 1,
                "rel_depends_sig": ["[[real-numbers]]"],
            }
        )

    manifest = {
        "schema_version": "1.1.0",
        "course_slug": "algebra-1",
        "chapter_folder": "01-گروه‌ها",
        "raw_source_file": "_raw/ch01.md",
        "standing_assumptions": ["همهٔ گروه‌ها متناهی فرض نمی‌شوند مگر ذکر شود."],
        "coverage_map": [
            {"chunk": "T01-B1", "action": "extract", "targets": ["group"]},
            {"chunk": "T01-B2", "action": "extract", "targets": ["lagrange-theorem"]},
        ],
        "atoms": atoms,
    }
    pipe_dir = tmp_path / "_pipeline"
    pipe_dir.mkdir()
    manifest_path = pipe_dir / "manifest.yaml"
    manifest_path.write_text(yaml.safe_dump(manifest, allow_unicode=True), encoding="utf-8")

    res = scaffold_from_manifest(manifest_path, tmp_path)
    assert len(res.created_files) == len(atoms)
    assert (tmp_path / "01-گروه‌ها" / "_order.yaml").is_file()
    assert (tmp_path / "_pipeline" / "umko.xref.json").is_file()
    assert (tmp_path / "_pipeline" / "uid-registry.json").is_file()

    # Registry collision guard
    reg = UidRegistry(tmp_path / "_pipeline" / "uid-registry.json")
    group_uid = reg.slug_to_uid["group"]
    with pytest.raises(ValueError, match="UID collision"):
        reg.allocate("another-slug", preferred_uid=group_uid)

    # Wave 2 with max_hub_in_degree=2 MUST skip `real-numbers` 2-hop (`set-axiom`)
    packets = build_wave_context_packets(manifest_path, tmp_path, wave=2, max_hub_in_degree=2)
    assert len(packets) == 1
    z3 = packets[0]["zone3_batch"]
    assert z3["target_slugs"] == ["lagrange-theorem"]
    assert "real-numbers" in z3["hubs_skipped"]
    assert "set-axiom" not in z3["capped_2hop_upstream"]
    assert packets[0]["zone2_frozen"]["prior_xref_count"] >= 3


# ---------------------------------------------------------------------------
# 4. `garden ingest-tex` LIVE End-to-End (Pandoc + XeLaTeX + dvisvgm + KaTeX)
# ---------------------------------------------------------------------------


@pytest.mark.skipif(not shutil.which("pandoc"), reason="pandoc not installed")
def test_garden_ingest_tex_live_pipeline_with_tikzcd_and_katex_gate(tmp_path: Path) -> None:
    sample_tex = r"""\documentclass{article}
\usepackage{amsmath,amssymb}
\usepackage{tikz-cd}
\usepackage{xepersian}
\DeclareMathOperator{\Aut}{Aut}
\let\Re\relax
\NewDocumentCommand{\norm}{m}{\left\lVert #1 \right\rVert}

\begin{document}
\section{مبانی گروه}\label{sec:basics}

در این ﻛﺘﺎﺏ گروه $G$ و گروه خودریختی‌های آن $\Aut(G)$ با نرم $\norm{x}$ بررسی می‌شود.

\begin{equation}\label{eq:index}
|G| = [G : H] \cdot |H|
\end{equation}

بر اساس بخش \ref{sec:basics} و رابطه \eqref{eq:index} نمودار زیر جابجایی است:

\begin{tikzcd}
G \arrow[r, "\varphi"] \arrow[d, "\pi"'] & H \\
G/\ker\varphi \arrow[ur, "\bar{\varphi}"']
\end{tikzcd}

\end{document}
"""
    tex_file = tmp_path / "main.tex"
    tex_file.write_text(sample_tex, encoding="utf-8")
    out_dir = tmp_path / "out_raw"

    res = ingest_tex_project(tex_file, out_dir, chapter_num=1, compile_tikz=True)

    md_text = Path(res.output_markdown).read_text(encoding="utf-8")
    dep_graph = json.loads(Path(res.dependency_graph_path).read_text(encoding="utf-8"))

    # 1. KaTeX hard gate passed 100% with expanded \Aut and \norm macros!
    assert res.katex_checked >= 4
    assert res.katex_failures == []
    assert r"\operatorname{Aut}" in md_text
    assert r"\left\lVert" in md_text

    # 2. Arabic Presentation Forms normalized without breaking math
    assert "کتاب" in md_text
    assert "[T01-B1]" in md_text

    # 3. Deterministic dependency graph captured labels and \ref / \eqref
    lbls = {entry["label"] for entry in dep_graph["labels"]}
    ref_targets = {entry["target_label"] for entry in dep_graph["references"]}
    assert "sec:basics" in lbls
    assert "eq:index" in lbls
    assert "sec:basics" in ref_targets
    assert "eq:index" in ref_targets

    # 4. TikZCD compiled to a real currentColor SVG and embedded unescaped!
    if shutil.which("xelatex") and shutil.which("dvisvgm"):
        assert len(res.svg_assets) == 1
        svg_path = Path(res.svg_assets[0])
        assert svg_path.is_file()
        svg_xml = svg_path.read_text(encoding="utf-8")
        assert "<svg" in svg_xml
        assert "currentColor" in svg_xml
        assert f"![[{svg_path.name}]]" in md_text
        assert r"\!\[\[" not in md_text


# ---------------------------------------------------------------------------
# 5. `garden export-tex` LIVE End-to-End (Full + Cheatsheet + Real XeLaTeX PDF!)
# ---------------------------------------------------------------------------


@pytest.mark.skipif(
    not (shutil.which("pandoc") and shutil.which("xelatex")),
    reason="pandoc and xelatex required",
)
def test_garden_export_tex_full_cheatsheet_and_live_pdf_compilation(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    ch = vault / "01-گروه‌ها"
    ch.mkdir(parents=True)
    # Ignored internal directory must NOT be exported
    (vault / "_raw").mkdir()
    (vault / "_raw" / "secret.md").write_text("# نباید خروجی شود\n", encoding="utf-8")

    (vault / "_order.yaml").write_text(
        "title: جبر مجرد تست\norder:\n  - 01-گروه‌ها\n", encoding="utf-8"
    )
    (ch / "_order.yaml").write_text("order:\n  - گروه\n  - قضیه لاگرانژ\n", encoding="utf-8")

    (ch / "گروه.md").write_text(
        _note(
            _base_fm("MK-9A1B2C", "group", "گروه"),
            """# گروه

> [!definition] تعریف گروه
> زوج مرتب $(G, *)$ یک **گروه** است اگر شرکت‌پذیر، دارای عضو همانی $e$ و وارون‌پذیر باشد.

^definition

> [!pitfall] دام رایج
> همهٔ گروه‌ها آبلی نیستند.

^pitfall

::::tabs
:::tab[دیدگاه جبری]
ساختار با عمل دوتایی و نماد `G`.
:::
:::tab[دیدگاه هندسی]
تقارن‌های یک شکل هندسی.
:::
::::

```python runnable
def order_mod(n: int) -> int:
    return n
```

```quiz
prompt: 'کدام‌یک همیشه برای گروه برقرار است؟'
options:
  - text: 'خاصیت جابه‌جایی'
    correct: false
  - text: 'وجود عضو همانی یکتا'
    correct: true
    feedback: 'عضو همانی هر گروه یکتاست.'
```
""",
        ),
        encoding="utf-8",
    )

    (ch / "قضیه لاگرانژ.md").write_text(
        _note(
            _base_fm(
                "MK-9A1B2D",
                "lagrange-theorem",
                "قضیه لاگرانژ",
                kind="assertion",
                subtype="theorem",
            ),
            """# قضیه لاگرانژ

> [!theorem] قضیه لاگرانژ
> برای هر [[گروه#^definition|گروه متناهی]]{rel=depends_sig} $G$ و زیرگروه $H \\le G$ داریم:
> $$|H| \\mid |G|$$

^statement

> [!proof]- برهان کوتاه
> هم‌دسته‌های چپ $H$ افرازی هم‌اندازه از $G$ تشکیل می‌دهند.

| نماد | معنا |
| --- | --- |
| $|G|$ | مرتبه گروه |
| $[G:H]$ | اندیس زیرگروه |
""",
        ),
        encoding="utf-8",
    )

    # 1. Full mode + LIVE XeLaTeX PDF compilation under -no-shell-escape & openin_any=p
    out_full = tmp_path / "export_full"
    res_full = export_vault_to_tex(vault, out_full, mode="full", compile_pdf=True)

    assert res_full.notes_exported == 2
    assert res_full.pdf_path is not None
    pdf_bytes = Path(res_full.pdf_path).read_bytes()
    assert pdf_bytes.startswith(b"%PDF-"), "Generated PDF must have valid %PDF- header"

    master_tex = Path(res_full.master_tex_path).read_text(encoding="utf-8")
    assert "secret" not in master_tex
    assert r"\input{sections/group.tex}" in master_tex
    assert r"\input{sections/lagrange-theorem.tex}" in master_tex

    group_tex = (out_full / "sections" / "group.tex").read_text(encoding="utf-8")
    assert r"\begin{definitionbox}" in group_tex
    assert r"\begin{pitfallbox}" in group_tex
    assert r"\begin{questionbox}" in group_tex
    assert r"\begin{latin}" in group_tex

    lagrange_tex = (out_full / "sections" / "lagrange-theorem.tex").read_text(encoding="utf-8")
    assert r"\hyperref[umko-group:definition]" in lagrange_tex
    assert r"\begin{proofbox}" in lagrange_tex

    # 2. Cheatsheet mode: extracts ONLY canonical blocks (drops proof/quiz)
    out_cs = tmp_path / "export_cheatsheet"
    res_cs = export_vault_to_tex(vault, out_cs, mode="cheatsheet", compile_pdf=False)
    assert res_cs.notes_exported == 2
    cs_lagrange = (out_cs / "sections" / "lagrange-theorem.tex").read_text(encoding="utf-8")
    assert r"\begin{theorembox}" in cs_lagrange
    assert r"\begin{proofbox}" not in cs_lagrange


# ---------------------------------------------------------------------------
# 6. CLI subprocess smoke test (`./scripts/garden`)
# ---------------------------------------------------------------------------


def test_garden_cli_main_and_shell_wrapper(tmp_path: Path) -> None:
    (tmp_path / "گروه.md").write_text(
        _note(
            _base_fm("MK-4D5E6F", "group", "گروه"),
            "# گروه\n\n> [!definition] تعریف\n> یک گروه $(G, *)$ است.\n\n^definition",
        ),
        encoding="utf-8",
    )
    exit_code = garden_main(["lint", str(tmp_path), "--no-cache", "--json"])
    assert exit_code == 0

    proc = subprocess.run(
        [str(REPO_ROOT / "scripts" / "garden"), "lint", str(tmp_path), "--no-cache"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0
    assert "errors=0" in proc.stdout


# ---------------------------------------------------------------------------
# 7. UMKO v2.0 Web-First End-to-End (course.yaml, PRF-001, Directives & Live PDF)
# ---------------------------------------------------------------------------


@pytest.mark.skipif(
    not (shutil.which("pandoc") and shutil.which("xelatex")),
    reason="pandoc and xelatex required",
)
def test_umko_v2_web_first_scaffold_lint_prf001_and_live_pdf_export(tmp_path: Path) -> None:
    course_dir = tmp_path / "algebra-v2"
    raw_dir = course_dir / "_raw"
    pipe_dir = course_dir / "_pipeline"
    raw_dir.mkdir(parents=True)
    pipe_dir.mkdir(parents=True)
    (raw_dir / "ch01.md").write_text("[T01-B1]\nگروه\n\n[T01-B2]\nلاگرانژ\n", encoding="utf-8")

    # 1. Scaffold v2.0 manifest with structured edge objects (pure slugs, no [[...]])
    manifest = {
        "schema_version": "2.0.0",
        "course_slug": "algebra-v2",
        "course_title_fa": "جبر مجرد وب-بومی",
        "chapter_id": "ch01-groups",
        "chapter_title_fa": "فصل اول: گروه‌ها",
        "chapter_folder": "ch01-groups",
        "raw_source_file": "_raw/ch01.md",
        "coverage_map": [
            {"chunk": "T01-B1", "action": "extract", "target_slug": "group"},
            {"chunk": "T01-B2", "action": "extract", "target_slug": "lagrange-theorem"},
        ],
        "atoms": [
            {
                "slug": "group",
                "title_fa": "تعریف گروه",
                "kind": "concept",
                "subtype": "structure",
                "template": "BP-01",
                "wave": 1,
            },
            {
                "slug": "ce-infinite-group",
                "title_fa": "مثال نقض نامتناهی",
                "kind": "counterexample",
                "subtype": "hypothesis_drop",
                "ce_role": "pivotal_bridging",
                "template": "BP-06",
                "wave": 2,
                "rel_refutes": [{"slug": "lagrange-theorem", "condition": "dropped_H1"}],
            },
            {
                "slug": "lagrange-theorem",
                "title_fa": "قضیه لاگرانژ",
                "kind": "assertion",
                "subtype": "theorem",
                "template": "BP-03",
                "wave": 2,
                "rel_depends_sig": [{"slug": "group", "provenance": "deterministic_ref"}],
            },
            {
                "slug": "proof-lagrange",
                "title_fa": "اثبات قضیه لاگرانژ",
                "kind": "proof",
                "subtype": "rigorous",
                "template": "BP-04",
                "wave": 3,
                "rel_proves": ["lagrange-theorem"],
            },
        ],
    }
    manifest_path = pipe_dir / "manifest.yaml"
    manifest_path.write_text(yaml.safe_dump(manifest, allow_unicode=True), encoding="utf-8")

    scaf = scaffold_from_manifest(manifest_path, course_dir)
    assert "course.yaml" in scaf.order_files
    assert (course_dir / "course.yaml").is_file()
    assert (course_dir / "ch01-groups" / "group.md").is_file()
    assert (course_dir / "ch01-groups" / "lagrange-theorem.md").is_file()

    # 2. Fill clean UMKO v2.0 Web-First bodies (NO # H1, :::directives, :hyp/:goal/:sidenote/:cloze)
    def _v2_fm(slug: str, uid: str, title_fa: str, kind: str, subtype: str, **extra) -> dict:
        d = _base_fm(uid, slug, title_fa, kind=kind, subtype=subtype, schema_version="2.0.0")
        d.update(extra)
        return d

    reg = UidRegistry(pipe_dir / "uid-registry.json")
    ch = course_dir / "ch01-groups"
    (ch / "group.md").write_text(
        _note(
            _v2_fm("group", reg.slug_to_uid["group"], "تعریف گروه", "concept", "structure"),
            """
:::definition[تعریف صوری گروه]{#definition}
زوج $(G, *)$ یک :cloze[گروه]{hint="ساختار جبری"} است:sidenote[در این فصل عمل دوتایی انتزاعی است.].
:::

:::quick-check[آیا هر گروه عضو همانی یکتا دارد؟]{answer="true"}
بله، عضو همانی همواره یکتاست.
:::
""",
        ),
        encoding="utf-8",
    )
    (ch / "ce-infinite-group.md").write_text(
        _note(
            _v2_fm(
                "ce-infinite-group",
                reg.slug_to_uid["ce-infinite-group"],
                "مثال نقض نامتناهی",
                "counterexample",
                "hypothesis_drop",
                ce_role="pivotal_bridging",
                rel_refutes=[{"slug": "lagrange-theorem", "condition": "dropped_H1"}],
            ),
            (
                ":::definition[گروه اعداد صحیح]{#counterexample}\n"
                "گروه $(\\mathbb{Z}, +)$ نامتناهی است.\n:::\n"
            ),
        ),
        encoding="utf-8",
    )
    (ch / "lagrange-theorem.md").write_text(
        _note(
            _v2_fm(
                "lagrange-theorem",
                reg.slug_to_uid["lagrange-theorem"],
                "قضیه لاگرانژ",
                "assertion",
                "theorem",
                rel_depends_sig=[{"slug": "group", "provenance": "deterministic_ref"}],
            ),
            """
:::theorem[قضیه لاگرانژ]{#statement}
فرض کنید :hyp[$(G, *)$ یک [[group]] متناهی باشد]{#H1 ce="ce-infinite-group"} و
:hyp[$H \\le G$ زیرگروهی از آن باشد]{#H2}.
آنگاه :goal[$\\lvert H \\rvert \\mid \\lvert G \\rvert$]{#G}.
:::
""",
        ),
        encoding="utf-8",
    )

    # First write a proof MISSING H2 to prove PRF-001 (`UNUSED_HYPOTHESIS`) fires!
    (ch / "proof-lagrange.md").write_text(
        _note(
            _v2_fm(
                "proof-lagrange",
                reg.slug_to_uid["proof-lagrange"],
                "اثبات قضیه لاگرانژ",
                "proof",
                "rigorous",
                proof_methods=["direct"],
                rel_proves=["lagrange-theorem"],
            ),
            """
:::::proof[برهان ناقص]
::::step[گام اول]{uses="H1"}
فقط از فرض اول استفاده کردیم.
::::
:::::
""",
        ),
        encoding="utf-8",
    )
    bad_rep = lint_vault(course_dir, skip_style=True, use_cache=False)
    assert any(i.rule == "PRF-001" and "H2" in i.message for i in bad_rep.issues)

    # Now fix proof so BOTH H1 and H2 are used + add warrant + distractor step
    (ch / "proof-lagrange.md").write_text(
        _note(
            _v2_fm(
                "proof-lagrange",
                reg.slug_to_uid["proof-lagrange"],
                "اثبات قضیه لاگرانژ",
                "proof",
                "rigorous",
                proof_methods=["direct"],
                rel_proves=["lagrange-theorem"],
            ),
            """
:::::proof[برهان با افراز هم‌دسته‌ها]{foldable}
::::step[گام ۱: افراز هم‌دسته‌ها]{uses="H2"}
هم‌دسته‌های چپ $aH$ گروه $G$ را افراز می‌کنند.

:::warrant[چرا هم‌دسته‌ها هم‌اندازه‌اند؟]
زیرا نگاشت $h \\mapsto a*h$ یک دوسویی است.
:::
::::

::::step[گام ۲: شمارش اعضا]{uses="H1,H2" proves="G"}
چون $G$ متناهی است داریم $\\lvert G \\rvert = [G:H] \\cdot \\lvert H \\rvert$.
::::

::::step[گام انحرافی مخفی در چاپ]{distractor reason="فقط برای پازل"}
نباید در خروجی چاپی دیده شود.
::::
:::::
""",
        ),
        encoding="utf-8",
    )
    clean_rep = lint_vault(course_dir, skip_style=True, use_cache=False)
    assert clean_rep.error_count == 0, f"Unexpected v2 lint errors: {clean_rep.issues}"

    # 3. LIVE XeLaTeX PDF compilation from UMKO v2.0 `course.yaml` + directives!
    out_full = tmp_path / "v2_pdf_full"
    res_full = export_vault_to_tex(course_dir, out_full, mode="full", compile_pdf=True)
    assert res_full.notes_exported == 4
    assert res_full.pdf_path is not None
    assert Path(res_full.pdf_path).read_bytes().startswith(b"%PDF-")

    group_tex = (out_full / "sections" / "group.tex").read_text(encoding="utf-8")
    assert r"\begin{definitionbox}" in group_tex
    assert r"\footnote{" in group_tex

    lag_tex = (out_full / "sections" / "lagrange-theorem.tex").read_text(encoding="utf-8")
    assert r"\begin{theorembox}" in lag_tex
    assert r"\hyperref[umko-group]{{\umkolinkstyle تعریف گروه}}" in lag_tex

    proof_tex = (out_full / "sections" / "proof-lagrange.tex").read_text(encoding="utf-8")
    assert r"\begin{proofbox}" in proof_tex
    assert r"\begin{hintbox}" in proof_tex
    assert "نباید در خروجی چاپی دیده شود" not in proof_tex

    # 4. Cheatsheet mode extracts v2.0 `#definition`, `#counterexample`, `#statement` directives!
    out_cs = tmp_path / "v2_cheatsheet"
    res_cs = export_vault_to_tex(course_dir, out_cs, mode="cheatsheet", compile_pdf=False)
    assert res_cs.notes_exported == 3
    assert (out_cs / "sections" / "lagrange-theorem.tex").is_file()
    assert not (out_cs / "sections" / "proof-lagrange.tex").exists()


@pytest.mark.skipif(
    not (shutil.which("pandoc") and shutil.which("xelatex")),
    reason="pandoc and xelatex required",
)
def test_export_tex_english_nested_boxes_distractors_bidi_and_book_filter(tmp_path: Path) -> None:
    """Verify EN native LTR, math in box titles, balanced distractors, BiDi fixes & --book."""
    # --- A. Persian edge-case vault ---
    fa_dir = tmp_path / "fa_edge"
    (fa_dir / "ch01").mkdir(parents=True)
    (fa_dir / "ch02").mkdir(parents=True)
    (fa_dir / "course.yaml").write_text(
        """schema_version: 2.0.0
course_slug: test-course
title_fa: دورهٔ آزمایشی
lang: fa
overview: overview
chapters:
  - id: ch01
    title_fa: فصل ۱ منطق
    atoms:
      - edge-fa
  - id: ch02
    book_slug: baby-rudin
    book_title_fa: اصول آنالیز ریاضی (رودین)
    book_entry: rudin-overview
    title_fa: فصل ۱ رودین — اعداد حقیقی
    atoms:
      - rudin-note
""",
        encoding="utf-8",
    )
    (fa_dir / "overview.md").write_text(
        _note(_base_fm("MK-E10001", "overview", "نقشهٔ راه دوره"), "معرفی کوتاه.\n"),
        encoding="utf-8",
    )
    (fa_dir / "ch01" / "edge-fa.md").write_text(
        _note(
            _base_fm("MK-E10002", "edge-fa", "تمرین ۱.۶ — توان حقیقی b^x"),
            """بر اساس قضیهٔ ۱.۱۹ و بازهٔ ۲.۳۸–۲.۳۹ (bqa-26) داریم:
$$\\gamma = \\{p \\in \\mathbb{Q} : p \\in \\alpha \\text{ for some } \\alpha \\in A\\}.$$

بازهٔ عددی `۲.۳۸ تا ۲.۴۴` و کد `x_0 = 1`.

:::quick-check[آیا گزارهٔ $P \\to Q$ برای $P=F, Q=F$ درست است؟]
بله!
:::

:::::solution[راه‌حل کامل]
::::proof[برهان]
:::step[گام اول: لیست بدون خط خالی]
حالت‌ها عبارت‌اند از:
1. مورد اول.
2. مورد دوم.
:::

::::step[[دام] ادعای نادرست]{distractor reason="مثال E = {1/n} در [0, 1] نشان می‌دهد."}
این خط هرگز نباید در خروجی چاپی باشد.
::::
::::
:::::
""",
        ),
        encoding="utf-8",
    )
    (fa_dir / "ch02" / "rudin-overview.md").write_text(
        _note(_base_fm("MK-E10003", "rudin-overview", "نقشهٔ راه رودین"), "راهنمای رودین.\n"),
        encoding="utf-8",
    )
    (fa_dir / "ch02" / "rudin-note.md").write_text(
        _note(
            _base_fm("MK-E10004", "rudin-note", "«قضیهٔ گنگ بودن»"),
            ":::theorem[گنگ بودن در R^k]{#statement}\n"
            "عدد $\\sqrt{2}$ گنگ است (برگمن `bqa-43`).\n"
            "اصل (A2)–(A3) و (A5)، ببینید [[rudin-overview|قضیهٔ ۲.۲۷(ب)]] و "
            "فشرده ⟹ کراندار و A ∩ B و زنجیرهٔ 2.22 -> 2.23 -> 2.24.\n"
            "تذکر:sidenote[برای اثبات alpha + beta = 0*، قرار دهید w = -v/2 > 0.]\n:::\n\n"
            "| موضوع قرارداد | انتخاب این دوره | توضیح و نگاشت میان منابع |\n"
            "| --- | --- | --- |\n"
            "| اعداد طبیعی | اعداد صحیح مثبت: $\\mathbb{N} = \\{1, 2, 3, \\dots\\}$ | "
            "هم‌راستا با مجموعهٔ $J$ در رودین و توضیح طولانی‌تر دربارهٔ هالموس و وِلمن. |\n\n"
            "```text\nX = R: ---(---0===1---)\n```\n\n"
            "```quiz\n"
            "prompt: آزمون\n"
            "options:\n"
            "  - text: گزینه درست\n"
            "    correct: true\n"
            "    feedback: 'مجموعه K = Q ∩ [sqrt(2), sqrt(3)] و "
            "b^n - a^n < (b - a) n b^{n-1}.'\n"
            "```\n",
        ),
        encoding="utf-8",
    )

    out_fa = tmp_path / "out_fa"
    res_fa = export_vault_to_tex(fa_dir, out_fa, mode="full", compile_pdf=True)
    assert res_fa.notes_exported == 4
    assert res_fa.pdf_path is not None

    edge_tex = (out_fa / "sections" / "edge-fa.tex").read_text(encoding="utf-8")
    assert "این خط هرگز نباید در خروجی چاپی باشد" not in edge_tex
    assert "::::step" not in edge_tex
    assert "bqa-26" not in edge_tex
    rudin_note_tex = (out_fa / "sections" / "rudin-note.tex").read_text(encoding="utf-8")
    assert "bqa-43" not in rudin_note_tex
    assert r"\umkolinkstyle" in rudin_note_tex
    assert r"\textcolor{umkoLink}" not in rudin_note_tex
    assert r"\lr{۲.۲۷}" in rudin_note_tex
    assert r"\lr{(A2)--(A3)}" in rudin_note_tex
    assert r"\lr{(A5)}" in rudin_note_tex
    assert r"2.22 \to 2.23 \to 2.24" in rudin_note_tex
    assert r"\alpha + \beta = 0^*" in rudin_note_tex
    assert r"w = -v/2 > 0" in rudin_note_tex
    assert r"\rowcolor{umkoPrimary!10}" in rudin_note_tex
    assert r"\begin{umkocodebox}" in rudin_note_tex
    assert r"\implies" in rudin_note_tex
    assert r"\cap" in rudin_note_tex
    assert r"\mathbb{Q}" in rudin_note_tex
    assert r"\sqrt{2}" in rudin_note_tex
    assert r"b^n - a^n < (b - a) n b^{n-1}" in rudin_note_tex
    assert r"\lr{۱.۱۹}" in edge_tex
    assert r"\text{\lr{ for some }}" in edge_tex
    assert r"\umkoperscode{۲.۳۸ تا ۲.۴۴}" in edge_tex
    assert r"\begin{enumerate}" in edge_tex
    # Math inside quick-check title must NOT be escaped as \$P\$
    assert r"\$P" not in edge_tex
    assert r"\(P \to Q\)" in edge_tex

    master_fa = Path(res_fa.master_tex_path).read_text(encoding="utf-8")
    assert r"\part{" in master_fa
    assert "umko-rudin-overview" in (out_fa / "sections" / "rudin-overview.tex").read_text(
        encoding="utf-8"
    )
    assert "فصل ۱. فصل ۱" not in master_fa
    assert "Chapter 1. Chapter 1" not in master_fa
    assert r"\chapter*{" in master_fa

    fa_log = (out_fa / "book.log").read_text(encoding="utf-8", errors="ignore")
    assert "The upper box part has become overfull" not in fa_log

    # --- B. Standalone `--book baby-rudin` filtering ---
    out_rudin = tmp_path / "out_rudin"
    res_rudin = export_vault_to_tex(
        fa_dir, out_rudin, mode="full", book="baby-rudin", compile_pdf=False
    )
    assert res_rudin.notes_exported == 2
    assert (out_rudin / "sections" / "rudin-overview.tex").is_file()
    assert (out_rudin / "sections" / "rudin-note.tex").is_file()
    assert not (out_rudin / "sections" / "edge-fa.tex").exists()

    # --- C. Native LTR English vault ---
    en_dir = tmp_path / "en_edge"
    (en_dir / "ch01").mkdir(parents=True)
    (en_dir / "course.yaml").write_text(
        """schema_version: 2.0.0
course_slug: en-test
title_en: Foundations EN
lang: en
chapters:
  - id: ch01
    title_en: "Chapter 1: Sentential Logic"
    atoms:
      - en-note
""",
        encoding="utf-8",
    )
    (en_dir / "ch01" / "en-note.md").write_text(
        _note(
            {**_base_fm("MK-E20001", "en-note", "Logic"), "title_en": "Basic Connectives"},
            ":::definition{#definition}\nLet $P, Q$ be propositions.\n:::\n\n"
            "::::step[1. d_1(x, y) = (x - y)^2 Is Not a Metric]\n"
            "Test triangle inequality.:sidenote[Use the `mode` slider for $\\sqrt{2}$.]\n"
            "::::\n\n"
            "```geogebra\n"
            'id: "en-lab-demo"\n'
            "appName: geometry\n"
            "caption: 'Demo lab caption'\n"
            "explain:\n"
            "  - text: 'Blue circle locus.'\n"
            "    color: '#2563eb'\n"
            "    tag: 'Circle'\n"
            "  - text: 'Emerald bisector.'\n"
            "    color: '#0d9488'\n"
            "    tag: 'Line'\n"
            "```\n\n"
            "```python\nx = 1\n```\n",
        ),
        encoding="utf-8",
    )
    out_en = tmp_path / "out_en"
    res_en = export_vault_to_tex(en_dir, out_en, mode="full", compile_pdf=True)
    assert res_en.notes_exported == 1
    assert res_en.pdf_path is not None
    master_en = Path(res_en.master_tex_path).read_text(encoding="utf-8")
    assert "xepersian" not in master_en
    en_tex = (out_en / "sections" / "en-note.tex").read_text(encoding="utf-8")
    assert r"\begin{definitionbox}{Definition}" in en_tex
    assert r"d_1(x, y) = (x - y)^2" in en_tex
    assert ":sidenote[" not in en_tex
    assert r"\footnote{" in en_tex
    assert r"\lr{" not in en_tex
    assert r"\begin{latin}" not in en_tex
    assert r"\textcolor[HTML]{2563EB}{$\blacksquare$}" in en_tex
    assert r"\textcolor[HTML]{0D9488}{$\blacksquare$}" in en_tex
    assert r"\begin{visuallabbox}" in en_tex


def test_export_tex_bidi_section_refs_wikilink_math_pane_titles_and_leaks() -> None:
    """Prevent regressions from the full-book pdftotext audit."""
    import subprocess

    from tools.garden.export_tex import _preprocess_umko_markdown_for_latex, _strip_pipeline_tags

    cleaned = _strip_pipeline_tags(
        "ماهیت برهان: غیرسازنده (`is_constructive: false`)؛ فرض `#H1` و `#H2`."
    )
    assert "is_constructive" not in cleaned
    assert "#H1" not in cleaned
    assert "$H_1$" in cleaned and "$H_2$" in cleaned

    md = (
        "---\ntitle_fa: آزمون\nslug: demo\n---\n\n"
        "قضیه [[theorem-r|همبندی زیرمجموعه‌های $\\mathbb{R}$]] و\n\n"
        "::::split\n:::pane[پیش از استراتژی]\n* خط ۱\n:::\n"
        ":::pane[پس از استراتژی]\n* خط ۲\n:::\n::::\n\n"
        "چرا همهٔ K_alphaها فشرده‌اند؟\n"
    )
    _, body = _preprocess_umko_markdown_for_latex(
        md,
        "demo",
        {"theorem-r": "theorem-r"},
        {"theorem-r": "قضیهٔ R"},
        lang="fa",
    )
    assert "[همبندی زیرمجموعه‌های $\\mathbb{R}$](#umko-theorem-r)" in body
    assert "[[" not in body
    assert "**پیش از استراتژی:**" in body
    assert "**پس از استراتژی:**" in body

    if shutil.which("pandoc"):
        repo_root = Path(__file__).resolve().parents[1]
        lua_filter = repo_root / "tools" / "garden" / "filters" / "umko_export.lua"
        res = subprocess.run(
            [
                "pandoc",
                "-f",
                "markdown+tex_math_dollars",
                "-t",
                "latex",
                "--lua-filter",
                str(lua_filter),
                "-M",
                "lang=fa",
            ],
            input="(ولمن، §۳.۳، ص ۱۱۳؛ §§۲.۱–۲.۳؛ بخش §۱.۲۰(ب))",
            text=True,
            capture_output=True,
            check=True,
        )
        assert r"\lr{§۳.۳}" in res.stdout
        assert r"\lr{§§۲.۱--۲.۳}" in res.stdout
        assert r"\lr{§۱.۲۰}(ب)" in res.stdout


def test_export_tex_microlab_and_multipanel_pdf_states(tmp_path: Path) -> None:
    """Ensure microlab fences convert and render multi-panel minipage strips."""
    import json

    from tools.garden.export_tex import _preprocess_umko_markdown_for_latex

    repo_root = Path(__file__).resolve().parents[1]
    manifest_path = repo_root / "frontend" / "src" / "data" / "geogebra-posters.json"
    poster_dir = repo_root / "frontend" / "public" / "lab-posters"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    p1 = poster_dir / "__pytest_panel_1.png"
    p2 = poster_dir / "__pytest_panel_2.png"
    orig_manifest = manifest_path.read_text(encoding="utf-8")
    try:
        poster_dir.mkdir(parents=True, exist_ok=True)
        p1.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 32)
        p2.write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 32)
        manifest["panels:__pytest-ml"] = [
            "/lab-posters/__pytest_panel_1.png",
            "/lab-posters/__pytest_panel_2.png",
        ]
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

        md = """---
title_fa: "آزمایشگاه تست"
---

```microlab
id: "__pytest-ml"
widget: "tromino"
pdfStates:
  - label: "$n = 1$"
    set: { n: 1 }
  - label: "$n = 2$"
    set: { n: 2 }
caption: "تست نوار دوگانه"
```
"""
        _, body = _preprocess_umko_markdown_for_latex(md, "demo-ml", {}, {}, lang="fa")
        assert ".umko-lab" in body
        assert 'panels="' in body
        assert 'panel_labels="$n = 1$|$n = 2$"' in body

        if shutil.which("pandoc"):
            lua_filter = repo_root / "tools" / "garden" / "filters" / "umko_export.lua"
            res = subprocess.run(
                [
                    "pandoc",
                    "-f",
                    "markdown+tex_math_dollars+fenced_divs",
                    "-t",
                    "latex",
                    "--lua-filter",
                    str(lua_filter),
                    "-M",
                    "lang=fa",
                ],
                input=body,
                text=True,
                capture_output=True,
                check=True,
            )
            assert r"\begin{visuallabbox}" in res.stdout
            assert r"\begin{minipage}[t]{0.475\linewidth}" in res.stdout
            assert "(الف)" in res.stdout
            assert "(ب)" in res.stdout
    finally:
        manifest_path.write_text(orig_manifest, encoding="utf-8")
        p1.unlink(missing_ok=True)
        p2.unlink(missing_ok=True)

