"""What a training station itself calls, and how staff manage and command stations."""
import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..net import vlm_is_local
from ..db import get_db
from ..deps import StationCtx, UserCtx, audit, audit_user, current_station, current_user, get_client, require
from ..hub import hub
from ..models import Alert, Client, EnvCheck, Plan, Station
from ..schemas import Camel, client_profile, plan_out
from ..security import new_code, new_token, normalise_code, token_hash
from ..services import orgs as org_service
from ..services.plans import estimate_minutes
from ..services.reports import ensure_report
from ..services.sessions import adjusted_items, history_for, ingest, limit_todos, sessions_completed, week_stamps

router = APIRouter(tags=["stations"])

ENV_ITEMS = ["chair", "wheelchair", "clear", "camera"]
ENV_LABELS = {"chair": "椅子穩固，有靠背", "wheelchair": "輪椅已煞車（如有）", "clear": "周圍 1 公尺沒有雜物", "camera": "鏡頭沒有被遮住，不背對窗戶"}


def station_out(s: Station, db: Session, today: date) -> dict:
    env = db.scalar(select(EnvCheck).where(EnvCheck.station_id == s.id, EnvCheck.day == today))
    return {
        "id": str(s.id),
        "name": s.name,
        "distance": s.distance,
        "buttons": s.buttons,
        "gestureStop": s.gesture_stop,
        "voiceKeyword": s.voice_keyword,
        "paired": s.token_hash is not None,
        "online": hub.is_online(s.id),
        "status": hub.status.get(s.id),
        "envCheckedToday": env is not None,
        "lastSeenAt": s.last_seen_at.isoformat() if s.last_seen_at else None,
    }


# ------------------------------------------------------------------ staff side


class StationIn(Camel):
    name: str
    distance: str = "far"
    buttons: str = "one"


class StationPatch(Camel):
    name: str | None = None
    distance: str | None = None
    buttons: str | None = None
    gesture_stop: bool | None = None
    voice_keyword: bool | None = None


@router.get("/stations")
def list_stations(ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    today = datetime.now().date()
    rows = db.scalars(select(Station).where(Station.org_id == ctx.org.id).order_by(Station.name)).all()
    return {"stations": [station_out(s, db, today) for s in rows], "envItems": [{"key": k, "label": ENV_LABELS[k]} for k in ENV_ITEMS]}


def _issue_pair_code(station: Station) -> str:
    code = new_code(6)
    station.pair_code_hash = token_hash(code)
    station.pair_code_expires_at = datetime.now(timezone.utc) + timedelta(minutes=15)
    return code


@router.post("/stations", status_code=201)
def create_station(body: StationIn, ctx: UserCtx = Depends(require("admin")), db: Session = Depends(get_db)) -> dict:
    if body.distance not in ("far", "table") or body.buttons not in ("one", "three"):
        raise HTTPException(422, "設定值不正確")
    s = Station(org_id=ctx.org.id, name=body.name.strip()[:60], distance=body.distance, buttons=body.buttons)
    db.add(s)
    db.flush()
    code = _issue_pair_code(s)
    audit_user(db, ctx, "station.create", "station", s.id)
    return {"station": station_out(s, db, datetime.now().date()), "pairCode": code}


def _station(db: Session, org_id: uuid.UUID, station_id: uuid.UUID) -> Station:
    s = db.get(Station, station_id)
    if not s or s.org_id != org_id:
        raise HTTPException(404, "找不到這台訓練站")
    return s


@router.post("/stations/{station_id}/pair-code")
def new_pair_code(station_id: uuid.UUID, ctx: UserCtx = Depends(require("admin")), db: Session = Depends(get_db)) -> dict:
    s = _station(db, ctx.org.id, station_id)
    # Issuing a new code signs the old device out: one station, one device.
    s.token_hash = None
    code = _issue_pair_code(s)
    audit_user(db, ctx, "station.pairCode", "station", s.id)
    return {"pairCode": code}


@router.patch("/stations/{station_id}")
def patch_station(station_id: uuid.UUID, body: StationPatch, ctx: UserCtx = Depends(require("admin", "therapist")), db: Session = Depends(get_db)) -> dict:
    s = _station(db, ctx.org.id, station_id)
    data = body.model_dump(exclude_none=True)
    if data.get("distance") not in (None, "far", "table") or data.get("buttons") not in (None, "one", "three"):
        raise HTTPException(422, "設定值不正確")
    for k, v in data.items():
        setattr(s, k, v)
    audit_user(db, ctx, "station.update", "station", s.id, data)
    hub.send_station(s.id, {"type": "reload"})
    return station_out(s, db, datetime.now().date())


class EnvIn(Camel):
    items: dict[str, bool]


@router.post("/stations/{station_id}/env-check")
def env_check(station_id: uuid.UUID, body: EnvIn, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    s = _station(db, ctx.org.id, station_id)
    missing = [ENV_LABELS[k] for k in ENV_ITEMS if not body.items.get(k)]
    if missing:
        raise HTTPException(422, "還有項目沒有確認：" + "、".join(missing))
    today = datetime.now().date()
    row = db.scalar(select(EnvCheck).where(EnvCheck.station_id == s.id, EnvCheck.day == today))
    if not row:
        db.add(EnvCheck(org_id=ctx.org.id, station_id=s.id, day=today, items=body.items, checked_by=ctx.user.id))
        audit_user(db, ctx, "station.envCheck", "station", s.id)
    return {"ok": True}


def build_context(db: Session, client: Client, plan: Plan) -> dict:
    now = datetime.now(timezone.utc)
    items = adjusted_items(db, client, plan)
    return {
        "client": client_profile(client, sessions_completed(db, client)),
        "plan": {
            "id": str(plan.id),
            "version": plan.version,
            "items": items,
            "standingPermit": plan.standing_permit,
            "maxMinutes": plan.max_minutes,
            "estimatedMinutes": min(plan.max_minutes, estimate_minutes(items)),
        },
        "history": history_for(db, client, now),
        "weekStamps": week_stamps(db, client, datetime.now().date()),
    }


class StartIn(Camel):
    client_id: uuid.UUID


@router.post("/stations/{station_id}/start")
def start_session(station_id: uuid.UUID, body: StartIn, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Staff picked a person and pressed Start. Every reason it cannot start is said in plain words."""
    s = _station(db, ctx.org.id, station_id)
    client = get_client(db, ctx.org.id, body.client_id)
    today = datetime.now().date()
    if not client.active:
        raise HTTPException(409, "這位個案已經停用")
    if ctx.org.demo_mode and not client.demo:
        raise HTTPException(409, "系統還在示範模式，臨床參數簽核後才能替真實個案啟動訓練")
    if not client.consent_at:
        raise HTTPException(409, "同意書還沒有完成，不能啟動訓練")
    plan = db.scalar(select(Plan).where(Plan.client_id == client.id, Plan.status == "published").order_by(Plan.version.desc()))
    if not plan:
        raise HTTPException(409, "還沒有已發佈的訓練方案，請聯絡治療師")
    if not db.scalar(select(EnvCheck).where(EnvCheck.station_id == s.id, EnvCheck.day == today)):
        raise HTTPException(409, "今天還沒有完成這一站的環境檢查")
    if not hub.is_online(s.id):
        raise HTTPException(409, "訓練站沒有連線，請確認訓練站的畫面已經開啟")
    current = hub.status.get(s.id) or {}
    if current.get("stage") not in (None, "standby"):
        raise HTTPException(409, "這一站正在使用中")
    if current.get("hidden"):
        raise HTTPException(409, "訓練站的畫面不在最前面（被切到別的分頁，或視窗被蓋住），鏡頭沒有在運作。請先把訓練站的畫面切到最前面")
    ok = hub.send_station(s.id, {"type": "start", "context": build_context(db, client, plan), "startedBy": ctx.user.display_name})
    if not ok:
        raise HTTPException(503, "訊息沒有送到訓練站，請再試一次")
    audit_user(db, ctx, "session.start", "client", client.id, {"station": str(s.id), "plan": plan.version})
    return {"ok": True}


class CommandIn(Camel):
    type: str
    value: str | None = None
    region: str | None = None


ALLOWED_COMMANDS = {"confirmIdentity", "answer", "skipStep", "chairTurned", "staffPresent", "acknowledge", "resume", "switchExercise",
                    "endToday", "avoidRegion", "useAltOnboarding"}


@router.post("/stations/{station_id}/command")
def command(station_id: uuid.UUID, body: CommandIn, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    s = _station(db, ctx.org.id, station_id)
    if body.type not in ALLOWED_COMMANDS:
        raise HTTPException(422, "不支援的指令")
    msg: dict = {"type": body.type}
    if body.type == "answer":
        msg["value"] = body.value
    if body.type == "avoidRegion":
        msg["region"] = body.region
    if body.type == "acknowledge":
        msg["by"] = ctx.user.display_name
    if not hub.send_station(s.id, {"type": "command", "command": msg}):
        raise HTTPException(503, "訓練站沒有連線")
    audit_user(db, ctx, f"station.command.{body.type}", "station", s.id)
    return {"ok": True}


# ------------------------------------------------------------------ station side


class PairIn(Camel):
    code: str


@router.post("/station/pair")
def pair(body: PairIn, db: Session = Depends(get_db)) -> dict:
    code = normalise_code(body.code)
    s = db.scalar(select(Station).where(Station.pair_code_hash == token_hash(code)))
    now = datetime.now(timezone.utc)
    if not s or not s.pair_code_expires_at or s.pair_code_expires_at < now:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "配對碼不對或已經過期")
    token = new_token()
    s.token_hash = token_hash(token)
    s.pair_code_hash = None
    s.pair_code_expires_at = None
    audit(db, org_id=s.org_id, actor_type="station", actor_id=str(s.id), action="station.paired")
    return {"token": token, "stationId": str(s.id)}


@router.get("/station/me")
def station_me(ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    s = ctx.station
    feats = org_service.features(db, ctx.org.id)
    settings = get_settings()
    return {
        "id": str(s.id),
        "name": s.name,
        "orgName": ctx.org.name,
        "demoMode": ctx.org.demo_mode,
        "config": {
            "mode": "institution",
            "orgName": ctx.org.name,
            "distance": s.distance,
            "buttons": s.buttons,
            "gestureStop": s.gesture_stop and feats.get("gestureStop", False),
            "demoData": ctx.org.demo_mode,
        },
        "voiceKeyword": s.voice_keyword and feats.get("voiceKeyword", False),
        "params": org_service.effective_params(db, ctx.org.id),
        "features": feats,
        "llm": bool(settings.llm_provider and settings.llm_model),
        "vlm": bool(settings.vlm_base_url),
        # Posture reminders from the vision model: on only when the switch is on and a local model is configured.
        "postureCoach": {
            "enabled": bool(feats.get("vlmPostureCoach") and settings.vlm_base_url and settings.vlm_model and vlm_is_local(settings.vlm_base_url)),
            "model": settings.vlm_model or None,
        },
    }


@router.get("/station/clients/{client_id}/photo")
def station_photo(client_id: uuid.UUID, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> Response:
    c = get_client(db, ctx.org.id, client_id)
    if not c.photo:
        raise HTTPException(404, "沒有照片")
    return Response(content=c.photo, media_type=c.photo_type or "image/jpeg", headers={"Cache-Control": "private, max-age=300"})


@router.post("/station/sessions")
def save_session(record: dict, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    try:
        client_id = uuid.UUID(record["clientId"])
        uuid.UUID(record["id"])
    except (KeyError, ValueError):
        raise HTTPException(422, "紀錄格式不正確") from None
    client = get_client(db, ctx.org.id, client_id)
    session, created = ingest(db, org_id=ctx.org.id, station_id=ctx.station.id, client=client, record=record)
    if created:
        ensure_report(db, client, session)
        limit_todos(db, ctx.org.id, client, session, db.get(Plan, session.plan_id) if session.plan_id else None)
        audit(db, org_id=ctx.org.id, actor_type="station", actor_id=str(ctx.station.id), action="session.saved",
              entity="session", entity_id=str(session.id), detail={"endReason": session.end_reason})
        hub.notify_staff(ctx.org.id, {"type": "sessionSaved", "clientId": str(client.id), "sessionId": str(session.id)})
    return {"saved": True, "new": created}


class AlertIn(Camel):
    level: str
    code: str
    text: str
    client_id: uuid.UUID | None = None


def alert_out(a: Alert, names: dict[uuid.UUID, str], stations: dict[uuid.UUID, str], users: dict[uuid.UUID, str]) -> dict:
    return {
        "id": str(a.id),
        "level": a.level,
        "code": a.code,
        "text": a.text,
        "stationId": str(a.station_id) if a.station_id else None,
        "stationName": stations.get(a.station_id) if a.station_id else None,
        "clientId": str(a.client_id) if a.client_id else None,
        "clientName": names.get(a.client_id) if a.client_id else None,
        "raisedAt": a.raised_at.isoformat(),
        "acknowledgedBy": users.get(a.acknowledged_by) if a.acknowledged_by else None,
        "acknowledgedAt": a.acknowledged_at.isoformat() if a.acknowledged_at else None,
        "escalatedAt": a.escalated_at.isoformat() if a.escalated_at else None,
        "resolvedAt": a.resolved_at.isoformat() if a.resolved_at else None,
        "resolution": a.resolution,
        "note": a.note,
        "falseAlarm": a.false_alarm,
    }


@router.post("/station/alerts")
def raise_alert(body: AlertIn, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    if body.level not in ("orange", "red"):
        raise HTTPException(422, "level")
    client = get_client(db, ctx.org.id, body.client_id) if body.client_id else None
    # The same thing raised again while still open is one alert, not two: staff should not be paged twice.
    a = db.scalar(select(Alert).where(Alert.station_id == ctx.station.id, Alert.code == body.code, Alert.resolved_at.is_(None)))
    if a:
        a.level = "red" if "red" in (a.level, body.level) else "orange"
        a.text = body.text[:200]
    else:
        a = Alert(org_id=ctx.org.id, station_id=ctx.station.id, client_id=client.id if client else None, level=body.level,
                  code=body.code[:30], text=body.text[:200], demo=bool(client.demo) if client else ctx.org.demo_mode)
        db.add(a)
        db.flush()
    out = alert_out(a, {client.id: client.address_as} if client else {}, {ctx.station.id: ctx.station.name}, {})
    hub.notify_staff(ctx.org.id, {"type": "alert", "alert": out})
    return {"id": str(a.id)}


class ClearIn(Camel):
    code: str


@router.post("/station/alerts/clear")
def clear_alert(body: ClearIn, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    now = datetime.now(timezone.utc)
    rows = db.scalars(select(Alert).where(Alert.station_id == ctx.station.id, Alert.code == body.code, Alert.resolved_at.is_(None))).all()
    for a in rows:
        # The situation ended by itself (the person came back, the light came on). Staff may still add what they saw.
        a.resolved_at = now
        a.resolution = a.resolution or "自行解除"
        hub.notify_staff(ctx.org.id, {"type": "alertResolved", "id": str(a.id)})
    return {"cleared": len(rows)}


class ProfilePatch(Camel):
    volume: float | None = None
    needs_onboarding: bool | None = None


@router.patch("/station/clients/{client_id}/profile")
def station_patch_profile(client_id: uuid.UUID, body: ProfilePatch, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    """The only things a station may change about a person: what the first-use walkthrough just learned."""
    c = get_client(db, ctx.org.id, client_id)
    if body.volume is not None:
        c.volume = min(1.0, max(0.1, body.volume))
    if body.needs_onboarding is not None:
        c.needs_onboarding = body.needs_onboarding
    return {"ok": True}


# ------------------------------------------------------------------ the coach, opened by staff on a free station


class CoachOpenIn(Camel):
    client_id: uuid.UUID


@router.post("/stations/{station_id}/coach")
def open_coach(station_id: uuid.UUID, body: CoachOpenIn, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    s = _station(db, ctx.org.id, station_id)
    client = get_client(db, ctx.org.id, body.client_id)
    if not org_service.features(db, ctx.org.id).get("aiCoach"):
        raise HTTPException(409, "「AI 教練問答」功能目前關閉")
    if ctx.org.demo_mode and not client.demo:
        raise HTTPException(409, "系統還在示範模式")
    if (hub.status.get(s.id) or {}).get("stage") not in (None, "standby"):
        raise HTTPException(409, "這一站正在訓練中，教練問答只在訓練前後開放")
    if not hub.send_station(s.id, {"type": "coach", "client": client_profile(client, sessions_completed(db, client))}):
        raise HTTPException(503, "訓練站沒有連線")
    audit_user(db, ctx, "coach.open", "client", client.id, {"station": str(s.id)})
    return {"ok": True}


class CoachAskIn(Camel):
    question: str | None = None


@router.post("/stations/{station_id}/coach/ask")
def coach_ask(station_id: uuid.UUID, body: CoachAskIn, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Staff tap a suggested question for the person, or close the conversation (no question)."""
    s = _station(db, ctx.org.id, station_id)
    msg = {"type": "coachAsk", "question": body.question.strip()[:120]} if body.question and body.question.strip() else {"type": "coachClose"}
    if not hub.send_station(s.id, msg):
        raise HTTPException(503, "訓練站沒有連線")
    return {"ok": True}
