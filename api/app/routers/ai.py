"""The station's calls that involve a model or the kept skeleton data: the closing line, the coach,
the elder's progress view, the skeleton series, and the optional scene check."""
import base64
import json
import re
import time
import uuid
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..catalog import exercises
from ..config import get_settings
from ..db import get_db
from ..deps import StationCtx, UserCtx, audit, audit_user, current_station, get_client, require
from ..hub import hub
from ..models import Alert, PoseSeries, TrainingSession
from ..net import is_local_peer, vlm_is_local
from ..schemas import Camel
from ..services import coach, landmarks, llm, posture, vlm
from ..services import orgs as org_service
from ..services.sessions import week_stamps

router = APIRouter(tags=["ai"])


def _session(db: Session, org_id: uuid.UUID, session_id: uuid.UUID) -> TrainingSession:
    s = db.get(TrainingSession, session_id)
    if not s or s.org_id != org_id:
        raise HTTPException(404, "找不到這次訓練")
    return s


@router.post("/station/sessions/{session_id}/line")
def closing_line(session_id: uuid.UUID, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    """One personal line for the end of the session, from this session's own numbers. Empty when not available."""
    s = _session(db, ctx.org.id, session_id)
    if not org_service.features(db, ctx.org.id).get("llmSummary") or not llm.available():
        return {"text": None, "source": None, "reason": "off" if llm.available() else "notConfigured"}
    client = get_client(db, ctx.org.id, s.client_id)
    lib = exercises()
    done = [e for e in s.exercises if e.outcome == "done" and e.reps_verified > 0]
    if s.end_reason != "completed" or not done:
        # A session that ended early gets the fixed, gentle wording. Nothing is generated about it.
        return {"text": None, "source": None, "reason": "notCompleted"}
    best = max(done, key=lambda e: e.achieved / max(1, e.reps_verified))
    facts = {
        "完成的動作數": s.exercises_done,
        "總下數": s.reps_verified + s.reps_led,
        "做得最穩的動作": lib.get(best.exercise_id, {}).get("spokenName", ""),
        "這星期第幾次": sum(week_stamps(db, client, datetime.now().date())),
    }
    reply = llm.session_line(facts, client.address_as)
    if not reply:
        return {"text": None, "source": None, "reason": "rejected"}
    audit(db, org_id=ctx.org.id, actor_type="station", actor_id=str(ctx.station.id), action="llm.sessionLine", entity="session",
          entity_id=str(s.id), detail={"ms": reply[1].ms, "model": reply[1].model})
    return {"text": reply[0], "source": "llm", "ms": reply[1].ms}


class CoachIn(Camel):
    client_id: uuid.UUID
    question: str


@router.post("/station/coach")
def ask_coach(body: CoachIn, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    feats = org_service.features(db, ctx.org.id)
    if not feats.get("aiCoach"):
        raise HTTPException(409, "「AI 教練問答」功能目前關閉")
    client = get_client(db, ctx.org.id, body.client_id)
    if not body.question.strip():
        raise HTTPException(422, "沒有聽到問題")
    out = coach.answer(db, client, body.question, use_llm=True)
    if out["action"] == "callStaff":
        a = Alert(org_id=ctx.org.id, station_id=ctx.station.id, client_id=client.id, level="red", code="help",
                  text=f"向教練說：「{body.question.strip()[:60]}」", demo=client.demo)
        db.add(a)
        db.flush()
        hub.notify_staff(ctx.org.id, {"type": "alert", "alert": {"id": str(a.id), "level": "red", "code": "help", "text": a.text,
                                                                 "stationId": str(ctx.station.id), "stationName": ctx.station.name,
                                                                 "clientId": str(client.id), "clientName": client.address_as,
                                                                 "raisedAt": a.raised_at.isoformat()}})
    return out


@router.get("/station/coach/suggestions")
def coach_suggestions(ctx: StationCtx = Depends(current_station)) -> dict:
    return {"suggestions": coach.SUGGESTIONS}


@router.get("/station/clients/{client_id}/trend")
def elder_trend(client_id: uuid.UUID, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    if not org_service.features(db, ctx.org.id).get("elderTrends"):
        return {"enabled": False, "items": []}
    client = get_client(db, ctx.org.id, client_id)
    return {"enabled": True, "items": [landmarks.compare(db, client, ex_id) for ex_id in landmarks.comparable_exercises()]}


# ------------------------------------------------------------------ skeleton series (positions only, never images)

MAX_POSE_BYTES = 6_000_000


@router.post("/station/sessions/{session_id}/pose")
async def save_pose(session_id: uuid.UUID, request: Request, hz: float, frames: int, ctx: StationCtx = Depends(current_station),
                    db: Session = Depends(get_db)) -> dict:
    s = _session(db, ctx.org.id, session_id)
    data = await request.body()
    if not data or len(data) > MAX_POSE_BYTES:
        raise HTTPException(413, "骨架資料太大或是空的")
    if db.scalar(select(PoseSeries.id).where(PoseSeries.session_id == s.id)):
        return {"saved": True, "new": False}
    days = int(org_service.effective_params(db, ctx.org.id).get("data.poseSeriesRetentionDays", get_settings().pose_series_retention_days))
    db.add(PoseSeries(session_id=s.id, hz=hz, frames=frames, data=data, expires_at=datetime.now(timezone.utc) + timedelta(days=days)))
    return {"saved": True, "new": True, "keptDays": days}


@router.get("/sessions/{session_id}/pose")
def get_pose(session_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> Response:
    s = _session(db, ctx.org.id, session_id)
    row = db.scalar(select(PoseSeries).where(PoseSeries.session_id == s.id))
    if not row:
        raise HTTPException(404, "這次訓練沒有骨架資料，或已超過保存期限")
    audit_user(db, ctx, "pose.read", "session", s.id)
    return Response(content=row.data, media_type="application/octet-stream",
                    headers={"X-Pose-Hz": str(row.hz), "X-Pose-Frames": str(row.frames), "X-Pose-Expires": row.expires_at.isoformat()})


def purge_expired_pose(db: Session) -> int:
    rows = db.scalars(select(PoseSeries).where(PoseSeries.expires_at < datetime.now(timezone.utc))).all()
    for r in rows:
        db.delete(r)
    return len(rows)


# ------------------------------------------------------------------ scene check with a local vision model


SCENE_PROMPT = (
    "這是一張復健訓練站的鏡頭畫面。只回答一個 JSON 物件，不要其他文字，四個鍵都用 true、false 或 null（看不出來）："
    '{"personSeated": 畫面中有人坐在椅子上, "chairHasBack": 椅子有靠背, "clutter": 人的周圍地上有雜物, "backlit": 人背對窗戶或強光}'
)
SCENE_LABELS = {"personSeated": "有人坐在椅子上", "chairHasBack": "椅子有靠背", "clutter": "周圍地上有雜物", "backlit": "背對窗戶或強光"}


class SceneIn(Camel):
    image: str  # a small JPEG, base64


@router.post("/station/scene-check")
def scene_check(body: SceneIn, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    """Sends one small still to the vision model on the local network and returns its reading as a hint for staff.

    The still is held in memory for the call and never written anywhere. The call is refused unless the
    model's address is local, so a frame cannot be sent out of the building by a configuration mistake.
    """
    s = get_settings()
    if not org_service.features(db, ctx.org.id).get("vlmSceneCheck"):
        raise HTTPException(409, "「本機 VLM 場景檢查」功能目前關閉")
    if not s.vlm_base_url:
        raise HTTPException(409, "尚未設定本機視覺模型")
    if not vlm_is_local(s.vlm_base_url):
        raise HTTPException(409, "視覺模型的位址不在本機或區域網路內，為了不讓影像離開現場，已拒絕這次檢查")
    try:
        raw = base64.b64decode(body.image.split(",")[-1], validate=True)
    except Exception:
        raise HTTPException(422, "影像格式不正確") from None
    if len(raw) > 400_000:
        raise HTTPException(413, "影像太大")
    payload = {
        "model": s.vlm_model or "local", "max_tokens": 120, "temperature": 0,
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": SCENE_PROMPT},
            {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(raw).decode()}},
        ]}],
    }
    started = datetime.now(timezone.utc)
    try:
        with httpx.Client(timeout=30) as http:
            r = http.post(s.vlm_base_url.rstrip("/") + "/chat/completions", json=payload)
            r.raise_for_status()
            text = r.json()["choices"][0]["message"]["content"] or ""
    except Exception:
        raise HTTPException(502, "本機視覺模型沒有回應") from None
    ms = round((datetime.now(timezone.utc) - started).total_seconds() * 1000)
    m = re.search(r"\{.*\}", text, re.S)
    try:
        parsed = json.loads(m.group(0)) if m else None
    except ValueError:
        parsed = None
    if not isinstance(parsed, dict):
        result = {"readable": False, "items": [], "ms": ms}
    else:
        items = [{"key": k, "label": label, "value": parsed.get(k) if isinstance(parsed.get(k), bool) else None} for k, label in SCENE_LABELS.items()]
        result = {"readable": True, "items": items, "ms": ms}
    result["note"] = "AI 輔助判讀，尚未驗證，請以現場目視為準。"
    hub.notify_staff(ctx.org.id, {"type": "sceneCheck", "stationId": str(ctx.station.id), "result": result})
    return result


@router.post("/stations/{station_id}/scene-check")
def request_scene_check(station_id: uuid.UUID, ctx: UserCtx = Depends(require("staff", "therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    """Staff ask a station to take one still and have the local model read it."""
    s = get_settings()
    if not org_service.features(db, ctx.org.id).get("vlmSceneCheck"):
        raise HTTPException(409, "「本機 VLM 場景檢查」功能目前關閉")
    if not s.vlm_base_url or not vlm_is_local(s.vlm_base_url):
        raise HTTPException(409, "尚未設定本機視覺模型，請用目視完成檢查")
    if not hub.send_station(station_id, {"type": "sceneCheck"}):
        raise HTTPException(503, "訓練站沒有連線")
    return {"ok": True}


# ------------------------------------------------------------------ posture reminders from a local vision model


class PostureFacts(Camel):
    """What the station's rules measured at the moment of the still. Numbers and codes only."""
    step: str | None = None
    sides: dict[str, float] = {}
    lagging: str | None = None
    rule_cue: str | None = None


class PostureIn(Camel):
    image: str  # a small JPEG, base64
    exercise_id: str
    trigger: str = "issue"
    facts: PostureFacts = PostureFacts()


# One station, one question at a time: a still that is asked about while another is being answered is dropped.
_last_asked: dict[str, float] = {}
POSTURE_MIN_GAP_S = 2.0


def _posture_model(db: Session, ctx: StationCtx) -> tuple[str, str]:
    """The local model's address and name, or the reason posture reminders are not available."""
    s = get_settings()
    if not org_service.features(db, ctx.org.id).get("vlmPostureCoach"):
        raise HTTPException(409, "「VLM 即時姿勢提醒」功能目前關閉")
    if not s.vlm_base_url or not s.vlm_model:
        raise HTTPException(409, "尚未設定本機視覺模型（執行 scripts/setup-vlm.sh）")
    if not vlm_is_local(s.vlm_base_url):
        raise HTTPException(409, "視覺模型的位址不在本機或區域網路內，為了不讓影像離開現場，已拒絕這次要求")
    # A model that is installed is not necessarily one that can answer in time (see services/vlm.py): the one
    # used is the one that has answered a question of this kind, which may be an installed fallback.
    verdict = vlm.resolve()
    if not verdict.choice:
        raise HTTPException(409, (verdict.reason or "本機視覺模型目前不能使用") + (f"（{verdict.fix}）" if verdict.fix else ""))
    return verdict.choice.base, verdict.choice.model


@router.post("/station/posture-coach")
def posture_coach(body: PostureIn, request: Request, ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    """One still and the rules' measurements go to the local vision model; one checked sentence, or nothing, comes back.

    The still is held in memory for the call and never written anywhere. What the model writes is not
    passed on as it is: services/posture.py decides whether it may be said, and falls back to the
    exercise's fixed sentence, or to silence, when it may not.
    """
    base, model = _posture_model(db, ctx)
    # The model being local is half of it; the still must also not have travelled here from outside.
    # (Behind a reverse proxy this sees the proxy's address: such a deployment must keep this feature off
    # unless the proxy and the stations are on the same private network. See docs/ARCHITECTURE.md.)
    if not is_local_peer(request.client.host if request.client else None):
        raise HTTPException(409, "訓練站和伺服器不在同一個區域網路，為了不讓影像離開現場，已拒絕這次要求")
    ex = exercises().get(body.exercise_id)
    if not ex or ex.get("input") != "pose":
        raise HTTPException(422, "這個動作不能用姿勢提醒")
    try:
        raw = base64.b64decode(body.image.split(",")[-1], validate=True)
    except Exception:
        raise HTTPException(422, "影像格式不正確") from None
    if len(raw) > 300_000:
        raise HTTPException(413, "影像太大")
    key = str(ctx.station.id)
    now = time.monotonic()
    if now - _last_asked.get(key, -1e9) < POSTURE_MIN_GAP_S:
        raise HTTPException(429, "上一張還在判讀")
    _last_asked[key] = now

    allowed = set(posture.correction_ids(body.exercise_id))
    facts = {
        "step": body.facts.step if body.facts.step in ("start", "more", "hold", "back") else None,
        "sides": {k: max(0.0, min(1.5, float(v))) for k, v in body.facts.sides.items() if k in ("left", "right")},
        "lagging": body.facts.lagging if body.facts.lagging in ("left", "right") else None,
        "ruleCue": body.facts.rule_cue if body.facts.rule_cue in allowed else None,
    }
    payload = {
        # A short answer in JSON and nothing else: every extra word the model writes is delay for the person.
        "model": model, "max_tokens": 64, "temperature": 0, "stream": False, "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": posture.SYSTEM},
            {"role": "user", "content": [
                {"type": "text", "text": posture.build_user_text(body.exercise_id, facts)},
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(raw).decode()}},
            ]},
        ],
    }
    started = time.monotonic()
    try:
        with httpx.Client(timeout=get_settings().vlm_timeout_s) as http:
            r = http.post(base + "/chat/completions", json=payload)
            r.raise_for_status()
            answer = r.json()
            text = answer["choices"][0]["message"]["content"] or ""
    except Exception:
        # No answer in time is not an error for the person exercising: nothing is said, the rules carry on.
        return {"source": "none", "issue": None, "advice": None, "ms": round((time.monotonic() - started) * 1000), "model": model, "rejected": "noReply", "modelView": None}
    ms = round((time.monotonic() - started) * 1000)
    verdict = posture.check(body.exercise_id, text, facts)
    advice = verdict.advice
    usage = answer.get("usage") if isinstance(answer.get("usage"), dict) else {}
    return {
        "source": advice.source if advice else "none",
        "issue": advice.issue if advice else None,
        "advice": advice.text if advice else None,
        "ms": ms,
        "model": model,
        "rejected": verdict.rejected,
        "modelView": verdict.model_view,
        # How much the model read and wrote, for judging where the time goes. Counts only.
        "tokens": {"prompt": usage.get("prompt_tokens"), "completion": usage.get("completion_tokens")},
    }


@router.post("/station/posture-coach/warmup")
def posture_warmup(ctx: StationCtx = Depends(current_station), db: Session = Depends(get_db)) -> dict:
    """Asks the local model for one word, so that it is in memory before the first exercise. No picture is sent."""
    base, model = _posture_model(db, ctx)
    started = time.monotonic()
    try:
        with httpx.Client(timeout=120) as http:
            r = http.post(base + "/chat/completions", json={"model": model, "max_tokens": 4, "temperature": 0, "stream": False, "messages": [{"role": "user", "content": "好"}]})
            r.raise_for_status()
    except Exception:
        return {"ok": False, "ms": round((time.monotonic() - started) * 1000), "model": model}
    return {"ok": True, "ms": round((time.monotonic() - started) * 1000), "model": model}
