"""People (elders), their consent, their plans, and what is shared with family."""
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Response, UploadFile
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..catalog import PLAN_TEMPLATES, exercises
from ..db import get_db
from ..deps import UserCtx, audit_user, current_user, get_client, require
from ..models import Client, ExerciseSetting, FamilyDevice, FamilyLink, FamilyNotice, Plan, TherapistNote, TrainingSession, User
from ..schemas import Camel, plan_out
from ..security import new_code, token_hash
from ..services.plans import check_plan, estimate_minutes, order_items

router = APIRouter(tags=["clients"])

LIFE_GOALS = ["自己拿櫃子上的碗", "自己梳頭", "自己穿上外套", "自己從椅子站起來", "自己走到門口拿報紙", "抱抱孫子"]
# Settings floor staff may change for someone (display and sound). The rest belong to the therapist.
STAFF_SETTINGS = {"address_as", "language", "speech_rate", "volume", "caption_size", "high_contrast", "mirror", "music_era", "needs_onboarding"}
# The manager keeps the roster; anything about how a person should be trained is the therapist's.
ADMIN_FIELDS = STAFF_SETTINGS | {"full_name", "birth_year", "seat", "active"}


def client_out(c: Client, ctx: UserCtx, db: Session, full: bool = False) -> dict:
    out: dict = {
        "id": str(c.id),
        "fullName": c.full_name,
        "addressAs": c.address_as,
        "seat": c.seat,
        "hasPhoto": c.photo is not None,
        "active": c.active,
        "demo": c.demo,
        "consented": c.consent_at is not None,
        "staffNote": c.staff_note,
        "needsOnboarding": c.needs_onboarding,
    }
    if not full:
        return out
    # Display and sound settings: everyone on the floor may see and change these.
    out.update({
        "language": c.language,
        "speechRate": c.speech_rate,
        "volume": c.volume,
        "captionSize": c.caption_size,
        "highContrast": c.high_contrast,
        "mirror": c.mirror,
        "musicEra": c.music_era,
        "consentAt": c.consent_at.isoformat() if c.consent_at else None,
    })
    if ctx.is_admin or ctx.is_therapist:
        out.update({
            "birthYear": c.birth_year,
            "consentBy": c.consent_by,
            "consentFamily": c.consent_family or {},
            "createdAt": c.created_at.isoformat(),
        })
    # How the person should be trained, and why: the therapist's record. Floor staff get the one-line note only.
    if ctx.is_therapist:
        out.update({
            "affectedSide": c.affected_side,
            "cueFrequency": c.cue_frequency,
            "raiseLevel": c.raise_level,
            "sentenceLength": c.sentence_length,
            "promptWaitMs": c.prompt_wait_ms,
            "lifeGoal": c.life_goal,
            "aids": c.aids,
            "sensoryNote": c.sensory_note,
            "standingPermit": c.standing_permit,
            "weeklyGoal": c.weekly_goal,
            "precautions": c.precautions,
            "familyHiddenExercises": c.family_hidden_exercises or [],
        })
    return out


class ClientIn(Camel):
    full_name: str
    address_as: str
    birth_year: int | None = None
    language: str = "zh"
    affected_side: str = "none"
    aids: str | None = None
    sensory_note: str | None = None
    precautions: str | None = None
    staff_note: str | None = None
    seat: str | None = None
    life_goal: str | None = None
    standing_permit: bool = False
    force: bool = False


@router.get("/clients")
def list_clients(q: str | None = None, archived: bool = False, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    stmt = select(Client).where(Client.org_id == ctx.org.id, Client.active.is_(not archived), Client.demo == ctx.org.demo_mode)
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(Client.full_name.ilike(like) | Client.address_as.ilike(like))
    rows = db.scalars(stmt.order_by(Client.full_name)).all()
    return {"clients": [client_out(c, ctx, db) for c in rows], "lifeGoals": LIFE_GOALS, "demoMode": ctx.org.demo_mode}


@router.post("/clients", status_code=201)
def create_client(body: ClientIn, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    if ctx.org.demo_mode:
        raise HTTPException(409, "系統還在示範模式。臨床參數經職能治療師簽核後，才能建立真實個案")
    name = body.full_name.strip()
    if not name or not body.address_as.strip():
        raise HTTPException(422, "姓名與稱呼都要填")
    if not body.force:
        # Same name is the usual sign of a second file for the same person.
        similar = db.scalars(select(Client).where(Client.org_id == ctx.org.id, Client.demo.is_(False), Client.full_name == name)).all()
        if similar:
            raise HTTPException(409, detail={"code": "possibleDuplicate", "message": "已經有同名的個案，請確認是不是同一位",
                                             "similar": [{"id": str(s.id), "fullName": s.full_name, "birthYear": s.birth_year, "active": s.active} for s in similar]})
    c = Client(org_id=ctx.org.id, full_name=name[:80], address_as=body.address_as.strip()[:40], birth_year=body.birth_year, language=body.language,
               seat=body.seat, created_by=ctx.user.id, demo=False)
    if ctx.is_therapist:
        c.affected_side = body.affected_side
        c.aids = body.aids
        c.sensory_note = body.sensory_note
        c.precautions = body.precautions
        c.staff_note = body.staff_note or None
        c.life_goal = body.life_goal
        c.standing_permit = body.standing_permit
    db.add(c)
    db.flush()
    audit_user(db, ctx, "client.create", "client", c.id)
    return client_out(c, ctx, db, full=True)


@router.get("/clients/{client_id}")
def get_one(client_id: uuid.UUID, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    audit_user(db, ctx, "client.read", "client", c.id)
    out = client_out(c, ctx, db, full=True)
    plan = db.scalar(select(Plan).where(Plan.client_id == c.id, Plan.status == "published").order_by(Plan.version.desc()))
    out["plan"] = plan_summary(plan) if plan else None
    return out


def plan_summary(plan: Plan) -> dict:
    lib = exercises()
    return {
        "id": str(plan.id), "version": plan.version, "minutes": estimate_minutes(plan.items),
        "items": [{"name": lib.get(i["exerciseId"], {}).get("spokenName", i["exerciseId"]), "reps": i["reps"], "sets": i["sets"]} for i in plan.items],
        "publishedAt": plan.published_at.isoformat() if plan.published_at else None,
    }


class ClientPatch(Camel):
    full_name: str | None = None
    address_as: str | None = None
    birth_year: int | None = None
    language: str | None = None
    speech_rate: str | None = None
    volume: float | None = None
    caption_size: str | None = None
    high_contrast: bool | None = None
    mirror: bool | None = None
    music_era: str | None = None
    affected_side: str | None = None
    cue_frequency: str | None = None
    raise_level: str | None = None
    sentence_length: str | None = None
    prompt_wait_ms: int | None = None
    life_goal: str | None = None
    aids: str | None = None
    sensory_note: str | None = None
    standing_permit: bool | None = None
    weekly_goal: int | None = None
    precautions: str | None = None
    staff_note: str | None = None
    seat: str | None = None
    needs_onboarding: bool | None = None
    active: bool | None = None
    family_hidden_exercises: list[str] | None = None


ENUMS = {
    "language": {"zh", "nan"}, "speech_rate": {"slow", "normal"}, "caption_size": {"large", "xlarge"},
    "affected_side": {"none", "left", "right"}, "cue_frequency": {"few", "standard", "many"},
    "raise_level": {"shoulder", "chest"}, "sentence_length": {"short", "standard"},
}


@router.patch("/clients/{client_id}")
def patch_client(client_id: uuid.UUID, body: ClientPatch, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    data = body.model_dump(exclude_unset=True)
    if not ctx.is_therapist:
        allowed_fields = ADMIN_FIELDS if ctx.is_admin else STAFF_SETTINGS
        if any(k not in allowed_fields for k in data):
            raise HTTPException(403, "這些設定只有治療師能改")
    for key, allowed in ENUMS.items():
        if key in data and data[key] not in allowed:
            raise HTTPException(422, f"{key} 的值不正確")
    if "volume" in data:
        data["volume"] = min(1.0, max(0.0, float(data["volume"])))
    if "prompt_wait_ms" in data and data["prompt_wait_ms"] not in (6000, 8000, 10000):
        raise HTTPException(422, "等待時間可選 6、8 或 10 秒")
    if "weekly_goal" in data and not 1 <= int(data["weekly_goal"]) <= 7:
        raise HTTPException(422, "每週目標要在 1 到 7 次之間")
    # A muted voice only works if captions are large enough to carry the session.
    volume = data.get("volume", c.volume)
    if volume == 0:
        raise HTTPException(422, "音量不能關到 0：訓練需要語音或提示音。聽力不便時請把字幕設為特大，音量調小即可")
    for k, v in data.items():
        setattr(c, k, v.strip() if isinstance(v, str) else v)
    audit_user(db, ctx, "client.update", "client", c.id, {"fields": sorted(data)})
    return client_out(c, ctx, db, full=True)


class ConsentIn(Camel):
    signed_by: str
    family: dict[str, bool] = {}


@router.post("/clients/{client_id}/consent")
def consent(client_id: uuid.UUID, body: ConsentIn, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    """Records that the consent form was explained and signed on paper, and what may be shared with family."""
    c = get_client(db, ctx.org.id, client_id)
    if not body.signed_by.strip():
        raise HTTPException(422, "請填寫簽署人")
    c.consent_at = datetime.now(timezone.utc)
    c.consent_by = body.signed_by.strip()[:80]
    c.consent_family = {k: bool(body.family.get(k)) for k in ("attendance", "progress", "events", "advice")}
    audit_user(db, ctx, "client.consent", "client", c.id, {"family": c.consent_family})
    return client_out(c, ctx, db, full=True)


@router.post("/clients/{client_id}/photo")
async def upload_photo(client_id: uuid.UUID, file: UploadFile, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    if file.content_type not in ("image/jpeg", "image/png", "image/webp"):
        raise HTTPException(422, "請上傳 JPG、PNG 或 WebP 圖片")
    data = await file.read()
    if len(data) > 2_000_000:
        raise HTTPException(413, "照片請小於 2 MB")
    c.photo = data
    c.photo_type = file.content_type
    audit_user(db, ctx, "client.photo", "client", c.id)
    return {"ok": True}


@router.get("/clients/{client_id}/photo")
def photo(client_id: uuid.UUID, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> Response:
    c = get_client(db, ctx.org.id, client_id)
    if not c.photo:
        raise HTTPException(404, "沒有照片")
    return Response(content=c.photo, media_type=c.photo_type or "image/jpeg", headers={"Cache-Control": "private, max-age=300"})


class NoteIn(Camel):
    body: str


@router.get("/clients/{client_id}/notes")
def notes(client_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    rows = db.execute(select(TherapistNote, User.display_name).join(User, User.id == TherapistNote.author_id)
                      .where(TherapistNote.client_id == c.id).order_by(TherapistNote.created_at.desc())).all()
    return {"notes": [{"id": str(n.id), "body": n.body, "author": name, "createdAt": n.created_at.isoformat()} for n, name in rows]}


@router.post("/clients/{client_id}/notes", status_code=201)
def add_note(client_id: uuid.UUID, body: NoteIn, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    if not body.body.strip():
        raise HTTPException(422, "註記不能是空的")
    db.add(TherapistNote(client_id=c.id, author_id=ctx.user.id, body=body.body.strip()))
    audit_user(db, ctx, "client.note", "client", c.id)
    return {"ok": True}


# ------------------------------------------------------------------ plans


@router.get("/plan-templates")
def templates(ctx: UserCtx = Depends(current_user)) -> dict:
    return {"templates": [{"key": k, **v} for k, v in PLAN_TEMPLATES.items()]}


@router.get("/clients/{client_id}/plans")
def plans(client_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    rows = db.scalars(select(Plan).where(Plan.client_id == c.id).order_by(Plan.version.desc())).all()
    return {"plans": [plan_out(p) for p in rows]}


class PlanIn(Camel):
    template: str | None = None
    items: list[dict] | None = None
    max_minutes: int = 15
    auto_adjust_reps: int = 2
    note: str | None = None


def _disabled(db: Session, org_id: uuid.UUID) -> set[str]:
    return set(db.scalars(select(ExerciseSetting.exercise_id).where(ExerciseSetting.org_id == org_id, ExerciseSetting.enabled.is_(False))))


@router.post("/clients/{client_id}/plans", status_code=201)
def create_plan(client_id: uuid.UUID, body: PlanIn, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    """Starts a draft: from a template, from given items, or as a copy of the current plan."""
    c = get_client(db, ctx.org.id, client_id)
    draft = db.scalar(select(Plan).where(Plan.client_id == c.id, Plan.status == "draft"))
    if draft:
        return plan_out(draft)
    current = db.scalar(select(Plan).where(Plan.client_id == c.id, Plan.status == "published").order_by(Plan.version.desc()))
    if body.items is not None:
        items = body.items
    elif body.template:
        tpl = PLAN_TEMPLATES.get(body.template)
        if not tpl:
            raise HTTPException(422, "找不到這個範本")
        items = [{**i, "target": {}} for i in tpl["items"]]
    elif current:
        items = current.items
    else:
        items = []
    version = (db.scalar(select(func.max(Plan.version)).where(Plan.client_id == c.id)) or 0) + 1
    p = Plan(client_id=c.id, version=version, status="draft", template=body.template, items=order_items(items),
             standing_permit=c.standing_permit, max_minutes=body.max_minutes if body.items is not None or not current else current.max_minutes,
             auto_adjust_reps=body.auto_adjust_reps if not current else current.auto_adjust_reps, note=body.note, created_by=ctx.user.id)
    db.add(p)
    db.flush()
    audit_user(db, ctx, "plan.draft", "plan", p.id, {"version": version})
    return plan_out(p)


def _plan(db: Session, org_id: uuid.UUID, plan_id: uuid.UUID) -> tuple[Plan, Client]:
    p = db.get(Plan, plan_id)
    if not p:
        raise HTTPException(404, "找不到這份方案")
    return p, get_client(db, org_id, p.client_id)


class PlanPut(Camel):
    items: list[dict]
    max_minutes: int
    auto_adjust_reps: int = 2
    note: str | None = None


@router.put("/plans/{plan_id}")
def save_plan(plan_id: uuid.UUID, body: PlanPut, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    p, c = _plan(db, ctx.org.id, plan_id)
    if p.status != "draft":
        raise HTTPException(409, "已發佈的方案不能直接修改，請建立新版本")
    p.items = order_items(body.items)
    p.max_minutes = body.max_minutes
    p.auto_adjust_reps = body.auto_adjust_reps
    p.note = body.note
    p.standing_permit = c.standing_permit
    return {"plan": plan_out(p), "check": check_plan(p.items, p.max_minutes, p.auto_adjust_reps, c, _disabled(db, ctx.org.id))}


@router.get("/plans/{plan_id}/check")
def plan_check(plan_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    p, c = _plan(db, ctx.org.id, plan_id)
    return check_plan(p.items, p.max_minutes, p.auto_adjust_reps, c, _disabled(db, ctx.org.id))


class PublishIn(Camel):
    confirm_warnings: bool = False


@router.post("/plans/{plan_id}/publish")
def publish(plan_id: uuid.UUID, body: PublishIn, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    p, c = _plan(db, ctx.org.id, plan_id)
    if p.status != "draft":
        raise HTTPException(409, "這份方案已經發佈過")
    check = check_plan(p.items, p.max_minutes, p.auto_adjust_reps, c, _disabled(db, ctx.org.id))
    if check["blockers"]:
        raise HTTPException(409, detail={"code": "blocked", "message": "有項目沒有通過檢查，不能發佈", "check": check})
    if check["warnings"] and not body.confirm_warnings:
        raise HTTPException(409, detail={"code": "confirm", "message": "有數值超出建議範圍，請再確認一次", "check": check})
    now = datetime.now(timezone.utc)
    for old in db.scalars(select(Plan).where(Plan.client_id == c.id, Plan.status == "published")):
        old.status = "archived"
    p.status = "published"
    p.published_at = now
    p.published_by = ctx.user.id
    p.reviewed_at = now
    p.confirmed_warnings = check["warnings"] if body.confirm_warnings else []
    audit_user(db, ctx, "plan.publish", "plan", p.id, {"version": p.version, "confirmedWarnings": p.confirmed_warnings})
    return plan_out(p)


@router.post("/plans/{plan_id}/reviewed")
def mark_reviewed(plan_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    """The therapist looked at the plan in the weekly review and left it as it is."""
    p, _ = _plan(db, ctx.org.id, plan_id)
    p.reviewed_at = datetime.now(timezone.utc)
    return plan_out(p)


@router.delete("/plans/{plan_id}")
def discard_draft(plan_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    p, _ = _plan(db, ctx.org.id, plan_id)
    if p.status != "draft":
        raise HTTPException(409, "只有草稿可以捨棄")
    db.delete(p)
    return {"ok": True}


# ------------------------------------------------------------------ family access, managed by the institution


class LinkIn(Camel):
    contact_name: str
    relation: str | None = None


def link_out(link: FamilyLink, db: Session) -> dict:
    devices = db.scalar(select(func.count()).select_from(FamilyDevice).where(FamilyDevice.link_id == link.id)) or 0
    return {
        "id": str(link.id), "contactName": link.contact_name, "relation": link.relation,
        "activatedAt": link.activated_at.isoformat() if link.activated_at else None,
        "revoked": link.revoked_at is not None, "devices": devices,
        "codePending": link.code_hash is not None and link.code_expires_at is not None and link.code_expires_at > datetime.now(timezone.utc),
    }


@router.get("/clients/{client_id}/family")
def family(client_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    links = db.scalars(select(FamilyLink).where(FamilyLink.client_id == c.id).order_by(FamilyLink.created_at)).all()
    notices = db.scalars(select(FamilyNotice).where(FamilyNotice.client_id == c.id).order_by(FamilyNotice.created_at.desc()).limit(30)).all()
    return {"links": [link_out(link, db) for link in links], "notices": [notice_out(n) for n in notices], "consentFamily": c.consent_family or {}}


def _new_family_code(link: FamilyLink) -> str:
    code = new_code(8)
    link.code_hash = token_hash(code)
    link.code_expires_at = datetime.now(timezone.utc) + timedelta(days=7)
    link.code_attempts = 0
    return code


@router.post("/clients/{client_id}/family", status_code=201)
def add_family(client_id: uuid.UUID, body: LinkIn, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    if not any((c.consent_family or {}).values()):
        raise HTTPException(409, "長者還沒有同意分享任何內容給家屬，請先在「同意」分頁勾選")
    link = FamilyLink(org_id=ctx.org.id, client_id=c.id, contact_name=body.contact_name.strip()[:60], relation=body.relation, created_by=ctx.user.id)
    db.add(link)
    db.flush()
    code = _new_family_code(link)
    audit_user(db, ctx, "family.link", "client", c.id, {"link": str(link.id)})
    # The code is shown once, to be handed to the family member in person. Only its hash is stored.
    return {"link": link_out(link, db), "code": code}


def _link(db: Session, org_id: uuid.UUID, link_id: uuid.UUID) -> FamilyLink:
    link = db.get(FamilyLink, link_id)
    if not link or link.org_id != org_id:
        raise HTTPException(404, "找不到這位家屬")
    return link


@router.post("/family-links/{link_id}/code")
def reissue(link_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    link = _link(db, ctx.org.id, link_id)
    if link.revoked_at:
        raise HTTPException(409, "這個連結已經停用")
    code = _new_family_code(link)
    audit_user(db, ctx, "family.code", "familyLink", link.id)
    return {"code": code}


@router.delete("/family-links/{link_id}")
def revoke(link_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    link = _link(db, ctx.org.id, link_id)
    link.revoked_at = datetime.now(timezone.utc)
    link.code_hash = None
    for d in db.scalars(select(FamilyDevice).where(FamilyDevice.link_id == link.id)):
        db.delete(d)
    audit_user(db, ctx, "family.revoke", "familyLink", link.id)
    return {"ok": True}


def notice_out(n: FamilyNotice) -> dict:
    return {
        "id": str(n.id), "kind": n.kind, "title": n.title, "body": n.body, "status": n.status,
        "weekStart": n.week_start.isoformat() if n.week_start else None,
        "createdAt": n.created_at.isoformat(), "confirmedAt": n.confirmed_at.isoformat() if n.confirmed_at else None,
        "readAt": n.read_at.isoformat() if n.read_at else None,
    }


class NoticeIn(Camel):
    kind: str
    title: str = ""
    body: dict
    alert_id: uuid.UUID | None = None


@router.post("/clients/{client_id}/family-notices", status_code=201)
def create_notice(client_id: uuid.UUID, body: NoticeIn, ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    """Drafts something for the family. It stays invisible to them until a therapist or manager confirms it."""
    c = get_client(db, ctx.org.id, client_id)
    scope = c.consent_family or {}
    if body.kind == "advice":
        if not ctx.is_therapist:
            raise HTTPException(403, "照護建議由治療師撰寫")
        items = [str(i).strip() for i in body.body.get("items", []) if str(i).strip()]
        if not 1 <= len(items) <= 3:
            raise HTTPException(422, "建議請寫一到三條")
        if any(len(i) > 40 for i in items):
            raise HTTPException(422, "每條建議請在 40 個字以內")
        if not scope.get("advice"):
            raise HTTPException(409, "長者沒有同意分享照護建議")
        payload: dict = {"items": items, "author": ctx.user.display_name}
        title = "在家可以做的事"
    elif body.kind == "event":
        if not scope.get("events"):
            raise HTTPException(409, "長者沒有同意分享事件通知")
        payload = {k: str(body.body.get(k, "")).strip() for k in ("what", "did", "you")}
        if not all(payload.values()):
            raise HTTPException(422, "三段都要填：發生了什麼、我們做了什麼、您可以做什麼")
        title = body.title.strip() or "來自機構的通知"
    elif body.kind == "weekly":
        if not scope.get("attendance"):
            raise HTTPException(409, "長者沒有同意分享出席情況")
        payload = {"text": str(body.body.get("text", "")).strip()}
        if not payload["text"]:
            raise HTTPException(422, "摘要不能是空的")
        title = body.title.strip() or "這星期的摘要"
    else:
        raise HTTPException(422, "不支援的通知類型")
    n = FamilyNotice(org_id=ctx.org.id, client_id=c.id, kind=body.kind, title=title[:80], body=payload, alert_id=body.alert_id, created_by=ctx.user.id)
    db.add(n)
    db.flush()
    audit_user(db, ctx, "family.notice.draft", "client", c.id, {"kind": body.kind})
    return notice_out(n)


@router.post("/family-notices/{notice_id}/confirm")
def confirm_notice(notice_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    n = db.get(FamilyNotice, notice_id)
    if not n or n.org_id != ctx.org.id:
        raise HTTPException(404, "找不到這則通知")
    if n.status != "confirmed":
        n.status = "confirmed"
        n.confirmed_by = ctx.user.id
        n.confirmed_at = datetime.now(timezone.utc)
        audit_user(db, ctx, "family.notice.confirm", "familyNotice", n.id)
    return notice_out(n)


@router.delete("/family-notices/{notice_id}")
def delete_notice(notice_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    n = db.get(FamilyNotice, notice_id)
    if not n or n.org_id != ctx.org.id:
        raise HTTPException(404, "找不到這則通知")
    db.delete(n)
    return {"ok": True}


@router.get("/clients/{client_id}/sessions")
def client_sessions(client_id: uuid.UUID, limit: int = 30, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    c = get_client(db, ctx.org.id, client_id)
    rows = db.scalars(select(TrainingSession).where(TrainingSession.client_id == c.id, TrainingSession.demo == c.demo)
                      .order_by(TrainingSession.started_at.desc()).limit(min(limit, 100))).all()
    return {"sessions": [{"id": str(s.id), "startedAt": s.started_at.isoformat(), "endReason": s.end_reason, "activeMinutes": s.active_minutes,
                          "repsVerified": s.reps_verified, "exercisesDone": s.exercises_done, "fatigue": s.fatigue, "pain": s.pain,
                          "followAlong": s.follow_along, "planVersion": s.plan_version} for s in rows]}
