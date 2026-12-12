"""Isolated API tests for cross-device study progress & SRS sync."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from backend.app.database import get_session
from backend.app.models import AuthSession, LabTelemetryBucket, User, UserStudySync
from backend.app.study_sync import router as study_sync_router
from backend.app.workspace import digest, passwords

HEADERS = {"X-Requested-With": "MathGarden", "Origin": "http://test"}


class _AsyncSessionAdapter:
    def __init__(self, session: Session):
        self.session = session

    def add(self, value):
        self.session.add(value)

    async def scalar(self, query):
        return self.session.scalar(query)

    async def scalars(self, query):
        return self.session.scalars(query)

    async def commit(self):
        self.session.commit()

    async def refresh(self, instance):
        self.session.refresh(instance)


@pytest.mark.asyncio
async def test_study_sync_requires_auth_and_isolates_users(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'study_sync.sqlite'}")
    with engine.connect() as conn:
        conn.exec_driver_sql("PRAGMA foreign_keys=ON")
    User.__table__.create(engine)
    AuthSession.__table__.create(engine)
    UserStudySync.__table__.create(engine)
    LabTelemetryBucket.__table__.create(engine)

    user_a_id = uuid4()
    user_b_id = uuid4()
    token_a = "token-study-a"
    token_b = "token-study-b"

    with Session(engine) as session:
        pw_hash = passwords.hash("StrongPassword!123")
        session.add_all(
            [
                User(id=user_a_id, email="a@example.com", full_name="Alice", password_hash=pw_hash),
                User(
                    id=user_b_id,
                    email="b@example.com",
                    full_name="Bob",
                    password_hash=pw_hash,
                    role="author",
                ),
            ]
        )
        session.flush()
        session.add_all(
            [
                AuthSession(
                    user_id=user_a_id,
                    token_hash=digest(token_a),
                    expires_at=datetime.now(UTC) + timedelta(days=1),
                ),
                AuthSession(
                    user_id=user_b_id,
                    token_hash=digest(token_b),
                    expires_at=datetime.now(UTC) + timedelta(days=1),
                ),
            ]
        )
        session.commit()

    app = FastAPI()
    app.include_router(study_sync_router)

    def _override_db():
        with Session(engine) as session:
            yield _AsyncSessionAdapter(session)

    app.dependency_overrides[get_session] = _override_db

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as anon_client:
        unauth = await anon_client.get("/api/study/sync")
        assert unauth.status_code == 401

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers=HEADERS,
        cookies={"garden_session": token_a},
    ) as client_a:
        put_res = await client_a.put(
            "/api/study/sync",
            json={
                "read_slugs": ["theorem-heine-borel"],
                "bookmarked_slugs": ["ordered-field-and-order-props"],
                "srs_cards": {
                    "c1": {
                        "cardId": "c1",
                        "reps": 2,
                        "intervalDays": 4,
                        "ease": 2.5,
                        "dueAt": 9999999999999,
                        "lastRatedAt": 1700000000000,
                    }
                },
                "cbm_stats": {
                    "attempts": {
                        "q1": {
                            "confidence": "high",
                            "correct": True,
                            "points": 3,
                            "at": 1700000000000,
                        }
                    }
                },
                "activity_days": {"2026-12-06": 3},
                "lab_states": {
                    "supremum-nth-root-lab": {
                        "values": {"mode": 1, "eps": 0.15},
                        "completedMissions": ["eps-witness-m10"],
                        "updatedAt": 1700000000100,
                    }
                },
            },
        )
        assert put_res.status_code == 200
        body_a = put_res.json()
        assert body_a["read_slugs"] == ["theorem-heine-borel"]
        assert body_a["activity_days"]["2026-12-06"] == 3
        assert body_a["lab_states"]["supremum-nth-root-lab"]["values"]["eps"] == 0.15

        # User A merge preserves prior items when adding new items
        merge_res = await client_a.put(
            "/api/study/sync",
            json={
                "read_slugs": ["proof-heine-borel"],
                "activity_days": {"2026-12-06": 5},
                "lab_states": {
                    "complex-loci-lab": {
                        "values": {"mode": 4, "k": 1.0},
                        "updatedAt": 1700000000200,
                    }
                },
            },
        )
        assert merge_res.status_code == 200
        merged = merge_res.json()
        assert set(merged["read_slugs"]) == {"theorem-heine-borel", "proof-heine-borel"}
        assert merged["activity_days"]["2026-12-06"] == 5
        assert "supremum-nth-root-lab" in merged["lab_states"]
        assert "complex-loci-lab" in merged["lab_states"]

        # Student role cannot read aggregate author telemetry summary
        forbidden_summary = await client_a.get("/api/study/lab-events/summary")
        assert forbidden_summary.status_code == 403

    # Anonymous aggregate lab telemetry endpoint works without auth (zero PII)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as anon_client:
        ev1 = await anon_client.post(
            "/api/study/lab-events",
            json={"lab_id": "supremum-nth-root-lab", "event": "load_ok", "load_ms": 140},
        )
        ev2 = await anon_client.post(
            "/api/study/lab-events",
            json={"lab_id": "supremum-nth-root-lab", "event": "poe_answer", "correct": True},
        )
        assert ev1.status_code == 202
        assert ev2.status_code == 202

    # User B (author) never sees User A's sync data (Zero IDOR), but can view aggregate telemetry
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        cookies={"garden_session": token_b},
    ) as client_b:
        get_b = await client_b.get("/api/study/sync")
        assert get_b.status_code == 200
        assert get_b.json()["read_slugs"] == []
        assert get_b.json()["activity_days"] == {}
        assert get_b.json()["lab_states"] == {}

        summary_res = await client_b.get("/api/study/lab-events/summary")
        assert summary_res.status_code == 200
        labs = summary_res.json()["labs"]
        assert len(labs) == 1
        assert labs[0]["lab_id"] == "supremum-nth-root-lab"
        assert labs[0]["loads_ok"] == 1
        assert labs[0]["avg_load_ms"] == 140
        assert labs[0]["poe_correct"] == 1

    engine.dispose()
