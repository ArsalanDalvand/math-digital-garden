"""Unit tests for pre-publish GeoGebra verification gate in manage.py."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from backend.app.manage import verify_vault_labs


def test_verify_vault_labs_passes_on_zero_exit(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    calls: list[list[str]] = []

    def fake_run(cmd, **_kwargs):
        calls.append(cmd)
        return SimpleNamespace(returncode=0, stdout='{"errorCount": 0}', stderr="")

    monkeypatch.setattr("backend.app.manage.subprocess.run", fake_run)
    verify_vault_labs(tmp_path)
    assert len(calls) == 1
    assert calls[0][1].endswith("tools/garden/compile_labs.mjs")
    assert "--json" in calls[0]


def test_verify_vault_labs_blocks_import_on_compile_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
):
    payload = (
        '{"errorCount": 1, "diagnostics": [{"severity": "error", '
        '"file": "lab.md", "line": 12, "labId": "demo", "message": "Syntax error"}]}'
    )

    def fake_run(_cmd, **_kwargs):
        return SimpleNamespace(returncode=1, stdout=payload, stderr="")

    monkeypatch.setattr("backend.app.manage.subprocess.run", fake_run)
    with pytest.raises(ValueError, match="compilation failed"):
        verify_vault_labs(tmp_path)
