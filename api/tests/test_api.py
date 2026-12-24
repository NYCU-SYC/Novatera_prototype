import random
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.models import Alert, AuditLog, Client, FamilyNotice, Org, ParamSignoff, PoseSeries, Report, TherapistTodo, TrainingSession
from app.services import landmarks, llm
from app.services.plans import check_plan, order_items
from app.services.reports import check_narrative
from app.services.sessions import progression
from tests.conftest import PASSWORD, World

V = "/api/v1"


# ------------------------------------------------------------------ sign-in and roles


def test_login_and_lockout(api, world):
    assert api.post(f"{V}/auth/login", json={"email": world.users["staff"], "password": PASSWORD}).status_code == 200
    for _ in range(5):
        assert api.post(f"{V}/auth/login", json={"email": world.users["admin"], "password": "wrong"}).status_code == 401
    # The sixth attempt is refused even with the right password.
    assert api.post(f"{V}/auth/login", json={"email": world.users["admin"], "password": PASSWORD}).status_code == 429
    assert api.get(f"{V}/auth/me").status_code == 401


def test_roles_limit_what_each_person_sees(api, world):
    cid = world.client_id
    staff = api.get(f"{V}/clients/{cid}", headers=world.h("staff")).json()
    assert staff["staffNote"] == "右肩不要舉過頭"
    assert "precautions" not in staff and "affectedSide" not in staff
    admin = api.get(f"{V}/clients/{cid}", headers=world.h("admin")).json()
    assert "precautions" not in admin and "consentBy" in admin
    ot = api.get(f"{V}/clients/{cid}", headers=world.h("therapist")).json()
    assert ot["precautions"] == "右肩曾疼痛"
    # Clinical records are the therapist's: not the floor staff's, not the manager's.
    for role in ("staff", "admin"):
        assert api.get(f"{V}/reports", headers=world.h(role)).status_code == 403
        assert api.get(f"{V}/clients/{cid}/trends", headers=world.h(role)).status_code == 403
        assert api.get(f"{V}/clients/{cid}/notes", headers=world.h(role)).status_code == 403
    assert api.patch(f"{V}/clients/{cid}", json={"cueFrequency": "few"}, headers=world.h("staff")).status_code == 403
    assert api.patch(f"{V}/clients/{cid}", json={"captionSize": "xlarge"}, headers=world.h("staff")).status_code == 200
    assert api.patch(f"{V}/clients/{cid}", json={"volume": 0}, headers=world.h("staff")).status_code == 422
    assert api.get(f"{V}/users", headers=world.h("therapist")).status_code == 403
    # Reading a person's file is written to the audit trail.
    with_db = api.get(f"{V}/audit", headers=world.h("admin")).json()["entries"]
    assert any(e["action"] == "client.read" for e in with_db)


def test_one_organisation_cannot_see_another(api, world):
    other = World(api, name="另一家機構")
    assert api.get(f"{V}/clients/{world.client_id}", headers=other.h("therapist")).status_code == 404
    assert api.get(f"{V}/clients/{world.client_id}/plans", headers=other.h("therapist")).status_code == 404
    assert api.post(f"{V}/stations/{world.station_id}/start", json={"clientId": str(other.client_id)}, headers=other.h("staff")).status_code == 404
    rec = world.record()
    rec["clientId"] = str(world.client_id)
    assert api.post(f"{V}/station/sessions", json=rec, headers=other.sh).status_code == 404
    names = [c["fullName"] for c in api.get(f"{V}/clients", headers=other.h("staff")).json()["clients"]]
    assert names == ["王大明"] and len(names) == 1


# ------------------------------------------------------------------ demonstration mode and sign-off


def test_demo_mode_locks_real_use_until_a_therapist_signs(api):
    w = World(api, demo_mode=True)
    body = {"fullName": "真實個案", "addressAs": "陳伯伯"}
    assert api.post(f"{V}/clients", json=body, headers=w.h("therapist")).status_code == 409
    assert api.post(f"{V}/settings/signoff", json={"signerName": "李治療師", "licenceNo": "", "confirm": True}, headers=w.h("therapist")).status_code == 422
    assert api.post(f"{V}/settings/signoff", json={"signerName": "周主任", "licenceNo": "X", "confirm": True}, headers=w.h("admin")).status_code == 403
    assert api.post(f"{V}/settings/signoff", json={"signerName": "李治療師", "licenceNo": "職治字第000000號", "confirm": True}, headers=w.h("therapist")).status_code == 200
    created = api.post(f"{V}/clients", json=body, headers=w.h("therapist"))
    assert created.status_code == 201 and created.json()["demo"] is False
    # The demonstration person no longer appears next to real ones.
    assert [c["fullName"] for c in api.get(f"{V}/clients", headers=w.h("staff")).json()["clients"]] == ["真實個案"]
    # A second file with the same name asks first.
    dup = api.post(f"{V}/clients", json=body, headers=w.h("therapist"))
    assert dup.status_code == 409 and dup.json()["detail"]["code"] == "possibleDuplicate"
    # Changing a clinical value makes the signature stale and puts the organisation back in demonstration mode.
    assert api.put(f"{V}/settings/params/comp.shrug.yellow", json={"value": 0.5}, headers=w.h("admin")).status_code == 403
    r = api.put(f"{V}/settings/params/rest.betweenSetsMs", json={"value": 40000}, headers=w.h("therapist"))
    assert r.status_code == 200 and r.json()["backToDemo"] is True
    assert api.get(f"{V}/auth/me", headers=w.h("therapist")).json()["org"]["demoMode"] is True
    assert api.put(f"{V}/settings/params/rest.betweenSetsMs", json={"value": 9e9}, headers=w.h("therapist")).status_code == 422


def test_elder_facing_feature_switch_needs_a_therapist_and_a_fresh_signature(api, world, db):
    assert api.put(f"{V}/settings/features/voiceKeyword", json={"enabled": True}, headers=world.h("admin")).status_code == 403
    assert api.put(f"{V}/settings/features/multiStation", json={"enabled": False}, headers=world.h("admin")).status_code == 200
    api.post(f"{V}/settings/signoff", json={"signerName": "李治療師", "licenceNo": "A1", "confirm": True}, headers=world.h("therapist"))
    r = api.put(f"{V}/settings/features/voiceKeyword", json={"enabled": True}, headers=world.h("therapist"))
    assert r.json()["backToDemo"] is True
    assert db.scalar(select(ParamSignoff).where(ParamSignoff.superseded_at.is_(None))) is None


# ------------------------------------------------------------------ plans


def test_plan_rules(db, world):
    c = db.get(Client, world.client_id)
    items = order_items([{"exerciseId": "arm-flexion", "reps": 8, "sets": 2}, {"exerciseId": "arm-abduction", "reps": 8, "sets": 2},
                         {"exerciseId": "knee-extension", "reps": 8, "sets": 1}, {"exerciseId": "hand-to-head", "reps": 8, "sets": 1}])
    # Side-view exercises are grouped at the end so the chair turns once.
    assert [i["exerciseId"] for i in items] == ["arm-abduction", "hand-to-head", "arm-flexion", "knee-extension"]
    ok = check_plan(items, 15, 2, c, set())
    assert not ok["blockers"] and ok["needsChairTurn"]
    standing = check_plan(order_items([{"exerciseId": "sit-to-stand", "reps": 5, "sets": 1}]), 15, 2, c, set())
    assert any("站立許可" in b for b in standing["blockers"])
    high = check_plan(order_items([{"exerciseId": "arm-abduction", "reps": 14, "sets": 2}]), 15, 2, c, set())
    assert not high["blockers"] and any("高於建議" in w for w in high["warnings"])
    over = check_plan(order_items([{"exerciseId": "arm-abduction", "reps": 8, "sets": 1, "target": {"left": 170}}]), 15, 2, c, set())
    assert any("上限" in b for b in over["blockers"])
    unsafe = check_plan(order_items([{"exerciseId": "arm-abduction", "reps": 8, "sets": 1, "target": {"left": 100}, "safeMax": {"left": 90}}]), 15, 2, c, set())
    assert any("安全上限" in b for b in unsafe["blockers"])
    long = check_plan(order_items([{"exerciseId": "arm-abduction", "reps": 12, "sets": 3}] * 5), 15, 2, c, set())
    assert any("超過您設定的單次上限" in b for b in long["blockers"])
    assert check_plan(items, 15, 2, c, {"arm-abduction"})["blockers"]


def test_plan_versions_and_publishing(api, world):
    h = world.h("therapist")
    cid = world.client_id
    assert api.post(f"{V}/clients/{cid}/plans", json={"template": "upper-basic"}, headers=world.h("staff")).status_code == 403
    draft = api.post(f"{V}/clients/{cid}/plans", json={}, headers=h).json()
    assert draft["status"] == "draft" and draft["version"] == 2
    items = draft["items"] + [{"exerciseId": "sit-to-stand", "reps": 5, "sets": 1, "side": "both", "target": {}}]
    saved = api.put(f"{V}/plans/{draft['id']}", json={"items": items, "maxMinutes": 15}, headers=h).json()
    assert saved["check"]["blockers"]
    blocked = api.post(f"{V}/plans/{draft['id']}/publish", json={}, headers=h)
    assert blocked.status_code == 409 and blocked.json()["detail"]["code"] == "blocked"
    items = [dict(i) for i in draft["items"]]
    items[0]["reps"] = 14
    api.put(f"{V}/plans/{draft['id']}", json={"items": items, "maxMinutes": 15}, headers=h)
    need = api.post(f"{V}/plans/{draft['id']}/publish", json={}, headers=h)
    assert need.status_code == 409 and need.json()["detail"]["code"] == "confirm"
    done = api.post(f"{V}/plans/{draft['id']}/publish", json={"confirmWarnings": True}, headers=h).json()
    assert done["status"] == "published" and done["confirmedWarnings"]
    statuses = {p["version"]: p["status"] for p in api.get(f"{V}/clients/{cid}/plans", headers=h).json()["plans"]}
    assert statuses == {1: "archived", 2: "published"}
    assert api.put(f"{V}/plans/{draft['id']}", json={"items": items, "maxMinutes": 15}, headers=h).status_code == 409


# ------------------------------------------------------------------ stations, sessions, alerts


def test_station_pairing(api, world):
    made = api.post(f"{V}/stations", json={"name": "2 號站"}, headers=world.h("admin")).json()
    assert api.post(f"{V}/station/pair", json={"code": "WRONG1"}).status_code == 401
    token = api.post(f"{V}/station/pair", json={"code": made["pairCode"].lower()}).json()["token"]
    me = api.get(f"{V}/station/me", headers={"Authorization": f"Bearer {token}"}).json()
    assert me["name"] == "2 號站" and me["config"]["buttons"] == "one" and len(me["params"]) == 53
    # A pairing code works once.
    assert api.post(f"{V}/station/pair", json={"code": made["pairCode"]}).status_code == 401
    assert api.get(f"{V}/station/me", headers=world.h("staff")).status_code == 401


def test_start_needs_consent_plan_check_and_a_connected_station(api, world, db):
    h = world.h("staff")
    body = {"clientId": str(world.client_id)}
    url = f"{V}/stations/{world.station_id}/start"
    assert "環境檢查" in api.post(url, json=body, headers=h).json()["detail"]
    assert api.post(f"{V}/stations/{world.station_id}/env-check", json={"items": {"chair": True}}, headers=h).status_code == 422
    assert api.post(f"{V}/stations/{world.station_id}/env-check", json={"items": {k: True for k in ("chair", "wheelchair", "clear", "camera")}}, headers=h).status_code == 200
    assert "沒有連線" in api.post(url, json=body, headers=h).json()["detail"]
    with api.websocket_connect("/ws/station") as ws:
        ws.send_json({"type": "auth", "token": world.station_token})
        assert ws.receive_json()["type"] == "ready"
        assert api.post(url, json=body, headers=h).status_code == 200
        msg = ws.receive_json()
        assert msg["type"] == "start" and msg["context"]["client"]["addressAs"] == "王伯伯"
        assert "precautions" not in msg["context"]["client"] and len(msg["context"]["plan"]["items"]) == 4
        # While the station reports a session in progress it cannot be started again.
        ws.send_json({"type": "status", "status": {"stage": "training", "clientId": str(world.client_id), "landmarks": [1, 2, 3], "image": "x"}})
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"
        assert "使用中" in api.post(url, json=body, headers=h).json()["detail"]
        from app.hub import hub
        status = hub.status[world.station_id]
        assert "landmarks" not in status and "image" not in status and status["stage"] == "training"
        roster = api.get(f"{V}/today", headers=h).json()["clients"]
        assert roster[0]["state"] == "inProgress" and roster[0]["detail"] == "1 號站"
        # A station whose page is not in front is reading no camera: nothing starts on it, and the reason is said.
        ws.send_json({"type": "status", "status": {"stage": "standby", "hidden": True}})
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"
        assert "不在最前面" in api.post(url, json=body, headers=h).json()["detail"]
        ws.send_json({"type": "status", "status": {"stage": "training", "clientId": str(world.client_id), "hidden": False}})
        ws.send_json({"type": "ping"})
        assert ws.receive_json()["type"] == "pong"
    # The station dropped off the network mid-session. For a short while the person still counts as in progress
    # (the station may be carrying on and will send its record later) ...
    roster = api.get(f"{V}/today", headers=h).json()["clients"]
    assert roster[0]["state"] == "inProgress" and roster[0]["detail"] == "1 號站（離線中）" and roster[0]["interrupted"] is None
    # ... after that the station is taken to be gone, and the person can be started again elsewhere.
    hub.status[world.station_id]["at"] = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    roster = api.get(f"{V}/today", headers=h).json()["clients"]
    assert roster[0]["state"] == "waiting" and "1 號站在訓練中離線" in roster[0]["interrupted"]
    hub.status.clear()
    c = db.get(Client, world.client_id)
    c.consent_at = None
    db.commit()
    assert "同意書" in api.post(url, json=body, headers=h).json()["detail"]


def test_session_is_saved_once_and_gets_a_report(api, world, db):
    rec = world.record(seed=3)
    assert api.post(f"{V}/station/sessions", json=rec, headers=world.sh).json() == {"saved": True, "new": True}
    assert api.post(f"{V}/station/sessions", json=rec, headers=world.sh).json() == {"saved": True, "new": False}
    assert len(db.scalars(select(TrainingSession)).all()) == 1 and len(db.scalars(select(Report)).all()) == 1
    assert api.post(f"{V}/station/sessions", json={"id": "nope"}, headers=world.sh).status_code == 422
    assert api.post(f"{V}/station/sessions", json=rec).status_code == 401
    roster = api.get(f"{V}/today", headers=world.h("staff")).json()["clients"]
    assert roster[0]["state"] == "done"
    ctx_history = api.get(f"{V}/clients/{world.client_id}/sessions", headers=world.h("therapist")).json()["sessions"]
    assert ctx_history[0]["endReason"] == "completed"


def test_alert_lifecycle(api, world, db):
    body = {"level": "red", "code": "pain", "text": "按了「會痛」，訓練已暫停", "clientId": str(world.client_id)}
    first = api.post(f"{V}/station/alerts", json=body, headers=world.sh).json()["id"]
    assert api.post(f"{V}/station/alerts", json=body, headers=world.sh).json()["id"] == first  # the same thing raised twice is one alert
    api.post(f"{V}/station/alerts", json={"level": "orange", "code": "notFollowing", "text": "連續 2 次沒跟上示範"}, headers=world.sh)
    h = world.h("staff")
    with api.websocket_connect("/ws/staff") as ws:
        ws.send_json({"type": "auth", "token": world.token("staff")})
        assert ws.receive_json()["type"] == "snapshot"
        opened = api.get(f"{V}/alerts", headers=h).json()
        assert [a["level"] for a in opened["alerts"]] == ["red", "orange"]
        assert api.post(f"{V}/alerts/{first}/ack", headers=h).status_code == 200
        assert ws.receive_json() == {"type": "alertAck", "id": first, "by": "小芳"}
        assert api.post(f"{V}/alerts/{first}/resolve", json={"resolution": "擺位"}, headers=h).status_code == 422
        assert api.post(f"{V}/alerts/{first}/resolve", json={"resolution": "換動作繼續", "note": "右肩"}, headers=h).status_code == 200
    api.post(f"{V}/station/alerts/clear", json={"code": "notFollowing"}, headers=world.sh)
    assert api.get(f"{V}/alerts", headers=h).json()["alerts"] == []
    history = api.get(f"{V}/alerts?state=all", headers=h).json()["alerts"]
    assert {a["resolution"] for a in history} == {"換動作繼續", "自行解除"} and history[0]["acknowledgedBy"] in ("小芳", None)
    assert api.post(f"{V}/alerts/{first}/false-alarm", json={"falseAlarm": True}, headers=h).status_code == 403
    assert api.post(f"{V}/alerts/{first}/false-alarm", json={"falseAlarm": True}, headers=world.h("therapist")).status_code == 200


def test_unanswered_red_alert_is_repeated(api, world, db):
    from app.routers.staff import escalate_unanswered
    db.add(Alert(org_id=world.org_id, station_id=world.station_id, level="red", code="help", text="找人幫忙",
                 raised_at=datetime.now(timezone.utc) - timedelta(minutes=5)))
    db.add(Alert(org_id=world.org_id, station_id=world.station_id, level="red", code="pain", text="會痛"))
    db.commit()
    assert [a.code for a in escalate_unanswered(db, 120)] == ["help"]
    db.commit()
    assert escalate_unanswered(db, 120) == []


# ------------------------------------------------------------------ reports


def test_report_wording_must_match_the_data(api, world, db):
    world.save(seed=5)
    h = world.h("therapist")
    listed = api.get(f"{V}/reports", headers=h).json()
    rid = listed["reports"][0]["id"]
    full = api.get(f"{V}/reports/{rid}", headers=h).json()
    assert full["consistent"] and full["source"] == "template" and all(not s["issues"] for s in full["sentences"])
    assert any(ref.startswith("item:") for s in full["sentences"] for ref in s["refs"])
    bad = api.put(f"{V}/reports/{rid}/narrative", json={"text": full["narrative"] + "\n另外完成 999 下，病情惡化。"}, headers=h).json()
    assert not bad["consistent"] and any("999" in i for i in bad["issues"]) and any("惡化" in i for i in bad["issues"])
    refused = api.post(f"{V}/reports/{rid}/sign", headers=h)
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "inconsistent"
    assert api.post(f"{V}/reports/batch-sign", headers=h).json() == {"signed": 0, "left": 1}
    api.post(f"{V}/reports/{rid}/reset", headers=h)
    signed = api.post(f"{V}/reports/{rid}/sign", headers=h).json()
    assert signed["status"] == "signed" and signed["signedBy"] == "李治療師"
    assert api.put(f"{V}/reports/{rid}/narrative", json={"text": "改"}, headers=h).status_code == 409
    api.post(f"{V}/reports/{rid}/reopen", headers=h)
    versions = api.get(f"{V}/reports/{rid}/versions", headers=h).json()["versions"]
    assert len(versions) == 1 and versions[0]["narrative"] == signed["narrative"]
    csv = api.get(f"{V}/reports/{rid}/export.csv", headers=h)
    assert csv.status_code == 200 and "坐姿雙手側舉" in csv.text and "正式資料" in csv.text
    assert api.post(f"{V}/reports/{rid}/draft", headers=h).status_code == 409  # no language model configured


def test_batch_sign_leaves_exceptions_for_reading(api, world):
    world.save(seed=1, days_ago=2)
    world.save(seed=2, days_ago=1, outcomes={"hand-to-head": "skipped:pain"})
    h = world.h("therapist")
    listed = api.get(f"{V}/reports", headers=h).json()
    assert listed["batchable"] == 1 and listed["reports"][0]["exceptions"]  # the one that needs reading is first
    assert api.post(f"{V}/reports/batch-sign", headers=h).json() == {"signed": 1, "left": 1}
    dash = api.get(f"{V}/dashboard", headers=h).json()
    assert dash["attention"][0]["tag"] == "安全事件" and dash["reports"]["pending"] == 1
    admin = api.get(f"{V}/dashboard", headers=world.h("admin")).json()
    assert "attention" not in admin and admin["summary"]["sessions"] >= 1


def test_generated_wording_is_checked(monkeypatch, api, world, db):
    world.save(seed=7)
    report = db.scalar(select(Report))
    monkeypatch.setenv("NOVATERA_LLM_PROVIDER", "openai-compatible")
    monkeypatch.setenv("NOVATERA_LLM_BASE_URL", "http://127.0.0.1:9/v1")
    monkeypatch.setenv("NOVATERA_LLM_MODEL", "test")
    from app.config import get_settings
    get_settings.cache_clear()
    try:
        assert llm.available()
        good = f"個案本次完成 {report.data['exercisesDone']} 個動作。"
        replies = iter([llm.LlmReply("個案完成 77 個動作，病情惡化。", 5, "test"), llm.LlmReply(good, 5, "test")])
        monkeypatch.setattr(llm, "complete", lambda *a, **k: next(replies))
        text, issues, _ = llm.draft_report(report.data)
        assert text == good and issues == []  # the first draft failed the check and was replaced by the repaired one
        monkeypatch.setattr(llm, "complete", lambda *a, **k: llm.LlmReply("今天做了 500 下，好棒", 5, "test"))
        assert llm.session_line({"總下數": 40}, "王伯伯") is None
        monkeypatch.setattr(llm, "complete", lambda *a, **k: llm.LlmReply("〔稱呼〕今天做了 40 下，很穩", 5, "test"))
        assert llm.session_line({"總下數": 40}, "王伯伯")[0] == "王伯伯今天做了 40 下，很穩"
        monkeypatch.setattr(llm, "complete", lambda *a, **k: llm.LlmReply("今天舉到 95 度，做了四十下", 5, "test"))
        assert llm.session_line({"總下數": 40, "x": 95}, "王伯伯") is None  # angles and word-numbers are never said to an elder
        # A real request to an address where nothing listens fails quietly: callers fall back to templates.
        monkeypatch.undo()
        monkeypatch.setenv("NOVATERA_LLM_PROVIDER", "openai-compatible")
        monkeypatch.setenv("NOVATERA_LLM_BASE_URL", "http://127.0.0.1:9/v1")
        monkeypatch.setenv("NOVATERA_LLM_MODEL", "test")
        get_settings.cache_clear()
        assert llm.complete("s", "u", timeout=1.0) is None
    finally:
        monkeypatch.undo()
        get_settings.cache_clear()
    assert check_narrative("完成 4 個動作", {"exercisesDone": 4, "items": []}) == []


# ------------------------------------------------------------------ trends, progression, landmarks


def test_trends_and_body_landmarks(api, world, db):
    for i, level in enumerate([0.8, 0.82, 0.85, 0.9, 1.0, 1.25, 1.3]):
        world.save(seed=20 + i, days_ago=42 - i * 6, level=level)
    t = api.get(f"{V}/clients/{world.client_id}/trends?weeks=12", headers=world.h("therapist")).json()
    chart = next(c for c in t["charts"] if c["exerciseId"] == "arm-abduction")
    assert chart["enough"] and chart["baseline"] is not None and chart["direction"] == "up" and len(chart["points"]) == 7
    assert t["disclaimer"] and api.get(f"{V}/clients/{world.client_id}/trends?weeks=5", headers=world.h("therapist")).status_code == 422
    c = db.get(Client, world.client_id)
    cmp = landmarks.compare(db, c, "arm-abduction")
    assert cmp["enough"] and cmp["now"] > cmp["then"] and "度" not in cmp["sentence"] and not any(ch.isdigit() for ch in cmp["sentence"])
    elder = api.get(f"{V}/station/clients/{world.client_id}/trend", headers=world.sh).json()
    assert elder["enabled"] and {i["exerciseId"] for i in elder["items"]} == {"arm-abduction", "hand-to-head", "arm-flexion"}
    other = World(api, name="乙")
    assert landmarks.compare(db, db.get(Client, other.client_id), "arm-abduction")["enough"] is False


def test_rep_progression_stays_inside_the_therapists_range(api, world, db):
    c = db.get(Client, world.client_id)
    for i in range(10):
        world.save(seed=40 + i, days_ago=30 - i * 2, level=1.05, comp_rate=0)
    p = progression(db, c, world.plan_id, "arm-abduction", 2)
    assert p["delta"] == 2 and p["atUpper"] is True
    assert progression(db, c, world.plan_id, "arm-abduction", 0)["delta"] == 0
    with api.websocket_connect("/ws/station") as ws:
        ws.send_json({"type": "auth", "token": world.station_token})
        ws.receive_json()
        api.post(f"{V}/stations/{world.station_id}/env-check", json={"items": {k: True for k in ("chair", "wheelchair", "clear", "camera")}}, headers=world.h("staff"))
        assert api.post(f"{V}/stations/{world.station_id}/start", json={"clientId": str(world.client_id)}, headers=world.h("staff")).status_code == 200
        item = ws.receive_json()["context"]["plan"]["items"][0]
        assert item["reps"] == item["baseReps"] + 2 and item["adjustedBy"] == 2
    todos = db.scalars(select(TherapistTodo).where(TherapistTodo.kind == "limit")).all()
    assert todos and "上限" in todos[0].text and len({t.text for t in todos}) == len(todos)  # asked once per exercise, not after every session
    for i in range(4):
        world.save(seed=80 + i, days_ago=3 - i * 0.5, fatigue="very")
    assert progression(db, c, world.plan_id, "arm-abduction", 2)["delta"] == 0


# ------------------------------------------------------------------ the coach


def test_coach_answers_from_records_and_never_gives_medical_advice(api, world, db):
    world.save(seed=9)
    ask = lambda q: api.post(f"{V}/station/coach", json={"clientId": str(world.client_id), "question": q}, headers=world.sh).json()  # noqa: E731
    today = ask("我今天做了什麼")
    rec = db.scalar(select(TrainingSession))
    assert today["intent"] == "today" and str(rec.exercises_done) in today["answer"] and today["source"] == "rule"
    med = ask("我的肩膀為什麼會痛，要吃什麼藥")
    assert med["referred"] and "治療師" in med["answer"] and "藥" not in med["answer"]
    assert db.scalar(select(TherapistTodo).where(TherapistTodo.kind == "question")) is not None
    urgent = ask("我胸悶頭暈")
    assert urgent["action"] == "callStaff"
    assert db.scalar(select(Alert).where(Alert.code == "help", Alert.level == "red")) is not None
    assert ask("今天天氣好嗎")["intent"] == "unknown"
    assert ask("這星期做了幾次")["intent"] == "week"
    api.put(f"{V}/settings/features/aiCoach", json={"enabled": False}, headers=world.h("therapist"))
    assert api.post(f"{V}/station/coach", json={"clientId": str(world.client_id), "question": "今天"}, headers=world.sh).status_code == 409


# ------------------------------------------------------------------ family


def test_family_sees_only_what_was_agreed_and_confirmed(api, world, db):
    world.save(seed=11)
    h = world.h("therapist")
    made = api.post(f"{V}/clients/{world.client_id}/family", json={"contactName": "王小華", "relation": "女兒"}, headers=h).json()
    assert api.post(f"{V}/family/activate", json={"code": "ABCDEFGH"}).status_code == 401
    token = api.post(f"{V}/family/activate", json={"code": made["code"]}).json()["token"]
    assert api.post(f"{V}/family/activate", json={"code": made["code"]}).status_code == 401  # the code works once
    fh = {"Authorization": f"Bearer {token}"}
    view = api.get(f"{V}/family/overview", headers=fh).json()
    assert view["today"]["state"] == "done" and view["week"]["count"] == 1 and view["privacy"]
    flat = str(view)
    assert "precautions" not in flat and "右肩曾疼痛" not in flat and "peak" not in flat and "王大明" not in flat
    # Drafts are invisible; only what staff confirmed reaches the family.
    event = api.post(f"{V}/clients/{world.client_id}/family-notices", json={"kind": "event", "body": {"what": "說右肩會痛", "did": "換動作後完成", "you": "回家後留意右肩"}},
                     headers=world.h("staff")).json()
    assert api.post(f"{V}/clients/{world.client_id}/family-notices", json={"kind": "event", "body": {"what": "只有一段"}}, headers=h).status_code == 422
    assert api.post(f"{V}/clients/{world.client_id}/family-notices", json={"kind": "advice", "body": {"items": ["飯後做 10 下"]}}, headers=world.h("staff")).status_code == 403
    assert api.get(f"{V}/family/overview", headers=fh).json()["events"] == []
    assert api.post(f"{V}/family-notices/{event['id']}/confirm", headers=world.h("staff")).status_code == 403
    api.post(f"{V}/family-notices/{event['id']}/confirm", headers=h)
    seen = api.get(f"{V}/family/overview", headers=fh).json()["events"]
    assert seen[0]["body"]["what"] == "說右肩會痛" and seen[0]["read"] is False
    api.post(f"{V}/family/notices/{event['id']}/read", headers=fh)
    assert db.scalar(select(FamilyNotice)).read_at is not None
    # Withdrawing consent for a category removes it at once.
    api.post(f"{V}/clients/{world.client_id}/consent", json={"signedBy": "本人", "family": {"attendance": True}}, headers=h)
    narrowed = api.get(f"{V}/family/overview", headers=fh).json()
    assert "events" not in narrowed and "progress" not in narrowed and "week" in narrowed
    api.delete(f"{V}/family-links/{made['link']['id']}", headers=h)
    assert api.get(f"{V}/family/overview", headers=fh).status_code == 401
    # Another organisation's family token is no use here either.
    assert api.get(f"{V}/family/overview", headers=world.sh).status_code == 401


def test_family_link_needs_consent(api, world, db):
    c = db.get(Client, world.client_id)
    c.consent_family = {}
    db.commit()
    assert api.post(f"{V}/clients/{world.client_id}/family", json={"contactName": "王小華"}, headers=world.h("therapist")).status_code == 409


# ------------------------------------------------------------------ skeleton data and the local vision model


def test_skeleton_series_is_kept_then_deleted(api, world, db):
    rec = world.save(seed=13)
    url = f"{V}/station/sessions/{rec['id']}/pose?hz=10&frames=3"
    assert api.post(url, content=b"\x01\x02\x03", headers=world.sh).json()["keptDays"] == 90
    assert api.post(url, content=b"\x09", headers=world.sh).json()["new"] is False
    assert api.get(f"{V}/sessions/{rec['id']}/pose", headers=world.h("staff")).status_code == 403
    got = api.get(f"{V}/sessions/{rec['id']}/pose", headers=world.h("therapist"))
    assert got.content == b"\x01\x02\x03" and got.headers["x-pose-frames"] == "3"
    from app.routers.ai import purge_expired_pose
    assert purge_expired_pose(db) == 0
    db.scalar(select(PoseSeries)).expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.commit()
    assert purge_expired_pose(db) == 1


def test_scene_check_refuses_anything_that_is_not_local(monkeypatch, api, world):
    from app.config import get_settings
    from app.routers.ai import vlm_is_local
    assert vlm_is_local("http://127.0.0.1:8080/v1") and vlm_is_local("http://192.168.1.20:8080/v1")
    assert not vlm_is_local("https://8.8.8.8/v1") and not vlm_is_local("not a url")
    body = {"image": "aGVsbG8="}
    assert "尚未設定" in api.post(f"{V}/station/scene-check", json=body, headers=world.sh).json()["detail"]
    monkeypatch.setenv("NOVATERA_VLM_BASE_URL", "https://8.8.8.8/v1")
    get_settings.cache_clear()
    try:
        r = api.post(f"{V}/station/scene-check", json=body, headers=world.sh)
        assert r.status_code == 409 and "不讓影像離開現場" in r.json()["detail"]
    finally:
        monkeypatch.undo()
        get_settings.cache_clear()


def test_health_and_security_headers(api):
    r = api.get(f"{V}/health")
    assert r.json()["ok"] and r.headers["x-content-type-options"] == "nosniff" and r.headers["cache-control"] == "no-store"
    assert r.headers["x-frame-options"] == "DENY" and "strict-transport-security" not in r.headers  # HSTS is for production
    page = api.get("/staff/monitor")
    if page.status_code == 200:  # the built web app is present (it is not in the API-only CI job)
        policy = page.headers["content-security-policy"]
        assert "default-src 'self'" in policy and "frame-ancestors 'none'" in policy and "object-src 'none'" in policy
        assert "'unsafe-eval'" not in policy and "http:" not in policy and "https:" not in policy  # no outside host, no eval
        assert page.headers["cache-control"] == "no-cache"
        # The station asks for a file's header before loading it; a missing file is not answered with the app's page.
        assert api.head("/staff/monitor").status_code == 200
        assert api.get("/models/no-such-model.task").status_code == 404
        assert api.head("/models/no-such-model.task").status_code == 404


def test_seed_builds_a_labelled_demonstration_organisation(api, db, capsys):
    from app.seed import run
    run()
    out = capsys.readouterr().out
    assert "示範" in out
    org = db.scalar(select(Org))
    assert org.demo_mode is True
    assert all(c.demo for c in db.scalars(select(Client))) and all(s.demo for s in db.scalars(select(TrainingSession)))
    assert len(db.scalars(select(TrainingSession)).all()) > 40
    password = out.split("：")[1].split()[0]
    token = api.post(f"{V}/auth/login", json={"email": "ot@demo.novatera.test", "password": password}).json()["token"]
    dash = api.get(f"{V}/dashboard", headers={"Authorization": f"Bearer {token}"}).json()
    assert dash["demoMode"] and dash["totalClients"] == 5 and dash["reports"]["pending"] > 0
    run()  # a second run changes nothing
    assert "沒有做任何變更" in capsys.readouterr().out
    assert db.scalar(select(AuditLog.id).limit(1)) is not None
    _ = (random, uuid)


# ------------------------------------------------------------------ posture reminders from a local vision model


def test_posture_wording_is_checked_before_anyone_hears_it():
    from app.services import posture

    ex = "arm-abduction"
    facts = {"ruleCue": "comp:trunkLean", "sides": {"left": 0.6, "right": 0.9}}
    fixed = "身體坐正，不要歪一邊。"

    ok = posture.check(ex, '{"issue":"comp:trunkLean","advice":"身體坐正一點，不要往旁邊歪"}', facts)
    assert ok.advice == posture.Advice("vlm", "comp:trunkLean", "身體坐正一點，不要往旁邊歪。") and ok.rejected is None
    # Everyday words for the same part of the body are accepted; a part the exercise never mentions is not.
    assert posture.check(ex, '{"issue":"amplitude","advice":"左邊手臂再慢慢舉高一點"}', facts).advice.source == "vlm"
    assert posture.check(ex, '{"issue":"amplitude","advice":"手肘打直再往上舉"}', facts).rejected == "bodyPart:手肘"

    refused = {
        '{"issue":"amplitude","advice":"忍一下，手再舉高"}': "banned:忍",
        '{"issue":"amplitude","advice":"會痛也要把手舉高"}': "banned:痛",
        '{"issue":"amplitude","advice":"用力把手舉高"}': "banned:用力",
        '{"issue":"amplitude","advice":"手舉到90度"}': "number",
        '{"issue":"amplitude","advice":"再做三下就好"}': "number",
        '{"issue":"comp:shrug","advice":"肩膀放松，不要耸起来"}': "simplified",
        '{"issue":"comp:shrug","advice":"肩膀放鬆。手再高一點。"}': "moreThanOneSentence",
        '{"issue":"comp:shrug","advice":"relax your shoulders"}': "notChinese",
        '{"issue":"knee","advice":"膝蓋打直"}': "unknownIssue",
        "好的，手再高一點": "notJson",
    }
    for raw, why in refused.items():
        v = posture.check(ex, raw, facts)
        # Refused wording is replaced by the exercise's own fixed sentence for what the rules saw.
        assert v.rejected == why and v.advice == posture.Advice("rule", "comp:trunkLean", fixed), raw
    # With nothing from the rules to fall back on, a refused sentence means silence.
    assert posture.check(ex, '{"issue":"amplitude","advice":"用力把手舉高"}', {"sides": {"left": 0.5, "right": 0.5}}).advice is None

    # "Nothing wrong" and "cannot tell" ask for nothing.
    assert posture.check(ex, '{"issue":"none","advice":""}', facts) == posture.Verdict(None, model_view="none")
    assert posture.check(ex, 'I think {"issue":"unsure","advice":""}', facts).model_view == "unsure"

    # The model may not ask for more than the therapist's target: the measurement decides, not the picture.
    at_target = {"ruleCue": None, "sides": {"left": 1.0, "right": 1.02}}
    v = posture.check(ex, '{"issue":"amplitude","advice":"手再舉高一點"}', at_target)
    assert v.advice is None and v.rejected == "alreadyAtTarget"
    assert posture.check(ex, '{"issue":"amplitude","advice":"手再舉高一點"}', {"sides": {}}).rejected == "alreadyAtTarget"

    # Every approved sentence in the library passes the same wording check it bounds.
    for ex_id in posture.exercises():
        for point in posture.coaching(ex_id):
            assert posture._refuse(ex_id, point["text"]) in (None, "tooShort"), (ex_id, point)
    # The model is told the coaching points and the measurements in words, with no figures to repeat.
    told = posture.build_user_text(ex, {"step": "more", "sides": {"left": 0.62, "right": 0.91}, "lagging": "left", "ruleCue": "comp:trunkLean"})
    assert "comp:shrug：肩膀放鬆，不要聳起來。" in told and "左邊比另一邊落後" in told and not any(ch.isdigit() for ch in told)


def test_posture_coach_uses_only_a_local_model_and_passes_on_only_checked_wording(monkeypatch, api, world):
    from app.config import get_settings
    from app.routers import ai as ai_router

    body = {"image": "aGVsbG8=", "exerciseId": "arm-abduction", "trigger": "issue",
            "facts": {"step": "more", "sides": {"left": 0.6, "right": 0.9}, "lagging": "left", "ruleCue": "comp:trunkLean"}}
    url = f"{V}/station/posture-coach"
    assert "尚未設定" in api.post(url, json=body, headers=world.sh).json()["detail"]
    assert api.get(f"{V}/station/me", headers=world.sh).json()["postureCoach"] == {"enabled": False, "model": None}

    monkeypatch.setenv("NOVATERA_VLM_MODEL", "test-vlm")
    monkeypatch.setenv("NOVATERA_VLM_BASE_URL", "https://8.8.8.8/v1")
    get_settings.cache_clear()
    try:
        r = api.post(url, json=body, headers=world.sh)
        assert r.status_code == 409 and "不讓影像離開現場" in r.json()["detail"]
        assert api.get(f"{V}/station/me", headers=world.sh).json()["postureCoach"]["enabled"] is False

        monkeypatch.setenv("NOVATERA_VLM_BASE_URL", "http://127.0.0.1:9/v1")
        get_settings.cache_clear()
        assert api.get(f"{V}/station/me", headers=world.sh).json()["postureCoach"] == {"enabled": True, "model": "test-vlm"}

        sent: list[dict] = []
        reply = {"text": '{"issue":"comp:trunkLean","advice":"身體坐正一點，不要往旁邊歪"}', "fail": False}

        class FakeClient:
            def __init__(self, *a, **k): pass
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def post(self, target, json):  # noqa: A002
                sent.append({"url": target, "json": json})
                if reply["fail"]:
                    raise RuntimeError("no model")
                class R:
                    def raise_for_status(self): pass
                    def json(self): return {"choices": [{"message": {"content": reply["text"]}}]}
                return R()

        monkeypatch.setattr(ai_router.httpx, "Client", FakeClient)
        monkeypatch.setattr(ai_router, "POSTURE_MIN_GAP_S", 0.0)

        out = api.post(url, json=body, headers=world.sh).json()
        assert out["source"] == "vlm" and out["advice"] == "身體坐正一點，不要往旁邊歪。" and out["issue"] == "comp:trunkLean" and out["model"] == "test-vlm"
        # What went to the model: the instructions, the coaching points, the measurements in words, one picture. Nobody's name.
        request = sent[-1]
        assert request["url"] == "http://127.0.0.1:9/v1/chat/completions"
        system, user = request["json"]["messages"]
        assert "只能依據「可以提醒的重點」" in system["content"]
        text = next(part["text"] for part in user["content"] if part["type"] == "text")
        assert "comp:trunkLean：身體坐正，不要歪一邊。" in text and "王" not in text and "陳" not in text
        assert sum(1 for part in user["content"] if part["type"] == "image_url") == 1

        # Wording that fails the check is never passed on; the fixed sentence for what the rules saw is.
        reply["text"] = '{"issue":"amplitude","advice":"忍著痛把手舉到九十度"}'
        out = api.post(url, json=body, headers=world.sh).json()
        assert out["source"] == "rule" and out["advice"] == "身體坐正，不要歪一邊。" and out["rejected"]
        # A rule cue the exercise does not have is not taken from the station.
        odd = {**body, "facts": {**body["facts"], "ruleCue": "comp:made-up"}}
        out = api.post(url, json=odd, headers=world.sh).json()
        assert out["source"] == "none" and out["advice"] is None
        # No answer from the model is not an error: nothing is said.
        reply["fail"] = True
        out = api.post(url, json=body, headers=world.sh).json()
        assert out == {"source": "none", "issue": None, "advice": None, "ms": out["ms"], "model": "test-vlm", "rejected": "noReply", "modelView": None}
        reply["fail"] = False

        # A still that reached the server from outside the local network is refused, whatever the model's address.
        from app.net import is_local_peer
        assert is_local_peer("127.0.0.1") and is_local_peer("192.168.1.30") and not is_local_peer("8.8.8.8") and not is_local_peer(None)
        monkeypatch.setattr(ai_router, "is_local_peer", lambda host: False)
        r = api.post(url, json=body, headers=world.sh)
        assert r.status_code == 409 and "不在同一個區域網路" in r.json()["detail"]
        monkeypatch.setattr(ai_router, "is_local_peer", is_local_peer)

        # One still at a time for each station.
        monkeypatch.setattr(ai_router, "POSTURE_MIN_GAP_S", 60.0)
        assert api.post(url, json=body, headers=world.sh).status_code == 429
        monkeypatch.setattr(ai_router, "POSTURE_MIN_GAP_S", 0.0)

        # Only pose exercises, only a still of reasonable size, only with the switch on.
        assert api.post(url, json={**body, "exerciseId": "fist-open-close"}, headers=world.sh).status_code == 422
        assert api.post(url, json={**body, "image": "A" * 500_000}, headers=world.sh).status_code == 413
        assert api.post(f"{V}/station/posture-coach/warmup", headers=world.sh).json()["ok"] is True
        api.put(f"{V}/settings/features/vlmPostureCoach", json={"enabled": False}, headers=world.h("therapist"))
        assert "功能目前關閉" in api.post(url, json=body, headers=world.sh).json()["detail"]
        assert api.get(f"{V}/station/me", headers=world.sh).json()["postureCoach"]["enabled"] is False
    finally:
        monkeypatch.undo()
        get_settings.cache_clear()


def test_a_station_that_goes_silent_is_shown_as_offline():
    """A connection that died without closing must not leave the station looking online."""
    import asyncio

    from app.hub import Hub

    class Quiet:
        closed = None
        async def send_text(self, text): pass
        async def close(self, code=1000): self.closed = code

    async def run() -> None:
        hub = Hub()
        org, a, b = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        ws_a, ws_b = Quiet(), Quiet()
        hub.add_station(org, a, ws_a)
        hub.add_station(org, b, ws_b)
        await hub.station_status(org, a, {"stage": "training", "stationName": "1 號站"})
        await hub.station_status(org, b, {"stage": "standby", "stationName": "2 號站"})
        hub.heard[a] -= 200  # nothing from station A for over three minutes
        hub.touch(b)
        assert await hub.drop_silent(90) == [a]
        assert not hub.is_online(a) and hub.is_online(b)
        assert hub.status[a]["online"] is False and hub.status[a]["stage"] == "training" and ws_a.closed == 4408
        assert hub.status[b]["online"] is True and ws_b.closed is None

    asyncio.run(run())
