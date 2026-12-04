"""Python Cross-File Graph, Schema, DAG, Notebook & Python-AST Linter (`garden lint`)."""

from __future__ import annotations

import ast
import json
import re
import subprocess
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from tools.garden.contracts import (
    CONV_ALLOWED_VALUES,
    FORBIDDEN_FILENAME_CHARS_RE,
    LOKF_AUTHOR_RE,
    MSC_RE,
    NORMALIZED_DAG_SUBGRAPHS,
    SLUG_RE,
    UID_RE,
    VALID_ALIGNMENT_FIDELITY,
    VALID_ANSWER_TYPES,
    VALID_BLOOM_COGNITIVE,
    VALID_BLOOM_KNOWLEDGE,
    VALID_CE_ROLES,
    VALID_FORMAL_STATUSES,
    VALID_FORMAL_SYSTEMS,
    VALID_FOUNDATIONAL_CONTEXTS,
    VALID_GGB_APPS,
    VALID_KERNEL_LANGS,
    VALID_PROOF_METHODS,
    VALID_VALUE_TYPES,
    VALID_VERIFICATION_TIERS,
    VALID_VISUAL_ENGINES,
    valid_kinds,
    valid_levels,
    valid_relations,
    valid_statuses,
    valid_subtypes_for_kind,
    valid_tracks,
)

DOC_LINTER_MJS = Path(__file__).resolve().parent / "doc_linter.mjs"
_MEDIA_EXT_RE = re.compile(
    r"\.(pdf|mp3|wav|ogg|m4a|mp4|webm|ogv|canvas|excalidraw|png|jpe?g|gif|webp|svg|ggb|json)$",
    re.I,
)
_INTERNAL_PATH_RE = re.compile(
    r"(?:^|/)(?:_raw|_pipeline|_drafts|_templates)(?:/|$)|phase-0\.md", re.I
)


@dataclass
class LintIssue:
    file: str
    rule: str
    severity: str  # "error" | "warning"
    message: str
    line: int = 1


@dataclass
class LintReport:
    root_dir: str
    files_scanned: int
    fixed_files: int = 0
    issues: list[LintIssue] = field(default_factory=list)
    ast_index: dict[str, Any] = field(default_factory=dict)

    @property
    def error_count(self) -> int:
        return sum(1 for i in self.issues if i.severity == "error")

    @property
    def warning_count(self) -> int:
        return sum(1 for i in self.issues if i.severity == "warning")

    def to_dict(self) -> dict[str, Any]:
        return {
            "rootDir": self.root_dir,
            "filesScanned": self.files_scanned,
            "fixedFiles": self.fixed_files,
            "errors": self.error_count,
            "warnings": self.warning_count,
            "issues": [
                {
                    "file": i.file,
                    "rule": i.rule,
                    "severity": i.severity,
                    "line": i.line,
                    "message": i.message,
                }
                for i in self.issues
            ],
        }


def _norm_key(value: str) -> str:
    return unicodedata.normalize("NFC", value.strip()).lower()


def _extract_wiki_slug(raw: Any) -> str:
    """Extract canonical slug from pure v2.0 string, structured edge dict, or legacy [[slug]]."""
    if isinstance(raw, dict):
        raw = raw.get("slug", "")
    s = str(raw or "").strip()
    if s.startswith("[[") and s.endswith("]]"):
        s = s[2:-2]
    s = s.split("|", 1)[0].split("#", 1)[0].strip()
    if s.endswith(".md"):
        s = s[:-3]
    return s


def find_directed_cycles(edges: list[tuple[str, str]]) -> list[list[str]]:
    """Deterministic 3-color DFS cycle finder returning canonical cycle node paths."""
    adj: dict[str, list[str]] = {}
    nodes: set[str] = set()
    for u, v in edges:
        if u == v:
            return [[u, u]]
        adj.setdefault(u, []).append(v)
        nodes.add(u)
        nodes.add(v)
    for u in adj:
        adj[u] = sorted(set(adj[u]))

    state: dict[str, int] = {}  # 0=unvisited, 1=visiting, 2=done
    stack: list[str] = []
    cycles: list[list[str]] = []

    def dfs(u: str) -> None:
        state[u] = 1
        stack.append(u)
        for v in adj.get(u, ()):
            st = state.get(v, 0)
            if st == 1:
                idx = stack.index(v)
                cycles.append(stack[idx:] + [v])
            elif st == 0:
                dfs(v)
        stack.pop()
        state[u] = 2

    for n in sorted(nodes):
        if state.get(n, 0) == 0:
            dfs(n)
    return cycles


def check_six_normalized_dags(
    typed_edges: list[tuple[str, str, str]],
) -> list[tuple[str, list[str]]]:
    """
    Validate all 12 Strict DAG constraints across the 6 direction-normalized subgraphs (Report #6).
    `typed_edges` contains `(source_slug, relation_key, target_slug)`.
    Returns list of `(subgraph_name, cycle_path)` violations.
    """
    violations: list[tuple[str, list[str]]] = []
    for sg_name, rel_directions in NORMALIZED_DAG_SUBGRAPHS.items():
        norm_edges: list[tuple[str, str]] = []
        for src, rel, tgt in typed_edges:
            if rel not in rel_directions:
                continue
            reverse = rel_directions[rel]
            norm_edges.append((tgt, src) if reverse else (src, tgt))
        for cycle in find_directed_cycles(norm_edges):
            violations.append((sg_name, cycle))
    return violations


def run_node_doc_linter(
    vault_dir: Path,
    *,
    fix: bool = False,
    include_templates: bool = False,
    skip_style: bool = False,
    cache_out: Path | None = None,
) -> dict[str, Any]:
    cmd = ["node", str(DOC_LINTER_MJS), str(vault_dir)]
    if fix:
        cmd.append("--fix")
    if include_templates:
        cmd.append("--include-templates")
    if skip_style:
        cmd.append("--skip-style")
    if cache_out is not None:
        cmd.extend(["--cache-out", str(cache_out)])

    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(
            f"Node doc_linter.mjs failed (exit {proc.returncode}):\n{proc.stderr or proc.stdout}"
        )
    return json.loads(proc.stdout)


def _validate_frontmatter_schema(
    rel_path: str,
    fm: dict[str, Any],
    issues: list[LintIssue],
    *,
    is_template: bool,
) -> None:
    if is_template:
        return
    if not fm:
        return

    kinds = valid_kinds()
    tracks_allowed = valid_tracks()
    levels_allowed = valid_levels()
    statuses_allowed = valid_statuses()
    relations_allowed = valid_relations()

    uid = fm.get("uid")
    if not isinstance(uid, str) or not UID_RE.match(uid):
        issues.append(LintIssue(rel_path, "SCH-001", "error", f"Invalid or missing uid: {uid!r}"))

    kind = fm.get("kind")
    if not isinstance(kind, str) or kind not in kinds:
        issues.append(LintIssue(rel_path, "SCH-002", "error", f"Invalid or missing kind: {kind!r}"))
    else:
        subtype = fm.get("subtype")
        allowed_sub = valid_subtypes_for_kind(kind)
        if not isinstance(subtype, str) or subtype not in allowed_sub:
            issues.append(
                LintIssue(
                    rel_path,
                    "SCH-003",
                    "error",
                    f"Invalid subtype {subtype!r} for kind {kind!r} "
                    f"(allowed: {sorted(allowed_sub)})",
                )
            )

    slug = fm.get("slug")
    if not isinstance(slug, str) or not SLUG_RE.match(slug):
        issues.append(LintIssue(rel_path, "SCH-004", "error", f"Invalid or missing slug: {slug!r}"))

    status = fm.get("status")
    if not isinstance(status, str) or status not in statuses_allowed:
        issues.append(
            LintIssue(rel_path, "SCH-005", "error", f"Invalid or missing status: {status!r}")
        )
    elif status == "deprecated" and not fm.get("superseded_by"):
        issues.append(
            LintIssue(
                rel_path,
                "SCH-006",
                "error",
                "status='deprecated' requires 'superseded_by' (Tombstone policy)",
            )
        )

    if not fm.get("title_fa"):
        issues.append(LintIssue(rel_path, "SCH-007", "error", "Missing required title_fa"))
    if not fm.get("title_en"):
        issues.append(LintIssue(rel_path, "SCH-008", "warning", "Missing title_en"))

    if kind != "remark" and not fm.get("slogan_fa"):
        issues.append(LintIssue(rel_path, "SCH-009", "error", "Missing required slogan_fa"))

    msc = fm.get("msc_primary")
    if kind != "remark" and (not isinstance(msc, str) or not MSC_RE.match(msc)):
        issues.append(
            LintIssue(rel_path, "SCH-010", "error", f"Invalid or missing msc_primary: {msc!r}")
        )

    tracks = fm.get("tracks")
    if not isinstance(tracks, list) or not tracks:
        issues.append(LintIssue(rel_path, "SCH-011", "error", "tracks must be a non-empty list"))
    else:
        bad_tracks = [t for t in tracks if t not in tracks_allowed]
        if bad_tracks:
            issues.append(
                LintIssue(rel_path, "SCH-011", "error", f"Unknown tracks values: {bad_tracks}")
            )

    level = fm.get("level")
    if not isinstance(level, str) or level not in levels_allowed:
        issues.append(
            LintIssue(rel_path, "SCH-012", "error", f"Invalid or missing level: {level!r}")
        )

    bc = fm.get("bloom_cognitive")
    if not isinstance(bc, str) or bc not in VALID_BLOOM_COGNITIVE:
        issues.append(LintIssue(rel_path, "SCH-013", "error", f"Invalid bloom_cognitive: {bc!r}"))

    bk = fm.get("bloom_knowledge")
    if not isinstance(bk, str) or bk not in VALID_BLOOM_KNOWLEDGE:
        issues.append(LintIssue(rel_path, "SCH-014", "error", f"Invalid bloom_knowledge: {bk!r}"))

    authors = fm.get("authors")
    if not isinstance(authors, list) or not authors:
        issues.append(LintIssue(rel_path, "SCH-015", "error", "authors must be a non-empty list"))
    else:
        for a in authors:
            if not isinstance(a, str) or not LOKF_AUTHOR_RE.match(a):
                issues.append(
                    LintIssue(
                        rel_path,
                        "SCH-015",
                        "error",
                        f"Author {a!r} must use LOKF format (human:... | process:... | org:...)",
                    )
                )

    # Kind-specific & v1.2 governance fields
    if kind == "proof":
        pm = fm.get("proof_methods")
        if not isinstance(pm, list) or not pm or any(m not in VALID_PROOF_METHODS for m in pm):
            issues.append(
                LintIssue(rel_path, "SCH-016", "error", f"Invalid proof_methods for proof: {pm!r}")
            )

    if "answer_type" in fm and fm["answer_type"] not in VALID_ANSWER_TYPES:
        issues.append(
            LintIssue(rel_path, "SCH-017", "error", f"Invalid answer_type: {fm['answer_type']!r}")
        )
    if "ggb_app" in fm and fm["ggb_app"] not in VALID_GGB_APPS:
        issues.append(
            LintIssue(rel_path, "SCH-018", "error", f"Invalid ggb_app: {fm['ggb_app']!r}")
        )
    if "visual_engine" in fm and fm["visual_engine"] not in VALID_VISUAL_ENGINES:
        issues.append(
            LintIssue(
                rel_path, "SCH-019", "error", f"Invalid visual_engine: {fm['visual_engine']!r}"
            )
        )
    if "kernel_lang" in fm and fm["kernel_lang"] not in VALID_KERNEL_LANGS:
        issues.append(
            LintIssue(rel_path, "SCH-020", "error", f"Invalid kernel_lang: {fm['kernel_lang']!r}")
        )
    if "value_type" in fm and fm["value_type"] not in VALID_VALUE_TYPES:
        issues.append(
            LintIssue(rel_path, "SCH-021", "error", f"Invalid value_type: {fm['value_type']!r}")
        )
    if (
        "foundational_context" in fm
        and fm["foundational_context"] not in VALID_FOUNDATIONAL_CONTEXTS
    ):
        issues.append(
            LintIssue(
                rel_path,
                "SCH-022",
                "error",
                f"Invalid foundational_context: {fm['foundational_context']!r}",
            )
        )
    if "ce_role" in fm and fm["ce_role"] not in VALID_CE_ROLES:
        issues.append(
            LintIssue(rel_path, "SCH-023", "error", f"Invalid ce_role: {fm['ce_role']!r}")
        )
    if "verification_tier" in fm and fm["verification_tier"] not in VALID_VERIFICATION_TIERS:
        issues.append(
            LintIssue(
                rel_path,
                "SCH-024",
                "error",
                f"Invalid verification_tier: {fm['verification_tier']!r}",
            )
        )
    if "formal_system" in fm and fm["formal_system"] not in VALID_FORMAL_SYSTEMS:
        issues.append(
            LintIssue(
                rel_path, "SCH-025", "error", f"Invalid formal_system: {fm['formal_system']!r}"
            )
        )
    if "formal_status" in fm and fm["formal_status"] not in VALID_FORMAL_STATUSES:
        issues.append(
            LintIssue(
                rel_path, "SCH-026", "error", f"Invalid formal_status: {fm['formal_status']!r}"
            )
        )
    if "alignment_fidelity" in fm and fm["alignment_fidelity"] not in VALID_ALIGNMENT_FIDELITY:
        issues.append(
            LintIssue(
                rel_path,
                "SCH-027",
                "error",
                f"Invalid alignment_fidelity: {fm['alignment_fidelity']!r}",
            )
        )

    for conv_key, allowed_vals in CONV_ALLOWED_VALUES.items():
        if conv_key in fm and fm[conv_key] not in allowed_vals:
            issues.append(
                LintIssue(
                    rel_path,
                    "SCH-028",
                    "error",
                    f"Invalid {conv_key}={fm[conv_key]!r} (allowed: {sorted(allowed_vals)})",
                )
            )

    # Check rel_* keys & English slug targets (v2.0 pure slug/dict & legacy [[slug]])
    is_v2 = str(fm.get("schema_version") or "").startswith("2.")
    for k, v in fm.items():
        if not isinstance(k, str) or not k.startswith("rel_"):
            continue
        if k == "rel_specializes":
            issues.append(
                LintIssue(
                    rel_path,
                    "REL-001",
                    "error",
                    "Deprecated 'rel_specializes' used; use canonical "
                    "'rel_generalizes' on the more general node",
                )
            )
        elif k not in relations_allowed:
            issues.append(LintIssue(rel_path, "REL-002", "error", f"Unknown relation key {k!r}"))

        if not isinstance(v, list):
            issues.append(
                LintIssue(rel_path, "REL-003", "error", f"Relation {k!r} must be a YAML list")
            )
            continue
        for raw_tgt in v:
            if is_v2 and isinstance(raw_tgt, str) and raw_tgt.strip().startswith("[["):
                issues.append(
                    LintIssue(
                        rel_path,
                        "REL-005",
                        "warning",
                        f"UMKO v2.0 YAML relation {k!r} should use pure slug without [[...]]: "
                        f"{raw_tgt!r}",
                    )
                )
            tgt = _extract_wiki_slug(raw_tgt)
            if not tgt or not SLUG_RE.match(tgt):
                issues.append(
                    LintIssue(
                        rel_path,
                        "REL-004",
                        "error",
                        f"YAML relation {k!r} target {raw_tgt!r} must be an English "
                        'canonical slug (e.g. "group" or {slug: "group", strength: "soft"})',
                    )
                )


def _check_python_blocks(
    rel_path: str, blocks: list[dict[str, Any]], issues: list[LintIssue]
) -> None:
    """Safe static syntax validation via ast.parse (never executes untrusted code)."""
    for blk in blocks:
        code = blk.get("code", "")
        line = int(blk.get("line", 1))
        if not code.strip():
            continue
        try:
            ast.parse(code)
        except SyntaxError as exc:
            issues.append(
                LintIssue(
                    rel_path,
                    "PY-001",
                    "error",
                    f"Python syntax error in runnable/notebook block: "
                    f"{exc.msg} (offset line {exc.lineno})",
                    line=line,
                )
            )


def _check_transclusion_depth(
    transclusion_adj: dict[str, list[str]],
    slug_to_file: dict[str, str],
    issues: list[LintIssue],
    *,
    max_depth: int = 3,
) -> None:
    def longest_chain(node: str, visiting: set[str]) -> int:
        best = 0
        for nxt in transclusion_adj.get(node, ()):
            if nxt in visiting:
                continue
            visiting.add(nxt)
            best = max(best, 1 + longest_chain(nxt, visiting))
            visiting.remove(nxt)
        return best

    for src in sorted(transclusion_adj):
        depth = longest_chain(src, {src})
        if depth > max_depth:
            issues.append(
                LintIssue(
                    slug_to_file.get(src, src),
                    "TRN-001",
                    "error",
                    f"Transclusion nesting depth is {depth} (max allowed is {max_depth})",
                )
            )


def lint_vault(
    vault_dir: Path,
    *,
    fix: bool = False,
    include_templates: bool = False,
    skip_style: bool = False,
    strict_links: bool = True,
    uid_registry_path: Path | None = None,
    use_cache: bool = True,
) -> LintReport:
    """Run full Dual-Engine (Node AST + Python Cross-File Graph) validation on a vault."""
    root = vault_dir.resolve()
    cache_path = (root / ".garden-cache" / "ast-index.json") if use_cache else None
    node_data = run_node_doc_linter(
        root,
        fix=fix,
        include_templates=include_templates,
        skip_style=skip_style,
        cache_out=cache_path,
    )

    files_map: dict[str, Any] = node_data.get("files", {})
    issues: list[LintIssue] = []

    # 1. Collect per-file issues from Node AST engine + schema & Python blocks
    uid_to_files: dict[str, list[str]] = {}
    slug_to_files: dict[str, list[str]] = {}
    basename_to_files: dict[str, list[str]] = {}
    lookup_index: dict[str, set[str]] = {}
    slug_to_fm: dict[str, dict[str, Any]] = {}
    slug_to_file: dict[str, str] = {}
    slug_to_blocks: dict[str, set[str]] = {}

    for rel_path, rec in files_map.items():
        is_template = rel_path.startswith("Templates/") or rel_path.startswith("Templates\\")
        p = Path(rel_path)

        # Filename & folder depth checks
        if not is_template:
            if FORBIDDEN_FILENAME_CHARS_RE.search(p.stem):
                issues.append(
                    LintIssue(
                        rel_path, "NAM-001", "error", f"Forbidden character in filename: {p.name!r}"
                    )
                )
            if len(p.parts) - 1 > 3:
                issues.append(
                    LintIssue(
                        rel_path,
                        "PKG-001",
                        "warning",
                        f"Folder nesting depth is {len(p.parts) - 1} (max recommended is 3)",
                    )
                )

        # Copy Node issues
        for raw_iss in rec.get("issues", []):
            issues.append(
                LintIssue(
                    file=rel_path,
                    rule=raw_iss.get("rule", "DOC-000"),
                    severity=raw_iss.get("severity", "error"),
                    message=raw_iss.get("message", ""),
                    line=int(raw_iss.get("line", 1)),
                )
            )

        # Notebook nbformat & pre-executed outputs check
        if rec.get("isNotebook") and not is_template:
            if (rec.get("nbformat") or 0) < 4:
                issues.append(
                    LintIssue(rel_path, "NB-002", "error", "Notebook nbformat must be >= 4")
                )
            code_cells = rec.get("codeCells", [])
            if code_cells and not any(c.get("hasOutputs") for c in code_cells):
                issues.append(
                    LintIssue(
                        rel_path,
                        "NB-004",
                        "warning",
                        "Notebook has no pre-executed code cell outputs "
                        "(run jupyter nbconvert --execute before publishing)",
                    )
                )

        # Python AST validation on `python runnable` & `.ipynb` cells
        _check_python_blocks(rel_path, rec.get("pythonRunnableBlocks", []), issues)

        fm = rec.get("frontmatter") or {}
        _validate_frontmatter_schema(rel_path, fm, issues, is_template=is_template)

        if is_template:
            continue

        uid = fm.get("uid")
        slug = fm.get("slug") or _norm_key(p.stem)
        stem_key = _norm_key(p.stem)

        if isinstance(uid, str) and uid:
            uid_to_files.setdefault(uid, []).append(rel_path)
            lookup_index.setdefault(_norm_key(uid), set()).add(slug)
        if isinstance(slug, str) and slug:
            slug_to_files.setdefault(slug, []).append(rel_path)
            slug_to_fm[slug] = fm
            slug_to_file[slug] = rel_path
            slug_to_blocks[slug] = set(rec.get("blockIds") or [])
            lookup_index.setdefault(_norm_key(slug), set()).add(slug)
        basename_to_files.setdefault(stem_key, []).append(rel_path)
        lookup_index.setdefault(stem_key, set()).add(slug)

        for field_name in ("title_fa", "title_en"):
            val = fm.get(field_name)
            if isinstance(val, str) and val.strip():
                lookup_index.setdefault(_norm_key(val), set()).add(slug)
        for alias in fm.get("aliases") or []:
            if isinstance(alias, str) and alias.strip():
                lookup_index.setdefault(_norm_key(alias), set()).add(slug)

    # 2. Global Uniqueness Checks (`uid`, `slug`, filename, assets)
    for uid, paths in uid_to_files.items():
        if len(paths) > 1:
            issues.append(
                LintIssue(paths[0], "UNQ-001", "error", f"Duplicate uid {uid!r} in: {paths}")
            )
    for slug, paths in slug_to_files.items():
        if len(paths) > 1:
            issues.append(
                LintIssue(paths[0], "UNQ-002", "error", f"Duplicate slug {slug!r} in: {paths}")
            )
    for bname, paths in basename_to_files.items():
        if len(paths) > 1:
            issues.append(
                LintIssue(
                    paths[0], "UNQ-003", "error", f"Duplicate global filename {bname!r} in: {paths}"
                )
            )

    # Check assets/ for forbidden `Pasted image` names
    assets_dir = root / "assets"
    if assets_dir.is_dir():
        seen_assets: dict[str, str] = {}
        for ap in sorted(assets_dir.rglob("*")):
            if not ap.is_file():
                continue
            rel_a = str(ap.relative_to(root))
            if ap.name.lower().startswith("pasted image"):
                issues.append(
                    LintIssue(
                        rel_a,
                        "AST-001",
                        "error",
                        f"Forbidden Obsidian default asset name: {ap.name!r}",
                    )
                )
            aname = ap.name.lower()
            if aname in seen_assets:
                issues.append(
                    LintIssue(
                        rel_a,
                        "AST-002",
                        "error",
                        f"Duplicate asset filename {ap.name!r} (also at {seen_assets[aname]})",
                    )
                )
            seen_assets[aname] = rel_a

    # Optional uid-registry.json verification
    reg_path = uid_registry_path or (root / "_pipeline" / "uid-registry.json")
    if reg_path.is_file():
        try:
            reg = json.loads(reg_path.read_text(encoding="utf-8"))
            uids_map = reg.get("uids", {}) if isinstance(reg, dict) else {}
            for uid, paths in uid_to_files.items():
                if uid in uids_map:
                    expected_slug = uids_map[uid]
                    actual_slug = (files_map[paths[0]].get("frontmatter") or {}).get("slug")
                    if expected_slug and actual_slug and expected_slug != actual_slug:
                        issues.append(
                            LintIssue(
                                paths[0],
                                "REG-001",
                                "error",
                                f"uid {uid!r} mapped to {expected_slug!r} in uid-registry.json "
                                f"but note has slug {actual_slug!r}",
                            )
                        )
        except Exception as exc:
            issues.append(
                LintIssue(str(reg_path), "REG-002", "error", f"Invalid uid-registry.json: {exc}")
            )

    # 3. Collect all typed graph edges & check links / definitional divergence / transclusion depth
    all_typed_edges: list[tuple[str, str, str]] = []
    transclusion_adj: dict[str, list[str]] = {}

    def resolve_target(raw_target: str) -> str | None:
        if not raw_target:
            return None
        key = _norm_key(raw_target)
        matches = lookup_index.get(key)
        if not matches:
            return None
        if len(matches) == 1:
            return next(iter(matches))
        # Exact slug match wins over ambiguous alias
        if raw_target in slug_to_fm:
            return raw_target
        return None

    # Build theory conv_* lookup
    theory_convs: dict[str, dict[str, str]] = {}
    for slug, fm in slug_to_fm.items():
        if fm.get("kind") == "theory":
            convs = {
                k: str(v) for k, v in fm.items() if k in CONV_ALLOWED_VALUES and isinstance(v, str)
            }
            if convs:
                theory_convs[slug] = convs

    for rel_path, rec in files_map.items():
        if rel_path.startswith("Templates/") or rel_path.startswith("Templates\\"):
            continue
        fm = rec.get("frontmatter") or {}
        src_slug = fm.get("slug") or _norm_key(Path(rel_path).stem)

        # Frontmatter rel_* + superseded_by
        for k, v in fm.items():
            if k == "superseded_by" and v:
                tgt = _extract_wiki_slug(v)
                if tgt:
                    all_typed_edges.append((src_slug, "superseded_by", tgt))
            elif isinstance(k, str) and k.startswith("rel_") and isinstance(v, list):
                for raw_tgt in v:
                    tgt = _extract_wiki_slug(raw_tgt)
                    if not tgt:
                        continue
                    all_typed_edges.append((src_slug, k, tgt))
                    # Layer 2 Gate: forbid rel_depends_sig targeting is_disambiguation_hub: true
                    if k == "rel_depends_sig":
                        tgt_fm = slug_to_fm.get(tgt)
                        if tgt_fm and tgt_fm.get("is_disambiguation_hub") is True:
                            issues.append(
                                LintIssue(
                                    rel_path,
                                    "DEF-001",
                                    "error",
                                    f"rel_depends_sig cannot target disambiguation hub {tgt!r}; "
                                    "pin to an unambiguous Layer-1 definition node",
                                )
                            )

        # Body wikilinks & transclusions
        src_theory = _extract_wiki_slug(fm.get("theory_scope", ""))
        src_convs = theory_convs.get(src_theory, {})

        for link in rec.get("wikilinks", []) + rec.get("transclusions", []):
            raw_t = link.get("target", "")
            anchor = link.get("anchor", "")
            is_embed = bool(link.get("isEmbed"))
            line = int(link.get("line", 1))

            if _INTERNAL_PATH_RE.search(raw_t):
                issues.append(
                    LintIssue(
                        rel_path,
                        "LNK-001",
                        "error",
                        f"Forbidden link to internal/excluded pipeline path: [[{raw_t}]]",
                        line=line,
                    )
                )
                continue

            if is_embed and _MEDIA_EXT_RE.search(raw_t):
                continue

            # Self-note anchor link [[#heading]] or [[#^block]]
            if not raw_t and anchor:
                if anchor.startswith("^"):
                    bid = anchor[1:]
                    if bid not in slug_to_blocks.get(src_slug, set()):
                        issues.append(
                            LintIssue(
                                rel_path,
                                "LNK-003",
                                "error",
                                f"Broken self-note block anchor: [[#{anchor}]]",
                                line=line,
                            )
                        )
                continue

            resolved = resolve_target(raw_t)
            if resolved is None:
                if strict_links and raw_t and not raw_t.startswith("http"):
                    issues.append(
                        LintIssue(
                            rel_path,
                            "LNK-002",
                            "warning",
                            f"Unresolved wikilink target: [[{raw_t}]]",
                            line=line,
                        )
                    )
                continue

            if anchor:
                bid = anchor[1:] if anchor.startswith("^") else anchor
                known_blocks = slug_to_blocks.get(resolved, set())
                if anchor.startswith("^"):
                    if bid not in known_blocks:
                        issues.append(
                            LintIssue(
                                rel_path,
                                "LNK-003",
                                "error",
                                f"Broken block anchor ^{bid} on target {resolved!r}",
                                line=line,
                            )
                        )
                elif bid in {
                    "definition",
                    "property",
                    "statement",
                    "axiom",
                    "problem",
                    "algorithm",
                    "counterexample",
                    "pitfall",
                }:
                    if bid not in known_blocks:
                        issues.append(
                            LintIssue(
                                rel_path,
                                "LNK-003",
                                "error",
                                f"Broken canonical directive anchor #{bid} on target {resolved!r}",
                                line=line,
                            )
                        )

            if is_embed:
                all_typed_edges.append((src_slug, "transcludes", resolved))
                transclusion_adj.setdefault(src_slug, []).append(resolved)

                # Layer 3 Gate: check conv_* compatibility on cross-theory collection transclusion
                if fm.get("kind") == "collection" and src_convs:
                    tgt_fm = slug_to_fm.get(resolved, {})
                    tgt_theory = _extract_wiki_slug(tgt_fm.get("theory_scope", ""))
                    tgt_convs = theory_convs.get(tgt_theory, {})
                    for ck, cval in src_convs.items():
                        if ck in tgt_convs and tgt_convs[ck] != cval:
                            issues.append(
                                LintIssue(
                                    rel_path,
                                    "DEF-002",
                                    "warning",
                                    f"Convention conflict on transclusion of {resolved!r}: "
                                    f"collection uses {ck}={cval!r} vs target theory "
                                    f"{tgt_theory!r} uses {tgt_convs[ck]!r}",
                                    line=line,
                                )
                            )

    # 4. Run ALL 6 Direction-Normalized DAG Checks (12 Strict DAG relations)
    for sg_name, cycle in check_six_normalized_dags(all_typed_edges):
        first_node = cycle[0]
        issues.append(
            LintIssue(
                slug_to_file.get(first_node, "<graph>"),
                "DAG-001",
                "error",
                f"Strict DAG cycle detected in {sg_name}: {' -> '.join(cycle)}",
            )
        )

    # 5. Check transclusion depth <= 3
    _check_transclusion_depth(transclusion_adj, slug_to_file, issues, max_depth=3)

    # 6. UMKO v2.0 Interactive Proof Hypothesis Coverage (PRF-001/002/003)
    slug_to_hyps: dict[str, dict[str, dict[str, Any]]] = {}
    for rel_path, rec in files_map.items():
        if rel_path.startswith("Templates/") or rel_path.startswith("Templates\\"):
            continue
        fm = rec.get("frontmatter") or {}
        s = fm.get("slug") or _norm_key(Path(rel_path).stem)
        hyps = rec.get("hypotheses") or []
        if hyps:
            slug_to_hyps[s] = {h["id"]: h for h in hyps if h.get("id")}
            for h in hyps:
                ce_slug = h.get("ce")
                if ce_slug and strict_links:
                    ce_resolved = resolve_target(ce_slug)
                    if ce_resolved is None:
                        issues.append(
                            LintIssue(
                                rel_path,
                                "PRF-003",
                                "warning",
                                f"Hypothesis #{h['id']} ce={ce_slug!r} target not found",
                                line=int(h.get("line", 1)),
                            )
                        )
                    elif slug_to_fm.get(ce_resolved, {}).get("kind") != "counterexample":
                        issues.append(
                            LintIssue(
                                rel_path,
                                "PRF-003",
                                "warning",
                                f"Hypothesis #{h['id']} ce={ce_slug!r} should target a "
                                "kind='counterexample' note",
                                line=int(h.get("line", 1)),
                            )
                        )

    for rel_path, rec in files_map.items():
        if rel_path.startswith("Templates/") or rel_path.startswith("Templates\\"):
            continue
        fm = rec.get("frontmatter") or {}
        steps = rec.get("proofSteps") or []
        if not steps:
            continue
        real_steps = [st for st in steps if not st.get("distractor")]
        used_hyps = {h for st in real_steps for h in (st.get("uses") or [])}
        # Collect declared hypotheses either on this note (inline proof) or on rel_proves targets
        target_hyps: dict[str, dict[str, Any]] = {}
        own_slug = fm.get("slug") or _norm_key(Path(rel_path).stem)
        if own_slug in slug_to_hyps:
            target_hyps.update(slug_to_hyps[own_slug])
        for raw_p in fm.get("rel_proves") or []:
            p_slug = _extract_wiki_slug(raw_p)
            if p_slug in slug_to_hyps:
                target_hyps.update(slug_to_hyps[p_slug])

        if target_hyps:
            if fm.get("kind") == "proof" and fm.get("subtype") == "rigorous":
                for hid in sorted(target_hyps):
                    if hid not in used_hyps:
                        issues.append(
                            LintIssue(
                                rel_path,
                                "PRF-001",
                                "error",
                                f"UNUSED_HYPOTHESIS: declared hypothesis #{hid} is never cited "
                                "in any proof ::::step{uses=...}",
                            )
                        )
            for st in real_steps:
                for hid in st.get("uses") or []:
                    if hid not in target_hyps:
                        issues.append(
                            LintIssue(
                                rel_path,
                                "PRF-002",
                                "error",
                                f"UNKNOWN_HYPOTHESIS: step cites undeclared hypothesis #{hid}",
                                line=int(st.get("line", 1)),
                            )
                        )

    # 7. UMKO v2.0 Course Package Manifest (`course.yaml`) & `<slug>.md` Filename Check
    course_yaml = root / "course.yaml"
    if course_yaml.is_file():
        try:
            cdoc = yaml.safe_load(course_yaml.read_text(encoding="utf-8")) or {}
            refs_to_check: list[str] = []
            if cdoc.get("overview"):
                refs_to_check.append(str(cdoc["overview"]))
            for ch in cdoc.get("chapters") or []:
                if not isinstance(ch, dict):
                    continue
                for key in ("handout", "cheatsheet", "book_entry"):
                    if ch.get(key):
                        refs_to_check.append(str(ch[key]))
                for grp in ch.get("groups") or []:
                    if isinstance(grp, dict):
                        for atom_slug in grp.get("atoms") or []:
                            refs_to_check.append(str(atom_slug))
                for atom_slug in ch.get("atoms") or []:
                    refs_to_check.append(str(atom_slug))
            for slug_ref in refs_to_check:
                if slug_ref and slug_ref not in slug_to_fm:
                    issues.append(
                        LintIssue(
                            "course.yaml",
                            "CRS-001",
                            "error",
                            f"course.yaml references missing slug {slug_ref!r}",
                        )
                    )
        except Exception as exc:
            issues.append(
                LintIssue("course.yaml", "CRS-002", "error", f"Invalid course.yaml: {exc}")
            )

        # In a v2.0 course package, enforce `<slug>.md` / `<slug>.ipynb` filenames
        for rel_path, rec in files_map.items():
            if rel_path.startswith("Templates/") or rel_path.startswith("Templates\\"):
                continue
            fm = rec.get("frontmatter") or {}
            slug = fm.get("slug")
            if str(fm.get("schema_version") or "").startswith("2.") and isinstance(slug, str):
                if Path(rel_path).stem != slug:
                    issues.append(
                        LintIssue(
                            rel_path,
                            "NAM-002",
                            "error",
                            f"UMKO v2.0 course file stem {Path(rel_path).stem!r} must match "
                            f"frontmatter slug {slug!r} ({slug}{Path(rel_path).suffix})",
                        )
                    )

    return LintReport(
        root_dir=str(root),
        files_scanned=len(files_map),
        fixed_files=int(node_data.get("fixedFiles", 0)),
        issues=issues,
        ast_index=node_data,
    )
