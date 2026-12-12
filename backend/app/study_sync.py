"""Cross-device study progress, SRS, CBM, lab state sync & telemetry."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import Field
from sqlalchemy import select

from backend.app.models import LabTelemetryBucket, UserStudySync
from backend.app.workspace import DB, Author, Contract, Me, Writes

router = APIRouter(prefix="/api/study")

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_SLUG_RE = re.compile(r"^[\w-]{1,255}$")
_LAB_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,120}$")
_MAX_LAB_STATES = 200
_MAX_LAB_STATES_BYTES = 128 * 1024


class StudySyncPayload(Contract):
    read_slugs: list[str] = Field(default_factory=list, max_length=2000)
    bookmarked_slugs: list[str] = Field(default_factory=list, max_length=2000)
    srs_cards: dict[str, Any] = Field(default_factory=dict)
    cbm_stats: dict[str, Any] = Field(default_factory=dict)
    activity_days: dict[str, int] = Field(default_factory=dict)
    lab_states: dict[str, Any] = Field(default_factory=dict)


class LabTelemetryEvent(Contract):
    lab_id: str = Field(min_length=1, max_length=120)
    event: Literal["load_ok", "load_failed", "poe_answer", "mission_complete"]
    load_ms: int | None = Field(default=None, ge=0, le=60000)
    correct: bool | None = None


def _merge_slugs(existing: list[str] | None, incoming: list[str] | None) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for raw in [*(existing or []), *(incoming or [])]:
        if not isinstance(raw, str):
            continue
        clean = raw.strip()
        if clean and _SLUG_RE.match(clean) and clean not in seen:
            seen.add(clean)
            out.append(clean)
    return out[:2000]


def _merge_timestamped_map(
    existing: dict[str, Any] | None,
    incoming: dict[str, Any] | None,
    ts_key: str,
) -> dict[str, Any]:
    merged: dict[str, Any] = dict(existing or {})
    for k, v in (incoming or {}).items():
        if not isinstance(k, str) or not k or not isinstance(v, dict):
            continue
        prev = merged.get(k)
        if not isinstance(prev, dict):
            merged[k] = v
            continue
        prev_ts = prev.get(ts_key, 0)
        next_ts = v.get(ts_key, 0)
        if isinstance(next_ts, (int, float)) and isinstance(prev_ts, (int, float)):
            if next_ts >= prev_ts:
                merged[k] = v
        else:
            merged[k] = v
    return merged


def _merge_lab_states(
    existing: dict[str, Any] | None,
    incoming: dict[str, Any] | None,
) -> dict[str, Any]:
    merged = _merge_timestamped_map(existing, incoming, "updatedAt")
    filtered = {
        k: v
        for k, v in merged.items()
        if _LAB_ID_RE.match(k) and isinstance(v, dict)
    }
    if len(filtered) > _MAX_LAB_STATES:
        ordered = sorted(
            filtered.items(),
            key=lambda kv: (
                kv[1].get("updatedAt", 0)
                if isinstance(kv[1].get("updatedAt"), (int, float))
                else 0
            ),
            reverse=True,
        )[:_MAX_LAB_STATES]
        filtered = dict(ordered)
    if len(json.dumps(filtered, ensure_ascii=False)) > _MAX_LAB_STATES_BYTES:
        raise HTTPException(413, "lab_states payload exceeds 128 KB limit")
    return filtered


def _merge_activity_days(
    existing: dict[str, Any] | None,
    incoming: dict[str, int] | None,
) -> dict[str, int]:
    merged: dict[str, int] = {}
    for src in (existing or {}, incoming or {}):
        for day, count in src.items():
            if not isinstance(day, str) or not _DATE_RE.match(day):
                continue
            if not isinstance(count, int) or count < 0:
                continue
            merged[day] = max(merged.get(day, 0), min(count, 500))
    return merged


def _serialize_sync(row: UserStudySync | None) -> dict[str, Any]:
    if row is None:
        return {
            "read_slugs": [],
            "bookmarked_slugs": [],
            "srs_cards": {},
            "cbm_stats": {},
            "activity_days": {},
            "lab_states": {},
            "updated_at": None,
        }
    return {
        "read_slugs": row.read_slugs or [],
        "bookmarked_slugs": row.bookmarked_slugs or [],
        "srs_cards": row.srs_cards or {},
        "cbm_stats": row.cbm_stats or {},
        "activity_days": row.activity_days or {},
        "lab_states": getattr(row, "lab_states", None) or {},
        "updated_at": row.updated_at,
    }


@router.get("/sync")
async def get_study_sync(db: DB, user: Me) -> dict[str, Any]:
    row = await db.scalar(select(UserStudySync).where(UserStudySync.user_id == user.id))
    return _serialize_sync(row)


@router.put("/sync")
async def put_study_sync(
    body: StudySyncPayload,
    db: DB,
    user: Me,
    _: Writes,
) -> dict[str, Any]:
    row = await db.scalar(select(UserStudySync).where(UserStudySync.user_id == user.id))
    if row is None:
        row = UserStudySync(user_id=user.id)
        db.add(row)

    row.read_slugs = _merge_slugs(row.read_slugs, body.read_slugs)
    row.bookmarked_slugs = _merge_slugs(row.bookmarked_slugs, body.bookmarked_slugs)
    row.srs_cards = _merge_timestamped_map(row.srs_cards, body.srs_cards, "lastRatedAt")

    prev_attempts = (row.cbm_stats or {}).get("attempts")
    next_attempts = (body.cbm_stats or {}).get("attempts")
    if isinstance(prev_attempts, dict) or isinstance(next_attempts, dict):
        row.cbm_stats = {
            "attempts": _merge_timestamped_map(
                prev_attempts if isinstance(prev_attempts, dict) else {},
                next_attempts if isinstance(next_attempts, dict) else {},
                "at",
            )
        }
    else:
        row.cbm_stats = row.cbm_stats or {}

    row.activity_days = _merge_activity_days(row.activity_days, body.activity_days)
    row.lab_states = _merge_lab_states(getattr(row, "lab_states", None), body.lab_states)
    await db.commit()
    await db.refresh(row)
    return _serialize_sync(row)


@router.post("/lab-events", status_code=202)
async def record_lab_telemetry_event(body: LabTelemetryEvent, db: DB) -> dict[str, str]:
    """Anonymous aggregate-only lab health/POE telemetry (zero PII)."""
    if not _LAB_ID_RE.match(body.lab_id):
        raise HTTPException(422, "Invalid lab_id")
    day = datetime.now(UTC).strftime("%Y-%m-%d")
    row = await db.scalar(
        select(LabTelemetryBucket).where(
            LabTelemetryBucket.lab_id == body.lab_id,
            LabTelemetryBucket.day == day,
        )
    )
    if row is None:
        row = LabTelemetryBucket(
            lab_id=body.lab_id,
            day=day,
            loads_ok=0,
            loads_failed=0,
            total_load_ms=0,
            poe_correct=0,
            poe_wrong=0,
            missions_completed=0,
        )
        db.add(row)

    if body.event == "load_ok":
        row.loads_ok += 1
        if body.load_ms is not None:
            row.total_load_ms += body.load_ms
    elif body.event == "load_failed":
        row.loads_failed += 1
    elif body.event == "poe_answer":
        if body.correct is True:
            row.poe_correct += 1
        elif body.correct is False:
            row.poe_wrong += 1
    elif body.event == "mission_complete":
        row.missions_completed += 1

    await db.commit()
    return {"status": "accepted"}


@router.get("/lab-events/summary")
async def get_lab_telemetry_summary(db: DB, _: Author) -> dict[str, Any]:
    """Author/admin-only aggregate telemetry summary per lab."""
    rows = (await db.scalars(select(LabTelemetryBucket))).all()
    by_lab: dict[str, dict[str, Any]] = {}
    for r in rows:
        agg = by_lab.setdefault(
            r.lab_id,
            {
                "lab_id": r.lab_id,
                "loads_ok": 0,
                "loads_failed": 0,
                "total_load_ms": 0,
                "poe_correct": 0,
                "poe_wrong": 0,
                "missions_completed": 0,
            },
        )
        agg["loads_ok"] += r.loads_ok
        agg["loads_failed"] += r.loads_failed
        agg["total_load_ms"] += r.total_load_ms
        agg["poe_correct"] += r.poe_correct
        agg["poe_wrong"] += r.poe_wrong
        agg["missions_completed"] += r.missions_completed
    for item in by_lab.values():
        item["avg_load_ms"] = (
            round(item["total_load_ms"] / item["loads_ok"]) if item["loads_ok"] > 0 else 0
        )
    return {"labs": sorted(by_lab.values(), key=lambda x: x["lab_id"])}
