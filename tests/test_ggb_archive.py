"""Tests for safe .ggb ZIP validation and embedded JavaScript stripping."""

from __future__ import annotations

import io
import zipfile

import pytest

from backend.app.ggb_archive import MAX_GGB_ENTRIES, sanitize_ggb_archive


def _make_zip(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


def test_valid_ggb_archive_passes_unchanged():
    raw = _make_zip({"geogebra.xml": b"<geogebra><euclidianView/></geogebra>"})
    assert sanitize_ggb_archive(raw) == raw


def test_ggb_archive_strips_embedded_javascript_safely():
    raw = _make_zip(
        {
            "geogebra.xml": b"<geogebra/>",
            "geogebra_javascript.js": b"function ggbOnInit() { alert(1); }",
            "nested/helper.mjs": b"export default 1;",
        }
    )
    cleaned = sanitize_ggb_archive(raw)
    assert cleaned != raw
    with zipfile.ZipFile(io.BytesIO(cleaned), "r") as zf:
        names = zf.namelist()
        assert "geogebra.xml" in names
        assert "geogebra_javascript.js" not in names
        assert "nested/helper.mjs" not in names


def test_ggb_archive_rejects_missing_xml_zip_slip_and_entry_bomb():
    no_xml = _make_zip({"thumbnail.png": b"PNG"})
    with pytest.raises(ValueError, match="geogebra.xml"):
        sanitize_ggb_archive(no_xml)

    zip_slip = _make_zip({"geogebra.xml": b"<ok/>", "../../etc/passwd": b"root"})
    with pytest.raises(ValueError, match="Unsafe"):
        sanitize_ggb_archive(zip_slip)

    many = {f"item_{i}.txt": b"x" for i in range(MAX_GGB_ENTRIES + 5)}
    many["geogebra.xml"] = b"<ok/>"
    with pytest.raises(ValueError, match="entry count"):
        sanitize_ggb_archive(_make_zip(many))
