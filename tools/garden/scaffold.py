"""Deterministic Manifest Scaffolder, UID Registry & Asymmetric Context Packet Builder."""

from __future__ import annotations

import json
import re
import secrets
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml

from tools.garden.contracts import (
    CROCKFORD_BASE32_ALPHABET,
    DEFAULT_WAVE_BY_KIND,
    FORBIDDEN_FILENAME_CHARS_RE,
    SLUG_RE,
    TEMPLATE_FILE_MAP,
    UID_RE,
    valid_kinds,
    valid_subtypes_for_kind,
)
from tools.garden.graph_linter import check_six_normalized_dags

DEFAULT_STYLEGUIDE_TEMPLATES = Path(
    "/home/a7vat4r/Documents/Obsidian/jozve/شیوه‌نامه نگارش/Templates"
)
CHUNK_ID_RE = re.compile(r"\[([PTS]\d{2}-B\d+(?:\+[PTS]\d{2}-B\d+)?)\]")
_VALID_ACTIONS = frozenset({"extract", "merge_into", "reuse_core", "skip"})


def _extract_slug(raw: Any) -> str:
    if isinstance(raw, dict):
        raw = raw.get("slug", "")
    s = str(raw or "").strip()
    if s.startswith("[[") and s.endswith("]]"):
        s = s[2:-2]
    return s.split("|", 1)[0].split("#", 1)[0].strip()


def _normalize_edge_for_v2(item: Any) -> Any:
    if isinstance(item, dict):
        out = dict(item)
        out["slug"] = _extract_slug(item.get("slug", ""))
        return out
    return _extract_slug(item)


# ---------------------------------------------------------------------------
# Collision-Free Crockford Base32 UID Registry (Report #6)
# ---------------------------------------------------------------------------


class UidRegistry:
    """Persistent atomic registry preventing Crockford Base32 birthday-paradox collisions."""

    def __init__(self, registry_path: Path) -> None:
        self.path = registry_path
        self.uids: dict[str, str] = {}
        self.slug_to_uid: dict[str, str] = {}
        if self.path.is_file():
            data = json.loads(self.path.read_text(encoding="utf-8"))
            self.uids = dict(data.get("uids", {}))
            self.slug_to_uid = {slug: uid for uid, slug in self.uids.items()}

    def allocate(self, slug: str, preferred_uid: str | None = None) -> str:
        if slug in self.slug_to_uid:
            return self.slug_to_uid[slug]
        if preferred_uid:
            if not UID_RE.match(preferred_uid):
                raise ValueError(
                    f"Preferred uid {preferred_uid!r} violates Crockford Base32 pattern"
                )
            owner = self.uids.get(preferred_uid)
            if owner is not None and owner != slug:
                raise ValueError(
                    f"UID collision: {preferred_uid!r} already assigned to {owner!r}, "
                    f"cannot assign to {slug!r}"
                )
            self.uids[preferred_uid] = slug
            self.slug_to_uid[slug] = preferred_uid
            return preferred_uid

        for _ in range(1000):
            body = "".join(secrets.choice(CROCKFORD_BASE32_ALPHABET) for _ in range(6))
            candidate = f"MK-{body}"
            if candidate not in self.uids:
                self.uids[candidate] = slug
                self.slug_to_uid[slug] = candidate
                return candidate
        raise RuntimeError("Failed to allocate unique Crockford Base32 UID")

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": "1.1",
            "alphabet": CROCKFORD_BASE32_ALPHABET,
            "count": len(self.uids),
            "uids": dict(sorted(self.uids.items())),
        }
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.path)


# ---------------------------------------------------------------------------
# Gate 3 Manifest Validator + Topological Wave Computation
# ---------------------------------------------------------------------------


@dataclass
class ScaffoldResult:
    created_files: list[str]
    skipped_existing: list[str]
    order_files: list[str]
    xref_path: str
    slug_index_path: str
    uid_registry_path: str


def compute_topological_waves(atoms: list[dict[str, Any]]) -> dict[str, int]:
    """Compute dependency-respecting wave numbers (1..6) using Kahn topological generations."""
    slugs = {a["slug"] for a in atoms}
    deps: dict[str, set[str]] = {s: set() for s in slugs}
    rev: dict[str, set[str]] = {s: set() for s in slugs}

    dep_keys = (
        "rel_depends_sig",
        "rel_depends_def",
        "rel_depends_proof",
        "rel_extends",
        "rel_requires",
        "rel_proves",
        "rel_solves",
        "rel_scaffolds",
        "rel_refutes",
    )
    for a in atoms:
        s = a["slug"]
        for k in dep_keys:
            for raw_t in a.get(k) or []:
                t = _extract_slug(raw_t)
                if t in slugs and t != s:
                    deps[s].add(t)
                    rev[t].add(s)

    indeg = {s: len(deps[s]) for s in slugs}
    q = deque(sorted(s for s, d in indeg.items() if d == 0))
    gen: dict[str, int] = {}
    while q:
        u = q.popleft()
        base_gen = max((gen[p] for p in deps[u]), default=0) + 1
        gen[u] = base_gen
        for v in sorted(rev[u]):
            indeg[v] -= 1
            if indeg[v] == 0:
                q.append(v)

    waves: dict[str, int] = {}
    for a in atoms:
        s = a["slug"]
        explicit = a.get("wave")
        if isinstance(explicit, int) and 1 <= explicit <= 6:
            waves[s] = explicit
        else:
            kind_wave = DEFAULT_WAVE_BY_KIND.get(a.get("kind", ""), 2)
            waves[s] = min(6, max(kind_wave, min(5, gen.get(s, kind_wave))))
    return waves


def validate_manifest(manifest: dict[str, Any], vault_root: Path) -> list[str]:
    """Run strict Gate 3 validation on `_pipeline/manifest.yaml` before scaffolding."""
    errors: list[str] = []
    atoms = manifest.get("atoms")
    if not isinstance(atoms, list) or not atoms:
        return ["manifest.yaml must contain a non-empty 'atoms' list"]

    # 1. Coverage map check against raw_source_file (if file exists)
    coverage = manifest.get("coverage_map") or []
    mapped_chunks: set[str] = set()
    for entry in coverage:
        chunk = entry.get("chunk")
        action = entry.get("action")
        if not chunk:
            errors.append("coverage_map entry missing 'chunk'")
            continue
        if action not in _VALID_ACTIONS:
            errors.append(f"Invalid coverage_map action {action!r} for chunk {chunk!r}")
        if action == "skip" and not entry.get("reason"):
            errors.append(f"coverage_map skip for {chunk!r} requires explicit 'reason'")
        mapped_chunks.add(chunk)

    raw_rel = manifest.get("raw_source_file")
    if isinstance(raw_rel, str) and raw_rel:
        raw_path = vault_root / raw_rel
        if raw_path.is_file():
            raw_chunks = set(CHUNK_ID_RE.findall(raw_path.read_text(encoding="utf-8")))
            missing = sorted(raw_chunks - mapped_chunks)
            if missing:
                errors.append(
                    f"Unmapped raw source chunks in coverage_map (must be 100%): {missing}"
                )

    # 2. Per-atom enum, slug, filename & uniqueness check
    kinds = valid_kinds()
    seen_slugs: set[str] = set()
    seen_titles: set[str] = set()
    seen_uids: set[str] = set()
    typed_edges: list[tuple[str, str, str]] = []

    for idx, atom in enumerate(atoms):
        slug = atom.get("slug", "")
        title_fa = atom.get("title_fa", "")
        kind = atom.get("kind", "")
        subtype = atom.get("subtype", "")
        uid = atom.get("uid", "")

        if not isinstance(slug, str) or not SLUG_RE.match(slug):
            errors.append(f"atoms[{idx}]: invalid slug {slug!r}")
        elif slug in seen_slugs:
            errors.append(f"Duplicate slug in manifest: {slug!r}")
        seen_slugs.add(slug)

        if not isinstance(title_fa, str) or not title_fa.strip():
            errors.append(f"atoms[{idx}] ({slug}): missing title_fa")
        else:
            if FORBIDDEN_FILENAME_CHARS_RE.search(title_fa):
                errors.append(
                    f"atoms[{idx}] ({slug}): forbidden character in title_fa {title_fa!r}"
                )
            if title_fa in seen_titles:
                errors.append(f"Duplicate title_fa in manifest: {title_fa!r}")
            seen_titles.add(title_fa)

        if uid:
            if not UID_RE.match(uid):
                errors.append(f"atoms[{idx}] ({slug}): invalid uid {uid!r}")
            elif uid in seen_uids:
                errors.append(f"Duplicate uid in manifest: {uid!r}")
            seen_uids.add(uid)

        if kind not in kinds:
            errors.append(f"atoms[{idx}] ({slug}): invalid kind {kind!r}")
        elif subtype not in valid_subtypes_for_kind(kind):
            errors.append(f"atoms[{idx}] ({slug}): invalid subtype {subtype!r} for kind {kind!r}")

        for k, v in atom.items():
            if k.startswith("rel_") and isinstance(v, list):
                for raw_t in v:
                    t = _extract_slug(raw_t)
                    if not SLUG_RE.match(t):
                        errors.append(
                            f"atoms[{idx}] ({slug}): {k} target {raw_t!r} must be an English slug"
                        )
                    else:
                        typed_edges.append((slug, k, t))
            elif k == "superseded_by" and v:
                typed_edges.append((slug, "superseded_by", _extract_slug(v)))

    # 3. 6 Direction-Normalized Strict DAG checks
    for sg_name, cycle in check_six_normalized_dags(typed_edges):
        errors.append(f"Strict DAG cycle in manifest ({sg_name}): {' -> '.join(cycle)}")

    return errors


def _load_template_body(
    template_code: str, templates_dir: Path | None
) -> tuple[dict[str, Any], str]:
    rel = TEMPLATE_FILE_MAP.get(template_code)
    if rel and templates_dir and (templates_dir / rel).is_file():
        raw = (templates_dir / rel).read_text(encoding="utf-8")
        if raw.startswith("---\n"):
            parts = raw.split("\n---\n", 1)
            if len(parts) == 2:
                try:
                    fm = yaml.safe_load(parts[0][4:]) or {}
                except yaml.YAMLError:
                    fm = {}
                return fm, parts[1].lstrip("\n")
        return {}, raw
    return {}, ":::abstract[چکیده]\n[توضیح کوتاه]\n:::\n"


def _build_frontmatter_yaml(
    atom: dict[str, Any], manifest: dict[str, Any], template_fm: dict[str, Any], uid: str
) -> str:
    now_iso = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    schema_ver = str(manifest.get("schema_version", "2.0.0"))
    is_v2 = schema_ver.startswith("2.")
    raw_theory = atom.get("theory_scope") or manifest.get("theory_scope", "")
    theory_val = _extract_slug(raw_theory) if (is_v2 and raw_theory) else raw_theory
    fm: dict[str, Any] = {
        "uid": uid,
        "kind": atom["kind"],
        "subtype": atom["subtype"],
        "slug": atom["slug"],
        "status": atom.get("status", "draft"),
        "schema_version": schema_ver,
        "title_fa": atom["title_fa"],
        "title_en": atom.get("title_en", ""),
        "aliases": atom.get("aliases", []),
        "slogan_fa": atom.get("slogan_fa", ""),
        "slogan_en": atom.get("slogan_en", ""),
        "msc_primary": atom.get("msc_primary", "00-01"),
        "tracks": atom.get("tracks", ["pure_university"]),
        "theory_scope": theory_val,
        "level": atom.get("level", "L3_undergrad_core"),
        "bloom_cognitive": atom.get(
            "bloom_cognitive", template_fm.get("bloom_cognitive", "understand")
        ),
        "bloom_knowledge": atom.get(
            "bloom_knowledge", template_fm.get("bloom_knowledge", "conceptual")
        ),
        "dok": atom.get("dok", template_fm.get("dok", 2)),
    }

    # Optional v1.2 / kind-specific keys copied cleanly when present
    optional_keys = (
        "value_type",
        "foundational_context",
        "is_disambiguation_hub",
        "ce_role",
        "verification_tier",
        "proof_methods",
        "is_constructive",
        "spoiler_shield",
        "answer_type",
        "exam_origin",
        "correct_option",
        "shortcut_time_sec",
        "visual_engine",
        "ggb_app",
        "ggb_play_button",
        "kernel_lang",
        "conv_nat",
        "conv_ring",
        "conv_compact",
        "conv_matrix_action",
        "conv_composition_order",
    )
    for k in optional_keys:
        if k in atom:
            fm[k] = atom[k]
        elif k in template_fm and k in (
            "proof_methods",
            "spoiler_shield",
            "answer_type",
            "ce_role",
            "verification_tier",
        ):
            fm[k] = template_fm[k]

    if manifest.get("source_prefix") and atom.get("source_chunks"):
        fm["sources"] = [f"{manifest['source_prefix']}:{c}" for c in atom["source_chunks"]]
    else:
        fm["sources"] = atom.get("sources", [])

    if manifest.get("instructor"):
        fm["instructor"] = manifest["instructor"]

    fm["authors"] = atom.get("authors", ["human:arsalan-dalvand"])
    fm["created"] = now_iso
    fm["updated"] = now_iso

    for k, v in atom.items():
        if k.startswith("rel_") and v:
            fm[k] = [_normalize_edge_for_v2(x) for x in v] if (is_v2 and isinstance(v, list)) else v
    if not is_v2 and atom.get("edge_notes"):
        fm["edge_notes"] = atom["edge_notes"]
    fm["tags"] = atom.get("tags", [])

    dumped = yaml.safe_dump(fm, allow_unicode=True, sort_keys=False, width=1000)
    return f"---\n{dumped}---\n"


def scaffold_from_manifest(
    manifest_path: Path,
    vault_root: Path,
    *,
    templates_dir: Path | None = None,
    overwrite: bool = False,
) -> ScaffoldResult:
    """Validate manifest (Gate 3), allocate UIDs, scaffold notes, _order.yaml & xref."""
    vault = vault_root.resolve()
    manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    errors = validate_manifest(manifest, vault)
    if errors:
        raise ValueError("Manifest Gate 3 validation failed:\n- " + "\n- ".join(errors))

    tpl_dir = templates_dir or (
        DEFAULT_STYLEGUIDE_TEMPLATES if DEFAULT_STYLEGUIDE_TEMPLATES.is_dir() else None
    )
    schema_ver = str(manifest.get("schema_version", "2.0.0"))
    is_v2 = schema_ver.startswith("2.")
    chapter_folder = manifest.get("chapter_folder", "").strip()
    chapter_root = vault / chapter_folder if chapter_folder else vault
    chapter_root.mkdir(parents=True, exist_ok=True)

    registry = UidRegistry(vault / "_pipeline" / "uid-registry.json")
    atoms: list[dict[str, Any]] = manifest["atoms"]
    waves = compute_topological_waves(atoms)

    created_files: list[str] = []
    skipped_existing: list[str] = []
    folder_orders: dict[Path, list[str]] = {}
    chapter_atom_slugs: list[str] = []
    chapter_handout: str | None = None
    chapter_cheatsheet: str | None = None
    xref_entries: dict[str, dict[str, Any]] = {}
    slug_index_entries: list[dict[str, Any]] = []

    for atom in atoms:
        slug = atom["slug"]
        uid = registry.allocate(slug, preferred_uid=atom.get("uid") or None)
        atom["uid"] = uid
        wave = waves[slug]

        sub_folder = (atom.get("folder") or "").strip()
        target_dir = chapter_root / sub_folder if sub_folder else chapter_root
        target_dir.mkdir(parents=True, exist_ok=True)

        tpl_code = atom.get("template", "BP-01")
        is_nb = tpl_code == "SC-01"
        ext = ".ipynb" if is_nb else ".md"
        file_name = f"{slug}{ext}" if is_v2 else f"{atom['title_fa']}{ext}"
        out_path = target_dir / file_name
        rel_out = str(out_path.relative_to(vault))

        if tpl_code == "BP-16" and chapter_handout is None:
            chapter_handout = slug
        elif tpl_code == "BP-26" and chapter_cheatsheet is None:
            chapter_cheatsheet = slug
        else:
            chapter_atom_slugs.append(slug)

        folder_orders.setdefault(target_dir, []).append(slug if is_v2 else atom["title_fa"])
        if sub_folder:
            folder_orders.setdefault(chapter_root, [])
            if sub_folder not in folder_orders[chapter_root]:
                folder_orders[chapter_root].append(sub_folder)

        if out_path.exists() and not overwrite:
            skipped_existing.append(rel_out)
        else:
            if is_nb:
                rel_tpl = TEMPLATE_FILE_MAP["SC-01"]
                if tpl_dir and (tpl_dir / rel_tpl).is_file():
                    nb = json.loads((tpl_dir / rel_tpl).read_text(encoding="utf-8"))
                else:
                    nb = {
                        "cells": [
                            {"cell_type": "markdown", "id": "header", "metadata": {}, "source": []}
                        ],
                        "metadata": {},
                        "nbformat": 4,
                        "nbformat_minor": 5,
                    }
                fm_text = _build_frontmatter_yaml(atom, manifest, {}, uid)
                header_tail = (
                    "\n:::abstract[هدف آزمایش]\n[شرح هدف]\n:::\n"
                    if is_v2
                    else f"\n# {atom['title_fa']}\n"
                )
                nb["cells"][0]["source"] = (fm_text + header_tail).splitlines(keepends=True)
                out_path.write_text(
                    json.dumps(nb, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
                )
            else:
                tpl_fm, tpl_body = _load_template_body(tpl_code, tpl_dir)
                fm_text = _build_frontmatter_yaml(atom, manifest, tpl_fm, uid)
                if is_v2:
                    body = re.sub(r"\A#\s+.*\r?\n+", "", tpl_body, count=1)
                else:
                    body = re.sub(
                        r"^#\s+.*$", f"# {atom['title_fa']}", tpl_body, count=1, flags=re.M
                    )
                out_path.write_text(fm_text + "\n" + body, encoding="utf-8")
            created_files.append(rel_out)

        rels_compact: dict[str, list[str]] = {
            k: [_extract_slug(x) for x in v]
            for k, v in atom.items()
            if k.startswith("rel_") and isinstance(v, list) and v
        }
        xref_entries[slug] = {
            "uid": uid,
            "slug": slug,
            "title_fa": atom["title_fa"],
            "title_en": atom.get("title_en", ""),
            "kind": atom["kind"],
            "subtype": atom["subtype"],
            "wave": wave,
            "path": rel_out,
            "anchor": atom.get("canonical_anchor", ""),
            "relations": rels_compact,
        }
        slug_index_entries.append(
            {"uid": uid, "slug": slug, "title_fa": atom["title_fa"], "wave": wave, "path": rel_out}
        )

    registry.save()

    # Write unified `course.yaml` in UMKO v2.0, or per-folder `_order.yaml` in legacy v1.x
    order_files: list[str] = []
    if is_v2:
        course_path = vault / "course.yaml"
        existing_course: dict[str, Any] = {}
        if course_path.is_file():
            existing_course = yaml.safe_load(course_path.read_text(encoding="utf-8")) or {}
        ch_id = str(manifest.get("chapter_id") or chapter_folder or "ch01-main")
        ch_entry: dict[str, Any] = {
            "id": ch_id,
            "title_fa": str(manifest.get("chapter_title_fa") or ch_id),
        }
        if chapter_handout:
            ch_entry["handout"] = chapter_handout
        if chapter_cheatsheet:
            ch_entry["cheatsheet"] = chapter_cheatsheet
        ch_entry["atoms"] = chapter_atom_slugs

        chapters_list = [
            c
            for c in (existing_course.get("chapters") or [])
            if isinstance(c, dict) and c.get("id") != ch_id
        ]
        chapters_list.append(ch_entry)

        course_doc: dict[str, Any] = {
            "schema_version": schema_ver,
            "course_slug": str(
                manifest.get("course_slug") or existing_course.get("course_slug") or vault.name
            ),
            "title_fa": str(
                manifest.get("course_title_fa") or existing_course.get("title_fa") or vault.name
            ),
            "theory_scope": _extract_slug(
                manifest.get("theory_scope") or existing_course.get("theory_scope") or ""
            ),
            "exclude": existing_course.get("exclude") or ["README.md", "LICENSE"],
            "chapters": chapters_list,
        }
        if manifest.get("instructor"):
            course_doc["instructor"] = manifest["instructor"]
        course_path.write_text(
            yaml.safe_dump(course_doc, allow_unicode=True, sort_keys=False), encoding="utf-8"
        )
        order_files.append("course.yaml")
    else:
        for folder_path, items in sorted(folder_orders.items()):
            order_path = folder_path / "_order.yaml"
            if not order_path.exists() or overwrite:
                order_doc = {"order": items}
                order_path.write_text(
                    yaml.safe_dump(order_doc, allow_unicode=True, sort_keys=False),
                    encoding="utf-8",
                )
                order_files.append(str(order_path.relative_to(vault)))

    # Write compact `_pipeline/umko.xref.json` (~25-30 tokens/atom) & `_pipeline/slug-index.yaml`
    pipe_dir = vault / "_pipeline"
    pipe_dir.mkdir(parents=True, exist_ok=True)
    xref_path = pipe_dir / "umko.xref.json"
    xref_payload = {
        "schema_version": schema_ver,
        "course_slug": manifest.get("course_slug", ""),
        "standing_assumptions": manifest.get("standing_assumptions", []),
        "atoms": xref_entries,
    }
    xref_path.write_text(
        json.dumps(xref_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    slug_index_path = pipe_dir / "slug-index.yaml"
    slug_index_path.write_text(
        yaml.safe_dump({"entries": slug_index_entries}, allow_unicode=True, sort_keys=False),
        encoding="utf-8",
    )

    return ScaffoldResult(
        created_files=created_files,
        skipped_existing=skipped_existing,
        order_files=order_files,
        xref_path=str(xref_path.relative_to(vault)),
        slug_index_path=str(slug_index_path.relative_to(vault)),
        uid_registry_path=str(registry.path.relative_to(vault)),
    )


# ---------------------------------------------------------------------------
# Asymmetric 3-Zone 16.5K Context Packet Builder (Reports #2 & #6)
# ---------------------------------------------------------------------------


def build_wave_context_packets(
    manifest_path: Path,
    vault_root: Path,
    *,
    wave: int,
    batch_size: int = 5,
    max_hub_in_degree: int = 15,
) -> list[dict[str, Any]]:
    """
    Build stateless 3-zone Context Packets for `WF-03` with:
      - Zone 2 frozen per wave (`phase-0.md` + compact `umko.xref.json` of waves < current)
      - Zone 3 asymmetric upstream 1-hop/2-hop dependency slicing capped by `max_hub_in_degree`
        (prevents hub explosion on concepts like `real-numbers`!).
    """
    vault = vault_root.resolve()
    manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    atoms: list[dict[str, Any]] = manifest.get("atoms", [])
    waves = compute_topological_waves(atoms)

    # Compute in-degree for hub capping
    in_degree: dict[str, int] = {}
    upstream_adj: dict[str, set[str]] = {}

    for a in atoms:
        s = a["slug"]
        ups: set[str] = set()
        for k, v in a.items():
            if k.startswith("rel_") and isinstance(v, list):
                for raw_t in v:
                    t = _extract_slug(raw_t)
                    ups.add(t)
                    in_degree[t] = in_degree.get(t, 0) + 1
        upstream_adj[s] = ups

    phase0_path = vault / "_pipeline" / "phase-0.md"
    phase0_text = phase0_path.read_text(encoding="utf-8") if phase0_path.is_file() else ""

    # Frozen Zone 2: signatures of waves < current
    xref_path = vault / "_pipeline" / "umko.xref.json"
    xref_atoms: dict[str, Any] = {}
    if xref_path.is_file():
        xref_atoms = json.loads(xref_path.read_text(encoding="utf-8")).get("atoms", {})
    frozen_prior_xref = {
        s: info for s, info in xref_atoms.items() if int(info.get("wave", 1)) < wave
    }

    wave_atoms = [a for a in atoms if waves[a["slug"]] == wave]
    packets: list[dict[str, Any]] = []

    for i in range(0, len(wave_atoms), max(1, batch_size)):
        batch = wave_atoms[i : i + max(1, batch_size)]
        direct_1hop: set[str] = set()
        upstream_2hop: set[str] = set()

        for a in batch:
            for p1 in upstream_adj.get(a["slug"], set()):
                direct_1hop.add(p1)
                # Asymmetric 2-hop expansion ONLY if parent is NOT a high-degree hub!
                if in_degree.get(p1, 0) <= max_hub_in_degree:
                    for p2 in upstream_adj.get(p1, set()):
                        if p2 not in direct_1hop:
                            upstream_2hop.add(p2)

        packets.append(
            {
                "wave": wave,
                "batch_index": (i // max(1, batch_size)) + 1,
                "zone2_frozen": {
                    "standing_assumptions": manifest.get("standing_assumptions", []),
                    "phase0_chars": len(phase0_text),
                    "prior_xref_count": len(frozen_prior_xref),
                    "prior_xref": frozen_prior_xref,
                },
                "zone3_batch": {
                    "target_slugs": [a["slug"] for a in batch],
                    "atoms": batch,
                    "direct_1hop_deps": sorted(direct_1hop),
                    "capped_2hop_upstream": sorted(upstream_2hop),
                    "hub_cap_applied": max_hub_in_degree,
                    "hubs_skipped": sorted(
                        p for p in direct_1hop if in_degree.get(p, 0) > max_hub_in_degree
                    ),
                },
                "jit_lookup_hint": (
                    "Use fetch_atom_signature(uid) for 2-hop+ nodes outside direct_1hop_deps."
                ),
            }
        )

    return packets
