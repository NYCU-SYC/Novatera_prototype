"""Tests run against a separate PostgreSQL database (novatera_test) that is emptied before every test."""
import os
import random
import uuid
from datetime import datetime, timedelta, timezone

from app.config import Settings  # noqa: E402

# The test database sits next to the development one: same server and account, database name novatera_test.
os.environ["NOVATERA_DATABASE_URL"] = os.environ.get("NOVATERA_TEST_DATABASE_URL") or Settings().database_url.rsplit("/", 1)[0] + "/novatera_test"
os.environ["NOVATERA_LLM_PROVIDER"] = ""
# The test database is built from the models directly, not by migrations.
os.environ["NOVATERA_AUTO_MIGRATE"] = "0"
os.environ["NOVATERA_VLM_BASE_URL"] = ""

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import text  # noqa: E402

from app import models  # noqa: E402,F401
from app.catalog import PLAN_TEMPLATES  # noqa: E402
from app.db import Base, engine, session_factory  # noqa: E402
from app.demo import make_record  # noqa: E402
from app.hub import hub  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Client, Org, Plan, Station, User  # noqa: E402
from app.routers import auth as auth_router  # noqa: E402
from app.security import hash_password, new_token, token_hash  # noqa: E402
from app.services.plans import order_items  # noqa: E402

PASSWORD = "test-password-123"


@pytest.fixture(scope="session", autouse=True)
def schema():
    Base.metadata.drop_all(engine())
    Base.metadata.create_all(engine())
    yield


@pytest.fixture(autouse=True)
def clean():
    with engine().begin() as conn:
        names = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
        conn.execute(text(f"TRUNCATE {names} RESTART IDENTITY CASCADE"))
    hub.status.clear()
    hub.stations.clear()
    auth_router._failures.clear()
    yield


@pytest.fixture
def db():
    with session_factory()() as s:
        yield s
        s.commit()


@pytest.fixture
def api():
    # Requests arrive from this machine, as they do from a station on the same computer or network.
    with TestClient(app, client=("127.0.0.1", 50000)) as c:
        yield c


class World:
    """One organisation with its three kinds of staff, a station and a consenting person with a published plan."""

    def __init__(self, api: TestClient, demo_mode: bool = False, name: str = "測試機構"):
        self.api = api
        with session_factory()() as db:
            org = Org(name=name, demo_mode=demo_mode, phone="02-1234-5678")
            db.add(org)
            db.flush()
            self.org_id = org.id
            self.users = {}
            for role in ("admin", "therapist", "staff"):
                u = User(org_id=org.id, email=f"{role}-{uuid.uuid4().hex[:6]}@example.test", display_name={"admin": "周主任", "therapist": "李治療師", "staff": "小芳"}[role],
                         role=role, password_hash=hash_password(PASSWORD))
                db.add(u)
                self.users[role] = u.email
            self.station_token = new_token()
            st = Station(org_id=org.id, name="1 號站", token_hash=token_hash(self.station_token))
            db.add(st)
            db.flush()
            self.station_id = st.id
            c = Client(org_id=org.id, full_name="王大明", address_as="王伯伯", demo=demo_mode, consent_at=datetime.now(timezone.utc),
                       consent_by="本人", consent_family={"attendance": True, "progress": True, "events": True, "advice": True},
                       staff_note="右肩不要舉過頭", precautions="右肩曾疼痛", needs_onboarding=False)
            db.add(c)
            db.flush()
            self.client_id = c.id
            items = order_items([{**i, "target": {}} for i in PLAN_TEMPLATES["upper-basic"]["items"]])
            p = Plan(client_id=c.id, version=1, status="published", template="upper-basic", items=items, published_at=datetime.now(timezone.utc))
            db.add(p)
            db.flush()
            self.plan_id = p.id
            self.items = items
            db.commit()
        self._tokens: dict[str, str] = {}

    def token(self, role: str) -> str:
        if role not in self._tokens:
            r = self.api.post("/api/v1/auth/login", json={"email": self.users[role], "password": PASSWORD})
            assert r.status_code == 200, r.text
            self._tokens[role] = r.json()["token"]
        return self._tokens[role]

    def h(self, role: str) -> dict:
        return {"Authorization": f"Bearer {self.token(role)}"}

    @property
    def sh(self) -> dict:
        return {"Authorization": f"Bearer {self.station_token}"}

    def record(self, days_ago: float = 0, seed: int = 1, **kw) -> dict:
        when = datetime.now(timezone.utc) - timedelta(days=days_ago, minutes=5)
        return make_record(client_id=self.client_id, plan_id=self.plan_id, plan_version=1, items=self.items, started_at=when,
                           rng=random.Random(seed), **kw) | {"demo": False}

    def save(self, **kw) -> dict:
        rec = self.record(**kw)
        r = self.api.post("/api/v1/station/sessions", json=rec, headers=self.sh)
        assert r.status_code == 200, r.text
        return rec


@pytest.fixture
def world(api):
    return World(api)
