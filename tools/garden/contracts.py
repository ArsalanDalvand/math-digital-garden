"""Single-source-of-truth UMKO v1.1/v1.2 schema contracts and 6 normalized DAG definitions."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA_PATH = REPO_ROOT / "schema" / "knowledge-schema.json"

CROCKFORD_BASE32_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

UID_RE = re.compile(r"^MK-[0-9A-HJKMNP-TV-Z]{6}$")
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MSC_RE = re.compile(r"^\d{2}[A-Z-][0-9X]{2}$")
LOKF_AUTHOR_RE = re.compile(r"^(human|process|org):[a-z0-9._/-]+$", re.I)
FORBIDDEN_FILENAME_CHARS_RE = re.compile(r'[:/\\*?"<>|#^[\]]')

VALID_BLOOM_COGNITIVE = frozenset(
    {"remember", "understand", "apply", "analyze", "evaluate", "create"}
)
VALID_BLOOM_KNOWLEDGE = frozenset({"factual", "conceptual", "procedural", "metacognitive"})
VALID_PROOF_METHODS = frozenset(
    {
        "direct",
        "contradiction",
        "contrapositive",
        "induction",
        "strong_induction",
        "infinite_descent",
        "extremal",
        "invariance",
        "pigeonhole",
        "bijective",
        "double_counting",
        "probabilistic",
        "generating_function",
        "analytic",
        "geometric",
        "algebraic",
        "topological",
    }
)
VALID_ANSWER_TYPES = frozenset({"proof", "find_and_prove", "short_answer", "calculation", "mcq"})
VALID_GGB_APPS = frozenset(
    {"graphing", "geometry", "3d", "classic", "suite", "scientific", "notes", "evaluator"}
)
VALID_VISUAL_ENGINES = frozenset({"mafs", "jsxgraph", "geogebra", "mathplot", "microlab", "canvas"})
VALID_KERNEL_LANGS = frozenset({"python", "sage", "julia", "lean4", "isabelle"})
VALID_VALUE_TYPES = frozenset({"boolean", "numeric", "cardinal", "parametric"})
VALID_FOUNDATIONAL_CONTEXTS = frozenset(
    {"ZFC", "ZF", "constructive", "finite_dim", "choice_dependent"}
)
VALID_CE_ROLES = frozenset({"pivotal_bridging", "pathology"})
VALID_VERIFICATION_TIERS = frozenset(
    {"L0_schema", "L1_cas_checked", "L2_osverify_passed", "L3_lean_kernel", "L4_human_audited"}
)
VALID_FORMAL_SYSTEMS = frozenset({"lean4", "isabelle", "rocq"})
VALID_FORMAL_STATUSES = frozenset({"none", "recorded", "checked", "reviewed", "mathlibok"})
VALID_ALIGNMENT_FIDELITY = frozenset({"exact", "stronger", "weaker", "partial"})

CONV_ALLOWED_VALUES: dict[str, frozenset[str]] = {
    "conv_nat": frozenset({"includes_zero", "positive_only"}),
    "conv_ring": frozenset({"unital", "rng_general"}),
    "conv_compact": frozenset({"open_cover_only", "compact_hausdorff"}),
    "conv_quasicompact": frozenset({"bourbaki_non_hausdorff", "unused"}),
    "conv_matrix_action": frozenset({"left_column", "right_row"}),
    "conv_composition_order": frozenset({"right_to_left", "left_to_right"}),
    "conv_diagram_commutativity": frozenset({"strict", "up_to_iso", "homotopy"}),
}

CANONICAL_ANCHORS_BY_KIND: dict[str, str] = {
    "concept": "definition",
    "property": "property",
    "assertion": "statement",
    "axiom": "axiom",
    "problem": "problem",
    "algorithm": "algorithm",
    "counterexample": "counterexample",
    "pitfall": "pitfall",
}

# Report #6 Critical Fix: 6 Direction-Normalized DAG Subgraphs covering all 12 Strict DAG relations.
# Each entry maps relation_key -> reverse_direction (True means edge u->v is normalized to v->u).
NORMALIZED_DAG_SUBGRAPHS: dict[str, dict[str, bool]] = {
    # SG1: Proof acyclicity — reverse `rel_proves` (proof->assertion becomes assertion->proof)
    # so circular proofs (proofA->thmA & uses thmB; proofB->thmB & uses thmA) form a cycle!
    "SG1_proof_acyclicity": {
        "rel_depends_proof": False,
        "rel_proves": True,
    },
    # SG2: Signature, definition, and theory import dependencies (all same direction)
    "SG2_sig_def_theory": {
        "rel_depends_sig": False,
        "rel_depends_def": False,
        "rel_imports_theory": False,
    },
    # SG3: Structure hierarchy — reverse `rel_generalizes` (general->special => special->general)
    # so it aligns with `rel_extends` and `rel_has_field` without creating false 2-node cycles!
    "SG3_structure_hierarchy": {
        "rel_extends": False,
        "rel_has_field": False,
        "rel_generalizes": True,
    },
    # SG4: Pedagogical prerequisite DAG
    "SG4_pedagogical_prereq": {
        "rel_requires": False,
    },
    # SG5a: Composition — reverse `rel_is_part_of` (child->container => container->child)
    # so it aligns with AST `transcludes` (container->child)!
    "SG5a_composition": {
        "transcludes": False,
        "rel_is_part_of": True,
    },
    # SG5b: Tombstone versioning chain (`superseded_by` checked independently)
    "SG5b_versioning": {
        "superseded_by": False,
    },
}

DEFAULT_WAVE_BY_KIND: dict[str, int] = {
    "theory": 1,
    "axiom": 1,
    "symbol": 1,
    "concept": 1,
    "property": 1,
    "assertion": 2,
    "proof": 3,
    "counterexample": 3,
    "pitfall": 3,
    "example": 4,
    "visual_lab": 4,
    "algorithm": 4,
    "code_kernel": 4,
    "problem": 5,
    "hint_ladder": 5,
    "solution": 5,
    "technique": 5,
    "problem_archetype": 5,
    "comparison": 5,
    "remark": 5,
    "collection": 6,
}

TEMPLATE_FILE_MAP: dict[str, str] = {
    "BP-01": "01-Core/BP-01 مفهوم و ساختار (concept).md",
    "BP-02": "01-Core/BP-02 ویژگی و ناوردا (property).md",
    "BP-03": "01-Core/BP-03 گزاره ثابت‌شده (assertion-proven).md",
    "BP-04": "01-Core/BP-04 اثبات مستقل (proof).md",
    "BP-05": "01-Core/BP-05 مثال (example).md",
    "BP-06": "01-Core/BP-06 مثال نقض (counterexample).md",
    "BP-07": "01-Core/BP-07 مسئله تشریحی و المپیادی (problem-open).md",
    "BP-08": "01-Core/BP-08 تست چهارگزینه‌ای کنکور ارشد و ۷۰۷ (problem-mcq).md",
    "BP-09": "01-Core/BP-09 راه‌حل کامل و اکتشافی (solution-full).md",
    "BP-10": "01-Core/BP-10 شگرد تستی سریع (solution-shortcut).md",
    "BP-11": "01-Core/BP-11 نردبان راهنمایی سقراطی (hint-ladder).md",
    "BP-12": "01-Core/BP-12 تکنیک و شگرد حل (technique).md",
    "BP-13": "01-Core/BP-13 تیپ مسئله (problem-archetype).md",
    "BP-14": "01-Core/BP-14 دام آموزشی و کج‌فهمی (pitfall).md",
    "BP-15": "01-Core/BP-15 آزمایشگاه تعاملی بصری (visual-lab).md",
    "BP-16": "01-Core/BP-16 مجموعه خطی، درسنامه، برگه تمرین (collection-linear).md",
    "BP-17": "01-Core/BP-17 نقشه مسیر و صفحه کانونی (collection-hub).md",
    "BP-18": "02-Support/BP-18 حدس باز یا ابطال‌شده (assertion-conjecture).md",
    "BP-19": "02-Support/BP-19 نظریه و چارچوب بنیادین (theory).md",
    "BP-20": "02-Support/BP-20 اصل موضوعه (axiom).md",
    "BP-21": "02-Support/BP-21 نماد و قرارداد (symbol).md",
    "BP-22": "02-Support/BP-22 الگوریتم (algorithm).md",
    "BP-23": "02-Support/BP-23 هسته کد و گواه محاسباتی (code-kernel).md",
    "BP-24": "02-Support/BP-24 تحلیل مقایسه‌ای (comparison).md",
    "BP-25": "02-Support/BP-25 یادداشت تفسیری آزاد (remark).md",
    "BP-26": "01-Core/BP-26 برگه جمع‌بندی و آمادگی فوری امتحان (collection-cheatsheet).md",
    "SC-01": "03-Scaffolding/SC-01 نوت‌بوک اجرایی ژوپیتر (code-kernel).ipynb",
    "SC-02": "03-Scaffolding/SC-02 مانیفست کلان دوره (course).yaml",
    "SC-03": "03-Scaffolding/SC-03 مانیفست استخراج اتمیک (manifest).yaml",
    "SC-04": "03-Scaffolding/SC-04 نقشه راه کلان دوره (00-MOC).md",
    "SC-05": "03-Scaffolding/SC-05 سند فاز صفر قرارداد نمادگذاری (phase-0).md",
}

EXCLUDED_TOP_DIRS = frozenset(
    {
        "_raw",
        "_pipeline",
        "_drafts",
        "_templates",
        ".git",
        ".obsidian",
        ".garden-cache",
        "node_modules",
    }
)


@lru_cache(maxsize=1)
def load_schema() -> dict[str, Any]:
    return json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))


def valid_kinds() -> set[str]:
    return set(load_schema()["kinds"].keys())


def valid_subtypes_for_kind(kind: str) -> set[str]:
    return set(load_schema()["kindSubtypes"].get(kind, []))


def valid_tracks() -> set[str]:
    return set(load_schema()["tracks"].keys())


def valid_levels() -> set[str]:
    return set(load_schema()["levels"].keys())


def valid_statuses() -> set[str]:
    return set(load_schema()["statuses"].keys())


def valid_relations() -> set[str]:
    return set(load_schema()["relations"].keys())


def is_excluded_path(rel_path: Path) -> bool:
    """Return True if path lives inside an excluded `_`- or `.`-prefixed dir/file."""
    parts = rel_path.parts
    for part in parts[:-1]:
        if part.startswith("_") or part.startswith("."):
            return True
    name = parts[-1] if parts else ""
    if name == "_order.yaml":
        return False
    return name.startswith("_") or name.startswith(".")
