"""What a family member sees. One link, one elder, and only what that elder agreed to share."""
import time
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..deps import FamilyCtx, audit, current_family
from ..models import AttendanceMark, FamilyDevice, FamilyLink, FamilyNotice, Org, Plan, TrainingSession, User
from ..schemas import Camel
from ..security import new_token, normalise_code, token_hash
from ..services import landmarks
from ..services import orgs as org_service
from ..services.sessions import NOT_STARTED, week_start

router = APIRouter(prefix="/family", tags=["family"])

FATIGUE_TEXT = {"none": "不累", "some": "有點累", "very": "很累"}
# The family sees a category, never the detail staff may know.
ABSENCE_SHARED = {"請假": "請假", "身體不適": "身體不適", "不想做": "今天休息"}
_attempts: dict[str, list[float]] = defaultdict(list)


class ActivateIn(Camel):
    code: str
    label: str | None = None


@router.post("/activate")
def activate(body: ActivateIn, request: Request, db: Session = Depends(get_db)) -> dict:
    """Exchanges the one-time code for a device token. The code stops working once used."""
    who = request.client.host if request.client else "unknown"
    now_m = time.monotonic()
    _attempts[who] = [t for t in _attempts[who] if now_m - t < 600]
    if len(_attempts[who]) >= 8:
        raise HTTPException(429, "嘗試太多次，請 10 分鐘後再試")
    code = normalise_code(body.code)
    link = db.scalar(select(FamilyLink).where(FamilyLink.code_hash == token_hash(code))) if code else None
    now = datetime.now(timezone.utc)
    if not link or link.revoked_at or not link.code_expires_at or link.code_expires_at < now:
        _attempts[who].append(now_m)
        raise HTTPException(401, "開通碼不對或已經過期，請向機構索取新的開通碼")
    if not org_service.features(db, link.org_id).get("familyView"):
        raise HTTPException(409, "機構目前沒有開放家屬檢視")
    token = new_token()
    days = int(org_service.effective_params(db, link.org_id).get("family.rememberDeviceDays", get_settings().family_remember_days))
    db.add(FamilyDevice(link_id=link.id, token_hash=token_hash(token), remembered_until=now + timedelta(days=days), label=(body.label or "")[:120] or None))
    link.code_hash = None
    link.code_expires_at = None
    link.activated_at = link.activated_at or now
    audit(db, org_id=link.org_id, actor_type="family", actor_id=str(link.id), action="family.activate")
    return {"token": token, "rememberDays": days}


@router.post("/signout")
def signout(ctx: FamilyCtx = Depends(current_family), db: Session = Depends(get_db)) -> dict:
    db.delete(ctx.device)
    return {"ok": True}


@router.get("/overview")
def overview(ctx: FamilyCtx = Depends(current_family), db: Session = Depends(get_db)) -> dict:
    c = ctx.client
    scope = c.consent_family or {}
    org = db.get(Org, c.org_id)
    assert org is not None
    if not org_service.features(db, org.id).get("familyView"):
        raise HTTPException(409, "機構目前沒有開放家屬檢視")
    today = datetime.now().date()
    monday = week_start(today)
    out: dict = {
        "elder": c.address_as, "contact": ctx.link.contact_name, "orgName": org.name, "orgPhone": org.phone, "demo": c.demo,
        "scope": {k: bool(scope.get(k)) for k in ("attendance", "progress", "events", "advice")},
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "privacy": "影像不會被儲存或傳送。",
    }

    if scope.get("attendance"):
        start = datetime.combine(monday, datetime.min.time()).astimezone()
        sessions = db.scalars(select(TrainingSession).where(TrainingSession.client_id == c.id, TrainingSession.demo == c.demo,
                                                            TrainingSession.started_at >= start, TrainingSession.end_reason.notin_(NOT_STARTED))
                              .order_by(TrainingSession.started_at)).all()
        marks = {m.day: m.reason for m in db.scalars(select(AttendanceMark).where(AttendanceMark.client_id == c.id, AttendanceMark.day >= monday))}
        plan = db.scalar(select(Plan).where(Plan.client_id == c.id, Plan.status == "published").order_by(Plan.version.desc()))
        by_day: dict = {}
        for s in sessions:
            by_day[s.started_at.astimezone().date()] = s  # the last session of a day stands for the day
        days = []
        for i in range(7):
            d = monday + timedelta(days=i)
            s = by_day.get(d)
            days.append({
                "date": d.isoformat(), "stamped": s is not None, "future": d > today,
                "minutes": round(s.active_minutes) if s else None, "exercises": s.exercises_done if s else None,
                "feeling": FATIGUE_TEXT.get(s.fatigue) if s else None,
                "finishedAt": s.ended_at.isoformat() if s else None,
                "endedEarly": bool(s and s.end_reason != "completed"),
                "absence": ABSENCE_SHARED.get(marks[d]) if d in marks and s is None else None,
            })
        t = by_day.get(today)
        if t:
            planned = len([e for e in t.exercises if e.outcome != "skipped:shortened"])
            today_out = {"state": "done", "finishedAt": t.ended_at.isoformat(), "minutes": round(t.active_minutes), "exercises": t.exercises_done,
                         "exercisesPlanned": planned, "feeling": FATIGUE_TEXT.get(t.fatigue), "endedEarly": t.end_reason != "completed"}
        elif today in marks:
            today_out = {"state": "absent", "absence": ABSENCE_SHARED.get(marks[today])}
        elif plan:
            today_out = {"state": "notYet"}
        else:
            today_out = {"state": "none"}
        out["today"] = today_out
        out["week"] = {"days": days, "count": sum(1 for d in days if d["stamped"]), "goal": c.weekly_goal}

    if scope.get("progress") and org_service.features(db, org.id).get("trends"):
        hidden = set(c.family_hidden_exercises or [])
        out["progress"] = [landmarks.compare(db, c, ex_id) for ex_id in landmarks.comparable_exercises() if ex_id not in hidden]

    notices = db.scalars(select(FamilyNotice).where(FamilyNotice.client_id == c.id, FamilyNotice.status == "confirmed")
                         .order_by(FamilyNotice.confirmed_at.desc()).limit(20)).all()
    names = {u.id: u.display_name for u in db.scalars(select(User).where(User.org_id == org.id))}
    if scope.get("events"):
        out["events"] = [{"id": str(n.id), "title": n.title, "body": n.body, "at": n.confirmed_at.isoformat() if n.confirmed_at else None,
                          "read": n.read_at is not None} for n in notices if n.kind == "event"]
    if scope.get("advice"):
        advice = next((n for n in notices if n.kind == "advice"), None)
        out["advice"] = {"id": str(advice.id), "items": advice.body.get("items", []), "author": advice.body.get("author") or names.get(advice.confirmed_by),
                         "updatedAt": advice.confirmed_at.isoformat() if advice.confirmed_at else None, "read": advice.read_at is not None} if advice else None
    audit(db, org_id=org.id, actor_type="family", actor_id=str(ctx.link.id), action="family.view")
    return out


@router.post("/notices/{notice_id}/read")
def mark_read(notice_id: uuid.UUID, ctx: FamilyCtx = Depends(current_family), db: Session = Depends(get_db)) -> dict:
    n = db.get(FamilyNotice, notice_id)
    if not n or n.client_id != ctx.client.id or n.status != "confirmed":
        raise HTTPException(404, "找不到這則通知")
    n.read_at = n.read_at or datetime.now(timezone.utc)
    return {"ok": True}
