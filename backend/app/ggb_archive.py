"""Safe GeoGebra archive (.ggb ZIP) validation and script-stripping sanitizer."""

from __future__ import annotations

import io
import posixpath
import zipfile

MAX_GGB_BYTES = 5_000_000
MAX_GGB_ENTRIES = 250
MAX_GGB_UNCOMPRESSED = 25 * 1024 * 1024  # 25 MB
_BLOCKED_SCRIPT_NAMES = {"geogebra_javascript.js", "geogebra_javascript.mjs"}
_BLOCKED_EXTENSIONS = (".js", ".mjs", ".cjs")


def _is_safe_member_name(name: str) -> bool:
    if not name or "\\" in name or "\x00" in name or name.startswith("/"):
        return False
    norm = posixpath.normpath(name)
    if norm.startswith("..") or "/../" in f"/{norm}/":
        return False
    return True


def _is_script_entry(name: str) -> bool:
    lower = name.strip().lower()
    base = posixpath.basename(lower)
    return base in _BLOCKED_SCRIPT_NAMES or lower.endswith(_BLOCKED_EXTENSIONS)


def sanitize_ggb_archive(data: bytes) -> bytes:
    """Validate a .ggb archive against Zip Slip / Zip Bomb and strip embedded JS files."""
    if not data or len(data) > MAX_GGB_BYTES:
        raise ValueError("GeoGebra archive size is out of allowed range")
    if len(data) < 4 or data[:2] != b"PK":
        raise ValueError("Invalid .ggb file: missing ZIP header")

    try:
        with zipfile.ZipFile(io.BytesIO(data), "r") as zin:
            infos = zin.infolist()
            if len(infos) > MAX_GGB_ENTRIES:
                raise ValueError("GeoGebra archive exceeds maximum entry count")

            total_uncompressed = 0
            has_xml = False
            has_blocked_scripts = False
            kept: list[tuple[zipfile.ZipInfo, bytes]] = []

            for info in infos:
                if not _is_safe_member_name(info.filename):
                    raise ValueError(f"Unsafe archive entry path: {info.filename}")
                if info.is_dir():
                    continue
                if info.file_size < 0 or total_uncompressed + info.file_size > MAX_GGB_UNCOMPRESSED:
                    raise ValueError("GeoGebra archive exceeds uncompressed size limit")
                total_uncompressed += info.file_size

                if _is_script_entry(info.filename):
                    has_blocked_scripts = True
                    continue

                if posixpath.basename(info.filename.lower()) == "geogebra.xml":
                    has_xml = True

                raw_member = zin.read(info.filename)
                if len(raw_member) > MAX_GGB_UNCOMPRESSED:
                    raise ValueError("GeoGebra entry exceeds size limit")
                kept.append((info, raw_member))

            if not has_xml:
                raise ValueError("Invalid .ggb archive: geogebra.xml is missing")

            if not has_blocked_scripts:
                return data

            out_buf = io.BytesIO()
            with zipfile.ZipFile(out_buf, "w", compression=zipfile.ZIP_DEFLATED) as zout:
                for info, raw_member in kept:
                    zout.writestr(info.filename, raw_member)
            return out_buf.getvalue()
    except zipfile.BadZipFile as exc:
        raise ValueError("Invalid .ggb ZIP archive") from exc
