"""What the floor staff's app needs: today's list, why someone did not train, and alerts."""
import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import UserCtx, audit_user, current_user, get_client, require
from ..hub import hub
from ..models import Alert, AttendanceMark, Client, Plan, Station, TrainingSession, User
from ..schemas import Camel
from ..services.sessions import NOT_STARTED
from .station import alert_out

router = APIRouter(tags=["staff"])

# How long a person stays "in progress" after their station drops off the network. An assumption about
# how long a network blip lasts next to how long staff should wait before starting the person elsewhere.
OFFLINE_GRACE_S = 120

ABSENCE_REASONS = ["請假", "身體不適", "不想做"]
ORANGE_RESOLUTIONS = ["擺位", "沒聽懂", "不想做", "其他"]
RED_RESOLUTIONS = ["換動作繼續", "今天結束", "誤觸", "其他"]


def _day_bounds(day: date) -> tuple[datetime, datetime]:
    start = datetime.combine(day, datetime.min.time()).astimezone()
    return start, start + timedelta(days=1)


@router.get("/today")
def today(ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Everyone due today, with where each one stands. In demonstration mode only demonstration people are listed."""
    day = datetime.now().date()
    start, end = _day_bounds(day)
    q = select(Client).where(Client.org_id == ctx.org.id, Client.active.is_(True))
    if ctx.org.demo_mode:
        q = q.where(Client.demo.is_(True))
    else:
        q = q.where(Client.demo.is_(False))
    clients = db.scalars(q.order_by(Client.seat.nulls_last(), Client.full_name)).all()
    ids = [c.id for c in clients]
    sessions = db.scalars(select(TrainingSession).where(TrainingSession.client_id.in_(ids), TrainingSession.started_at >= start,
                                                        TrainingSession.started_at < end).order_by(TrainingSession.started_at)).all() if ids else []
    by_client: dict[uuid.UUID, TrainingSession] = {s.client_id: s for s in sessions}
    marks = {m.client_id: m for m in db.scalars(select(AttendanceMark).where(AttendanceMark.client_id.in_(ids), AttendanceMark.day == day))} if ids else {}
    published = set(db.scalars(select(Plan.client_id).where(Plan.client_id.in_(ids), Plan.status == "published"))) if ids else set()
    # A station that dropped off the network may still be running its session (it keeps the record and sends it
    # later), so the person stays "in progress" for a short while. Past that, the station is taken to be gone
    # (closed, crashed, switched off) and the person can be started again somewhere else.
    def _still_running(s: dict) -> bool:
        if s.get("online", True):
            return True
        try:
            gone = datetime.now(timezone.utc) - datetime.fromisoformat(str(s.get("at")))
        except ValueError:
            return False
        return gone.total_seconds() < OFFLINE_GRACE_S

    seen = [s for s in hub.status.values() if s.get("clientId") and s.get("stage") not in (None, "standby")]
    live = {s.get("clientId"): s for s in seen if _still_running(s)}
    lost = {s.get("clientId"): s for s in seen if not _still_running(s)}

    rows = []
    for c in clients:
        s = by_client.get(c.id)
        on = live.get(str(c.id))
        if on:
            state, detail = "inProgress", on.get("stationName") if on.get("online", True) else f"{on.get('stationName')}（離線中）"
        elif s and s.end_reason not in NOT_STARTED:
            state = "done" if s.end_reason == "completed" else "endedEarly"
            detail = f"{s.exercises_done} 個動作，{s.reps_verified + s.reps_led} 下"
        elif c.id in marks:
            state, detail = "absent", marks[c.id].reason
        else:
            state, detail = "waiting", None
        blocked = None
        if not c.consent_at:
            blocked = "同意書未完成"
        elif c.id not in published:
            blocked = "尚無已發佈的方案"
        gone = lost.get(str(c.id))
        rows.append({
            "id": str(c.id), "name": c.full_name, "addressAs": c.address_as, "seat": c.seat, "hasPhoto": c.photo is not None,
            "state": state, "detail": detail, "blocked": blocked, "staffNote": c.staff_note, "needsOnboarding": c.needs_onboarding,
            "demo": c.demo,
            # Said to staff when the station this person was on went away mid-session.
            "interrupted": f"{gone.get('stationName')}在訓練中離線。如果那一站還開著，紀錄會在連線恢復後補上。" if gone and state == "waiting" else None,
        })
    return {"day": day.isoformat(), "clients": rows, "absenceReasons": ABSENCE_REASONS, "demoMode": ctx.org.demo_mode}


class MarkIn(Camel):
    client_id: uuid.UUID
    reason: str


@router.post("/attendance")
def mark_absent(body: MarkIn, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    if body.reason not in ABSENCE_REASONS:
        raise HTTPException(422, "原因不在清單內")
    client = get_client(db, ctx.org.id, body.client_id)
    day = datetime.now().date()
    mark = db.scalar(select(AttendanceMark).where(AttendanceMark.client_id == client.id, AttendanceMark.day == day))
    if mark:
        mark.reason = body.reason
        mark.marked_by = ctx.user.id
    else:
        db.add(AttendanceMark(client_id=client.id, day=day, reason=body.reason, marked_by=ctx.user.id))
    audit_user(db, ctx, "attendance.mark", "client", client.id, {"reason": body.reason})
    return {"ok": True}


@router.delete("/attendance/{client_id}")
def unmark(client_id: uuid.UUID, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    client = get_client(db, ctx.org.id, client_id)
    mark = db.scalar(select(AttendanceMark).where(AttendanceMark.client_id == client.id, AttendanceMark.day == datetime.now().date()))
    if mark:
        db.delete(mark)
    return {"ok": True}


def _alert_lookups(db: Session, org_id: uuid.UUID, alerts: list[Alert]) -> tuple[dict, dict, dict]:
    client_ids = {a.client_id for a in alerts if a.client_id}
    names = {c.id: c.address_as for c in db.scalars(select(Client).where(Client.id.in_(client_ids)))} if client_ids else {}
    stations = {s.id: s.name for s in db.scalars(select(Station).where(Station.org_id == org_id))}
    user_ids = {a.acknowledged_by for a in alerts if a.acknowledged_by}
    users = {u.id: u.display_name for u in db.scalars(select(User).where(User.id.in_(user_ids)))} if user_ids else {}
    return names, stations, users


@router.get("/alerts")
def list_alerts(state: str = "open", days: int = 7, client_id: uuid.UUID | None = None,
                ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    q = select(Alert).where(Alert.org_id == ctx.org.id, Alert.demo == ctx.org.demo_mode)
    if state == "open":
        q = q.where(Alert.resolved_at.is_(None))
    else:
        q = q.where(Alert.raised_at >= datetime.now(timezone.utc) - timedelta(days=max(1, min(days, 90))))
    if client_id:
        q = q.where(Alert.client_id == client_id)
    alerts = list(db.scalars(q.order_by(Alert.raised_at.desc()).limit(300)))
    # Red before orange, unanswered before answered, oldest first within each: the order to walk the room in.
    if state == "open":
        alerts.sort(key=lambda a: (a.level != "red", a.acknowledged_at is not None, a.raised_at))
    names, stations, users = _alert_lookups(db, ctx.org.id, alerts)
    return {
        "alerts": [alert_out(a, names, stations, users) for a in alerts],
        "resolutions": {"orange": ORANGE_RESOLUTIONS, "red": RED_RESOLUTIONS},
    }


def _alert(db: Session, org_id: uuid.UUID, alert_id: uuid.UUID) -> Alert:
    a = db.get(Alert, alert_id)
    if not a or a.org_id != org_id:
        raise HTTPException(404, "找不到這則通知")
    return a


@router.post("/alerts/{alert_id}/ack")
def acknowledge(alert_id: uuid.UUID, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    a = _alert(db, ctx.org.id, alert_id)
    if a.acknowledged_at is None:
        a.acknowledged_at = datetime.now(timezone.utc)
        a.acknowledged_by = ctx.user.id
        # The station shows who is coming and silences its alarm.
        if a.station_id:
            hub.send_station(a.station_id, {"type": "command", "command": {"type": "acknowledge", "by": ctx.user.display_name}})
        hub.notify_staff(ctx.org.id, {"type": "alertAck", "id": str(a.id), "by": ctx.user.display_name})
        audit_user(db, ctx, "alert.ack", "alert", a.id)
    return {"ok": True}


class ResolveIn(Camel):
    resolution: str
    note: str | None = None


@router.post("/alerts/{alert_id}/resolve")
def resolve(alert_id: uuid.UUID, body: ResolveIn, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    a = _alert(db, ctx.org.id, alert_id)
    allowed = RED_RESOLUTIONS if a.level == "red" else ORANGE_RESOLUTIONS
    if body.resolution not in allowed:
        raise HTTPException(422, "請選一個處理結果")
    now = datetime.now(timezone.utc)
    if a.acknowledged_at is None:
        a.acknowledged_at = now
        a.acknowledged_by = ctx.user.id
    a.resolved_at = a.resolved_at or now
    a.resolved_by = ctx.user.id
    a.resolution = body.resolution
    a.note = (body.note or "").strip()[:200] or None
    hub.notify_staff(ctx.org.id, {"type": "alertResolved", "id": str(a.id)})
    audit_user(db, ctx, "alert.resolve", "alert", a.id, {"resolution": body.resolution})
    return {"ok": True}


class FalseAlarmIn(Camel):
    false_alarm: bool


@router.post("/alerts/{alert_id}/false-alarm")
def false_alarm(alert_id: uuid.UUID, body: FalseAlarmIn, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    a = _alert(db, ctx.org.id, alert_id)
    a.false_alarm = body.false_alarm
    audit_user(db, ctx, "alert.falseAlarm", "alert", a.id, {"value": body.false_alarm})
    return {"ok": True}


def escalate_unanswered(db: Session, after_seconds: int) -> list[Alert]:
    """Red alerts nobody has answered within the limit are flagged so every staff device repeats them."""
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=after_seconds)
    rows = list(db.scalars(select(Alert).where(Alert.level == "red", Alert.acknowledged_at.is_(None), Alert.resolved_at.is_(None),
                                               Alert.escalated_at.is_(None), Alert.raised_at < cutoff)))
    now = datetime.now(timezone.utc)
    for a in rows:
        a.escalated_at = now
    return rows
