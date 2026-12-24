"""Who may call what, and how sign-in and passwords hold up.

The permission table is not written by hand here: every route the API serves is called with every kind
of credential, and the result is compared with a reviewed table kept beside this file
(access_matrix.json). A route that becomes reachable by someone new makes the test fail until a person
has looked at the change and updated the table (UPDATE_ACCESS_MATRIX=1 rewrites it).
"""
import json
import os
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import jwt
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import get_settings
from app.main import app
from app.models import AuditLog, FamilyDevice, FamilyLink, User
from app.routers import auth as auth_router
from app.security import ALGORITHM, new_token, password_problem, token_hash
from tests.conftest import PASSWORD, World

V = "/api/v1"
MATRIX = Path(__file__).parent / "access_matrix.json"
CALLERS = ("nobody", "staff", "therapist", "admin", "station", "family")
# The only doors that open without a credential: signing in, pairing a station with a one-time code,
# opening a family link with a one-time code, and the liveness check.
OPEN = {"POST /auth/login", "POST /station/pair", "POST /family/activate", "GET /health"}
# The home version has no accounts and stores nothing on the server. Its AI coach takes no credential, but
# answers only to this machine and the private network, and only ever talks to a model on the same.
HOME_LOCAL = {"GET /home/coach", "POST /home/coach/warmup", "POST /home/coach/look", "POST /home/summary"}


def every_route() -> list[tuple[str, str]]:
    out = []
    for path, ops in app.openapi()["paths"].items():
        if path.startswith(V):
            out += [(m.upper(), path[len(V):]) for m in ops if m in ("get", "post", "put", "patch", "delete")]
    # Signing a family device out ends that credential, so it goes last.
    return sorted(out, key=lambda r: (r[1] == "/family/signout", r[1], r[0]))


def family_headers(world: World, db) -> dict:
    creator = db.scalar(select(User.id).where(User.email == world.users["therapist"]))
    link = FamilyLink(org_id=world.org_id, client_id=world.client_id, contact_name="王小美", relation="女兒", created_by=creator,
                      activated_at=datetime.now(timezone.utc))
    db.add(link)
    db.flush()
    token = new_token()
    db.add(FamilyDevice(link_id=link.id, token_hash=token_hash(token), remembered_until=datetime.now(timezone.utc) + timedelta(days=30)))
    db.commit()
    return {"Authorization": f"Bearer {token}"}


def call(api, method: str, path: str, headers: dict | None, ids: dict[str, str] | None = None):
    url = V + re.sub(r"\{(\w+)\}", lambda m: (ids or {}).get(m.group(1)) or (str(uuid.uuid4()) if m.group(1).endswith("_id") else "x"), path)
    return api.request(method, url, headers=headers or {}, json={} if method in ("POST", "PUT", "PATCH") else None)


def test_who_may_call_what_matches_the_reviewed_table(api, world, db):
    creds = {"nobody": None, "staff": world.h("staff"), "therapist": world.h("therapist"), "admin": world.h("admin"), "station": world.sh, "family": family_headers(world, db)}
    found: dict[str, str] = {}
    broke = []
    for method, path in every_route():
        allowed = []
        for who in CALLERS:
            r = call(api, method, path, creds[who])
            if r.status_code >= 500:
                broke.append(f"{who} {method} {path} -> {r.status_code}")
            if r.status_code not in (401, 403):
                allowed.append(who)
        found[f"{method} {path}"] = " ".join(allowed) or "-"
    assert not broke, f"empty or unknown input must never be a server error: {broke}"

    # Three things that hold whatever the table says.
    assert {k for k, v in found.items() if "nobody" in v.split()} == OPEN | HOME_LOCAL
    # ... and those four turn away anything that arrives from outside the private network.
    with TestClient(app, client=("8.8.8.8", 40000)) as outside:
        for key in sorted(HOME_LOCAL):
            method, path = key.split(" ")
            assert outside.request(method, V + path, json={} if method == "POST" else None).status_code == 403, key
    for key, who in found.items():
        people = set(who.split()) - {"nobody"}
        if key in OPEN | HOME_LOCAL:
            continue
        assert not ({"station", "family"} & people and {"staff", "therapist", "admin"} & people), f"{key}: a device credential and a staff sign-in open the same door"
        assert not {"station", "family"} <= people, f"{key}: stations and family devices share nothing"

    if os.environ.get("UPDATE_ACCESS_MATRIX") == "1":
        MATRIX.write_text(json.dumps(found, ensure_ascii=False, indent=1, sort_keys=True) + "\n")
    reviewed = json.loads(MATRIX.read_text())
    changed = {k: (reviewed.get(k), found.get(k)) for k in sorted(set(reviewed) | set(found)) if reviewed.get(k) != found.get(k)}
    assert not changed, f"who may call these has changed (reviewed, now): {changed}"


def test_records_of_one_organisation_are_closed_to_every_account_of_another(api, world, db):
    """Real ids from one organisation, tried on every route by every account of another."""
    world.save()
    api.post(f"{V}/station/alerts", json={"code": "help", "level": "red", "clientId": str(world.client_id), "message": "x"}, headers=world.sh)
    from app.models import Alert, Report, TrainingSession

    ids = {"client_id": str(world.client_id), "plan_id": str(world.plan_id), "station_id": str(world.station_id),
           "session_id": str(db.scalar(select(TrainingSession.id))), "report_id": str(db.scalar(select(Report.id))),
           "user_id": str(db.scalar(select(User.id).where(User.org_id == world.org_id, User.role == "staff")))}
    alert = db.scalar(select(Alert.id))
    if alert:
        ids["alert_id"] = str(alert)
    other = World(api, name="另一家機構")
    leaked = []
    for method, path in every_route():
        if not set(re.findall(r"\{(\w+)\}", path)) & set(ids):
            continue
        for who, headers in (("staff", other.h("staff")), ("therapist", other.h("therapist")), ("admin", other.h("admin")), ("station", other.sh)):
            r = call(api, method, path, headers, ids)
            if r.status_code < 400 or r.status_code >= 500:
                leaked.append(f"{who} {method} {path} -> {r.status_code}")
    assert not leaked, leaked
    # And the first organisation's own therapist still reaches them, so the sweep above tested real records.
    assert api.get(f"{V}/clients/{world.client_id}", headers=world.h("therapist")).status_code == 200
    assert api.get(f"{V}/reports/{ids['report_id']}", headers=world.h("therapist")).status_code == 200


def test_a_sign_in_cannot_be_forged_or_outlive_its_account(api, world, db):
    s = get_settings()
    user = db.scalar(select(User).where(User.email == world.users["therapist"]))
    now = datetime.now(timezone.utc)
    good = {"sub": str(user.id), "org": str(user.org_id), "role": "therapist", "iat": now, "exp": now + timedelta(hours=1)}
    me = lambda token: api.get(f"{V}/auth/me", headers={"Authorization": f"Bearer {token}"}).status_code  # noqa: E731
    assert me(jwt.encode(good, s.secret_key, algorithm=ALGORITHM)) == 200
    assert me(jwt.encode(good, "x" * 48, algorithm=ALGORITHM)) == 401  # signed with another key
    assert me(jwt.encode(good | {"exp": now - timedelta(seconds=5)}, s.secret_key, algorithm=ALGORITHM)) == 401  # expired
    assert me(jwt.encode(good, None, algorithm="none")) == 401  # unsigned
    assert me(jwt.encode(good | {"sub": "not-an-id"}, s.secret_key, algorithm=ALGORITHM)) == 401
    assert me(jwt.encode(good | {"sub": str(uuid.uuid4())}, s.secret_key, algorithm=ALGORITHM)) == 401  # nobody
    assert me("") == 401 and me("garbage") == 401
    # A role written into the token does not raise what the account may do: the role is read from the account.
    staff = db.scalar(select(User).where(User.email == world.users["staff"]))
    lifted = jwt.encode({"sub": str(staff.id), "org": str(staff.org_id), "role": "admin", "iat": now, "exp": now + timedelta(hours=1)}, s.secret_key, algorithm=ALGORITHM)
    assert api.get(f"{V}/users", headers={"Authorization": f"Bearer {lifted}"}).status_code == 403
    # A switched-off account stops at once, with the sign-in it already holds.
    token = world.token("staff")
    uid = str(staff.id)
    assert api.patch(f"{V}/users/{uid}", json={"active": False}, headers=world.h("admin")).status_code == 200
    assert me(token) == 401
    assert api.post(f"{V}/auth/login", json={"email": world.users["staff"], "password": PASSWORD}).status_code == 401


def test_guessing_passwords_is_slowed_and_tells_nothing(api, world, db):
    wrong = api.post(f"{V}/auth/login", json={"email": world.users["staff"], "password": "not-the-password"})
    nobody = api.post(f"{V}/auth/login", json={"email": "nobody@example.test", "password": "not-the-password"})
    assert wrong.status_code == nobody.status_code == 401 and wrong.json() == nobody.json()
    # A failed sign-in to a real account is on the manager's audit trail; one to a made-up address writes nothing.
    actions = [a.action for a in db.scalars(select(AuditLog))]
    assert actions.count("login.failed") == 1
    # Many addresses from one place: the place is stopped, including for a right password.
    auth_router._failures.clear()
    auth_router._failures_by_ip.clear()
    for i in range(auth_router.IP_LOCK_AFTER):
        assert api.post(f"{V}/auth/login", json={"email": f"guess{i}@example.test", "password": "x"}).status_code == 401
    assert api.post(f"{V}/auth/login", json={"email": world.users["admin"], "password": PASSWORD}).status_code == 429
    # ... and it passes: the window is five minutes.
    for stamps in auth_router._failures_by_ip.values():
        stamps[:] = [t - auth_router.IP_WINDOW_SECONDS - 1 for t in stamps]
    assert api.post(f"{V}/auth/login", json={"email": world.users["admin"], "password": PASSWORD}).status_code == 200
    # The time taken does not give away which addresses exist: both paths check a password hash.
    def took(email: str) -> float:
        auth_router._failures.clear()
        auth_router._failures_by_ip.clear()
        t0 = time.perf_counter()
        api.post(f"{V}/auth/login", json={"email": email, "password": "not-the-password"})
        return time.perf_counter() - t0
    real = min(took(world.users["therapist"]) for _ in range(3))
    made_up = min(took(f"nobody{i}@example.test") for i in range(3))
    assert made_up > real * 0.5, (real, made_up)


def test_password_rules():
    assert password_problem("short") is not None
    assert password_problem("1234567890") is not None
    assert password_problem("aaaaaaaaaaaa") is not None
    assert password_problem("meiling-2026-x", email="meiling@example.test") is not None
    assert password_problem("correct horse battery") is None
    assert password_problem("好記的一句話也可以當密碼") is None


def test_changing_a_password_ends_every_other_sign_in(api, world):
    old = world.h("therapist")
    body = {"currentPassword": PASSWORD, "newPassword": "a-new-and-longer-password"}
    assert api.post(f"{V}/auth/password", json=body | {"currentPassword": "wrong"}, headers=old).status_code == 403
    assert api.post(f"{V}/auth/password", json=body | {"newPassword": "short"}, headers=old).status_code == 422
    assert api.post(f"{V}/auth/password", json=body | {"newPassword": PASSWORD}, headers=old).status_code == 422
    assert api.post(f"{V}/auth/password", json=body).status_code == 401
    time.sleep(1.1)  # sign-in times are whole seconds
    r = api.post(f"{V}/auth/password", json=body, headers=old)
    assert r.status_code == 200, r.text
    fresh = {"Authorization": f"Bearer {r.json()['token']}"}
    assert api.get(f"{V}/clients", headers=old).status_code == 401
    assert api.get(f"{V}/clients", headers=fresh).status_code == 200
    assert api.post(f"{V}/auth/login", json={"email": world.users["therapist"], "password": PASSWORD}).status_code == 401
    assert api.post(f"{V}/auth/login", json={"email": world.users["therapist"], "password": body["newPassword"]}).status_code == 200
    # Five wrong tries at the current password and the form stops answering for a minute.
    for _ in range(5):
        assert api.post(f"{V}/auth/password", json={"currentPassword": "wrong", "newPassword": "another-long-password"}, headers=fresh).status_code == 403
    assert api.post(f"{V}/auth/password", json={"currentPassword": body["newPassword"], "newPassword": "another-long-password"}, headers=fresh).status_code == 429


def test_a_password_someone_else_chose_only_lets_you_choose_your_own(api, world, db):
    admin = world.h("admin")
    first = "first-password-from-the-manager"
    made = api.post(f"{V}/users", json={"email": "new@example.test", "displayName": "阿明", "role": "staff", "password": first}, headers=admin)
    assert made.status_code == 201, made.text
    r = api.post(f"{V}/auth/login", json={"email": "new@example.test", "password": first})
    assert r.status_code == 200 and r.json()["user"]["mustChangePassword"] is True
    h = {"Authorization": f"Bearer {r.json()['token']}"}
    # Nothing else answers until the person has chosen a password.
    assert api.get(f"{V}/today", headers=h).status_code == 403
    assert api.get(f"{V}/clients", headers=h).status_code == 403
    assert api.get(f"{V}/auth/me", headers=h).status_code == 200
    r = api.post(f"{V}/auth/password", json={"currentPassword": first, "newPassword": "my-own-long-password"}, headers=h)
    assert r.status_code == 200 and r.json()["user"]["mustChangePassword"] is False
    h = {"Authorization": f"Bearer {r.json()['token']}"}
    assert api.get(f"{V}/today", headers=h).status_code == 200

    # Forgotten password: the manager issues a one-time password, shown once.
    uid = made.json()["id"]
    assert api.post(f"{V}/users/{uid}/reset-password", headers=world.h("therapist")).status_code == 403
    assert api.post(f"{V}/users/{uid}/reset-password", headers=World(api, name="另一家機構").h("admin")).status_code == 404
    me = db.scalar(select(User.id).where(User.email == world.users["admin"]))
    assert api.post(f"{V}/users/{me}/reset-password", headers=admin).status_code == 409
    time.sleep(1.1)
    r = api.post(f"{V}/users/{uid}/reset-password", headers=admin)
    assert r.status_code == 200
    temporary = r.json()["temporaryPassword"]
    assert re.fullmatch(r"[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}", temporary)
    assert api.get(f"{V}/today", headers=h).status_code == 401  # the sign-in from before the reset
    assert api.post(f"{V}/auth/login", json={"email": "new@example.test", "password": "my-own-long-password"}).status_code == 401
    r = api.post(f"{V}/auth/login", json={"email": "new@example.test", "password": temporary})
    assert r.status_code == 200 and r.json()["user"]["mustChangePassword"] is True
    h = {"Authorization": f"Bearer {r.json()['token']}"}
    assert api.get(f"{V}/today", headers=h).status_code == 403
    # The one-time password is in nobody's audit trail; that a reset happened is.
    entries = api.get(f"{V}/audit", headers=admin).json()["entries"]
    assert any(e["action"] == "user.password.reset" for e in entries)
    assert temporary not in json.dumps(entries)
    rows = [json.dumps(a.detail) for a in db.scalars(select(AuditLog))]
    assert not any(temporary in row or first in row for row in rows)


def test_what_reaches_elders_is_the_therapists_to_change(api, world):
    """Two doors that the table above shows as open to the manager, and what is behind them."""
    admin, ot = world.h("admin"), world.h("therapist")
    # A clinical value: the therapist's alone.
    assert api.put(f"{V}/settings/params/comp.headDown.red", json={"value": None}, headers=admin).status_code == 403
    assert api.put(f"{V}/settings/params/comp.headDown.red", json={"value": None}, headers=ot).status_code == 200
    # A timing value with no clinical meaning: the manager may set it.
    assert api.put(f"{V}/settings/params/prompt.waitMs", json={"value": None}, headers=admin).status_code == 200
    # A feature that elders see or hear: the therapist's alone. One that they do not: the manager may switch it.
    assert api.put(f"{V}/settings/features/aiCoach", json={"enabled": False}, headers=admin).status_code == 403
    assert api.put(f"{V}/settings/features/trends", json={"enabled": False}, headers=admin).status_code == 200
