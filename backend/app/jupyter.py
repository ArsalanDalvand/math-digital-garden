"""Jupyter Notebook (.ipynb) detection, safe text extraction, and indexing helpers."""

from __future__ import annotations

import json
import re
from typing import Any

from backend.app.knowledge_schema import extract_frontmatter, extract_wikilink_targets

_ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def _cell_source(source: Any) -> str:
    if isinstance(source, str):
        return source
    if isinstance(source, list):
        return "".join(str(part) for part in source if isinstance(part, str))
    return ""


def parse_ipynb(raw: str) -> dict[str, Any] | None:
    """Parse raw JSON text as a Jupyter Notebook v3/v4 document, or return None."""
    if not isinstance(raw, str):
        return None
    stripped = raw.lstrip()
    if not stripped.startswith("{"):
        return None
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    cells = data.get("cells")
    if not isinstance(cells, list):
        return None
    if isinstance(data.get("nbformat"), int):
        return data
    if cells and all(isinstance(c, dict) and isinstance(c.get("cell_type"), str) for c in cells):
        return data
    return None


def is_ipynb_content(raw: str) -> bool:
    """Return True when raw content is a valid Jupyter Notebook JSON payload."""
    return parse_ipynb(raw) is not None


def _extract_output_text(output: dict[str, Any]) -> str:
    otype = output.get("output_type")
    if otype == "stream":
        return _ANSI_ESCAPE_RE.sub("", _cell_source(output.get("text")))
    if otype == "error":
        ename = str(output.get("ename") or "")
        evalue = str(output.get("evalue") or "")
        header = f"{ename}: {evalue}".strip(": ")
        return _ANSI_ESCAPE_RE.sub("", header)
    if otype in ("execute_result", "display_data"):
        data = output.get("data")
        if isinstance(data, dict):
            plain = _cell_source(data.get("text/plain"))
            return _ANSI_ESCAPE_RE.sub("", plain)
    return ""


def extract_ipynb_plain_text(raw: str) -> str:
    """Extract readable Markdown, code, and text outputs without base64 blobs."""
    nb = parse_ipynb(raw)
    if nb is None:
        return ""
    parts: list[str] = []
    for cell in nb.get("cells", []):
        if not isinstance(cell, dict):
            continue
        source = _cell_source(cell.get("source")).strip()
        if source:
            if cell.get("cell_type") == "markdown":
                _, body = extract_frontmatter(source)
            else:
                body = source
            parts.append(body.strip() or source)
        if cell.get("cell_type") == "code":
            for out in cell.get("outputs") or []:
                if isinstance(out, dict):
                    txt = _extract_output_text(out).strip()
                    if txt:
                        parts.append(txt[:500])
    return "\n".join(parts)


def extract_ipynb_index_data(raw: str) -> tuple[dict[str, Any], str, list[str]]:
    """Extract normalized frontmatter JSONB, plain search text, and wikilink targets."""
    nb = parse_ipynb(raw)
    if nb is None:
        return {}, "", []

    meta = nb.get("metadata") if isinstance(nb.get("metadata"), dict) else {}
    fm: dict[str, Any] = {}

    cells = nb.get("cells") or []
    wikilinks: list[str] = []
    for idx, cell in enumerate(cells):
        if not isinstance(cell, dict) or cell.get("cell_type") != "markdown":
            continue
        src = _cell_source(cell.get("source"))
        if idx == 0:
            parsed_fm, body = extract_frontmatter(src)
            if parsed_fm:
                fm.update(parsed_fm)
        else:
            body = src
        wikilinks.extend(extract_wikilink_targets(body))

    fm["format"] = "ipynb"

    raw_tags = meta.get("tags")
    if isinstance(raw_tags, list):
        existing = fm.get("tags") if isinstance(fm.get("tags"), list) else []
        merged_tags = list(
            dict.fromkeys([*existing, *[str(t).strip() for t in raw_tags if str(t).strip()]])
        )
        if merged_tags:
            fm["tags"] = merged_tags

    lang = ""
    if isinstance(meta.get("language_info"), dict):
        lang = str(meta["language_info"].get("name") or "").strip()
    if not lang and isinstance(meta.get("kernelspec"), dict):
        lang = str(meta["kernelspec"].get("language") or "").strip()
    if lang:
        fm["language"] = lang

    return fm, extract_ipynb_plain_text(raw), wikilinks
