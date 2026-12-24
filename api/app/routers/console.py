"""The therapist's console: what needs a decision, the exercise library, reports, trends, and the organisation's settings."""
from __future__ import annotations

import csv
import io
import re
import statistics
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..catalog import FEATURES, clinical_keys, exercises, param_defs
from ..db import get_db
from ..deps import UserCtx, audit_user, current_user, get_client, require
from ..models import (Alert, AuditLog, Client, ExerciseSetting, FeatureFlag, Org, ParamOverride, ParamSignoff, Report, SessionExercise,
                      TherapistTodo, TrainingSession, User)
from ..schemas import Camel
from ..security import hash_password, new_temporary_password, password_problem
from ..services import llm
from ..services import orgs as org_service
from ..services.reports import COMP_NAMES, check_narrative, template_narrative
from ..services.sessions import NOT_STARTED, week_start

router = APIRouter(tags=["console"])

TODO_TAGS = {"pain": "安全事件", "safety": "安全事件", "limit": "到達調整上下限", "target": "連續未達", "compensation": "連續未達",
             "fatigue": "安全事件", "question": "長者提問", "attendance": "出席下降", "plan": "方案待審"}
TAG_ORDER = ["安全事件", "到達調整上下限", "連續未達", "出席下降", "長者提問", "方案待審"]


# ------------------------------------------------------------------ dashboard


def _attendance_drops(db: Session, org: Org) -> dict[uuid.UUID, str]:
    """People whose last seven days fall well short of their own previous four weeks."""
    now = datetime.now(timezone.utc)
    rows = db.execute(
        select(TrainingSession.client_id, TrainingSession.started_at)
        .join(Client, Client.id == TrainingSession.client_id)
        .where(TrainingSession.org_id == org.id, TrainingSession.demo == org.demo_mode, Client.active.is_(True),
               TrainingSession.started_at >= now - timedelta(days=35), TrainingSession.end_reason.notin_(NOT_STARTED))
    ).all()
    recent: dict[uuid.UUID, int] = {}
    before: dict[uuid.UUID, int] = {}
    for client_id, started in rows:
        bucket = recent if started >= now - timedelta(days=7) else before
        bucket[client_id] = bucket.get(client_id, 0) + 1
    out = {}
    for client_id, n in before.items():
        avg = n / 4
        last = recent.get(client_id, 0)
        if avg >= 2 and last <= avg / 2:
            out[client_id] = f"最近 7 天 {last} 次，前 4 週平均每週 {avg:g} 次"
    return out


@router.get("/dashboard")
def dashboard(ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    org = ctx.org
    now = datetime.now(timezone.utc)
    monday = datetime.combine(week_start(datetime.now().date()), datetime.min.time()).astimezone()
    base = select(TrainingSession).where(TrainingSession.org_id == org.id, TrainingSession.demo == org.demo_mode, TrainingSession.started_at >= monday)
    week = db.scalars(base).all()
    started = [s for s in week if s.end_reason not in NOT_STARTED]
    summary = {
        "sessions": len(started),
        "completionRate": round(sum(1 for s in started if s.end_reason == "completed") / len(started), 2) if started else None,
        "activeClients": len({s.client_id for s in started}),
        "redAlerts": db.scalar(select(func.count()).select_from(Alert).where(Alert.org_id == org.id, Alert.demo == org.demo_mode, Alert.level == "red",
                                                                             Alert.raised_at >= monday)) or 0,
    }
    total_clients = db.scalar(select(func.count()).select_from(Client).where(Client.org_id == org.id, Client.active.is_(True), Client.demo == org.demo_mode)) or 0
    out: dict = {"summary": summary, "totalClients": total_clients, "demoMode": org.demo_mode, "role": ctx.user.role}
    if not ctx.is_therapist:
        # The manager sees the organisation's totals. Individual clinical items stay with the therapists.
        return out

    clients = {c.id: c for c in db.scalars(select(Client).where(Client.org_id == org.id, Client.active.is_(True), Client.demo == org.demo_mode))}
    todos = db.scalars(select(TherapistTodo).where(TherapistTodo.org_id == org.id, TherapistTodo.done_at.is_(None)).order_by(TherapistTodo.created_at.desc())).all()
    by_client: dict[uuid.UUID, list[dict]] = {}
    for t in todos:
        if t.client_id not in clients:
            continue
        by_client.setdefault(t.client_id, []).append({"id": str(t.id), "kind": t.kind, "tag": TODO_TAGS.get(t.kind, "其他"), "text": t.text,
                                                      "createdAt": t.created_at.isoformat(), "sessionId": str(t.session_id) if t.session_id else None})
    for client_id, text in _attendance_drops(db, org).items():
        if client_id in clients:
            by_client.setdefault(client_id, []).append({"id": None, "kind": "attendance", "tag": "出席下降", "text": text, "createdAt": now.isoformat(), "sessionId": None})
    attention = []
    for client_id, items in by_client.items():
        items.sort(key=lambda i: TAG_ORDER.index(i["tag"]) if i["tag"] in TAG_ORDER else 99)
        attention.append({"clientId": str(client_id), "name": clients[client_id].full_name, "addressAs": clients[client_id].address_as,
                          "tag": items[0]["tag"], "text": items[0]["text"], "items": items})
    attention.sort(key=lambda a: TAG_ORDER.index(a["tag"]) if a["tag"] in TAG_ORDER else 99)

    drafts = db.scalars(select(Report).join(TrainingSession, TrainingSession.id == Report.session_id)
                        .where(Report.org_id == org.id, Report.status == "draft", TrainingSession.demo == org.demo_mode)).all()
    out.update({
        "attention": attention,
        "quietClients": max(0, total_clients - len(attention)),
        "reports": {
            "pending": len(drafts),
            "batchable": sum(1 for r in drafts if not r.exceptions and r.narrative_consistent),
            "stale": sum(1 for r in drafts if r.created_at < now - timedelta(days=7)),
        },
        "unresolvedRed": db.scalar(select(func.count()).select_from(Alert).where(Alert.org_id == org.id, Alert.demo == org.demo_mode, Alert.level == "red",
                                                                                 Alert.resolution.is_(None))) or 0,
    })
    return out


@router.post("/todos/{todo_id}/done")
def todo_done(todo_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    t = db.get(TherapistTodo, todo_id)
    if not t or t.org_id != ctx.org.id:
        raise HTTPException(404, "找不到這個待辦")
    t.done_at = datetime.now(timezone.utc)
    t.done_by = ctx.user.id
    audit_user(db, ctx, "todo.done", "todo", t.id)
    return {"ok": True}


# ------------------------------------------------------------------ exercise library

JUDGES = {"armElevation": "幅度", "elbowAngle": "幅度", "kneeAngle": "幅度", "hipAngle": "幅度", "reach": "到達地標", "handOpenness": "張開幅度"}


def _judged_text(d: dict) -> list[str]:
    if not d.get("judged", True):
        return ["計次", "不判斷動作品質"]
    out = ["計次"]
    unit = d.get("unit")
    out.append("幅度" if unit == "度" else "到達位置")
    if d.get("laterality") == "alternating":
        out.append("左右對稱")
    if any(not c["shadow"] for c in d.get("compensations", [])):
        out.append("代償")
    return out


@router.get("/exercises")
def library(ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    settings = {s.exercise_id: s for s in db.scalars(select(ExerciseSetting).where(ExerciseSetting.org_id == ctx.org.id))}
    out = []
    for d in exercises().values():
        s = settings.get(d["id"])
        out.append({
            "id": d["id"], "name": d["name"], "version": d["version"], "view": d["view"], "input": d["input"], "laterality": d["laterality"],
            "unit": d["unit"], "recordLabel": d["recordLabel"], "defaultTarget": d["defaultTarget"], "maxTarget": d["maxTarget"],
            "judged": d["judged"], "judges": _judged_text(d), "reliability": d["reliability"], "lifeMeaning": d["lifeMeaning"],
            "standingPermit": d["standingPermit"], "regions": d["regions"],
            "compensations": [{"id": c["id"], "name": COMP_NAMES.get(c["id"], c["id"]), "shadow": c["shadow"]} for c in d["compensations"]],
            "purpose": d["purpose"], "start": d["start"], "steps": d["steps"],
            "enabled": s.enabled if s else True, "note": s.note if s else None,
            # No exercise has been through an evaluation set yet, so none is shown as validated.
            "validation": "unvalidated",
            "available": d["input"] != "hand",
        })
    return {"exercises": out}


class ExerciseSettingIn(Camel):
    enabled: bool
    note: str | None = None


@router.put("/exercises/{exercise_id}")
def set_exercise(exercise_id: str, body: ExerciseSettingIn, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    if exercise_id not in exercises():
        raise HTTPException(404, "動作庫裡沒有這個動作")
    s = db.scalar(select(ExerciseSetting).where(ExerciseSetting.org_id == ctx.org.id, ExerciseSetting.exercise_id == exercise_id))
    if not s:
        s = ExerciseSetting(org_id=ctx.org.id, exercise_id=exercise_id)
        db.add(s)
    s.enabled = body.enabled
    s.note = (body.note or "").strip()[:200] or None
    audit_user(db, ctx, "exercise.setting", "exercise", exercise_id, {"enabled": body.enabled})
    return {"ok": True}


# ------------------------------------------------------------------ reports


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[。！？\n])", text) if s.strip()]


def annotate(narrative: str, data: dict) -> list[dict]:
    """Splits the wording into sentences and says, for each, which data it rests on and whether it checks out."""
    general = {"activeMinutes": "活動時間", "exercisesDone": "完成", "exercisesPlanned": "排定", "cuesSpoken": "語音糾正", "cuesVisual": "畫面提示",
               "fatigue": "訓練後", "pain": "訓練前", "endReason": "本次訓練"}
    out = []
    for sentence in _sentences(narrative):
        refs = [f"item:{it['exerciseId']}" for it in data.get("items", []) if it["name"] in sentence]
        refs += [key for key, word in general.items() if word in sentence]
        out.append({"text": sentence, "refs": sorted(set(refs)), "issues": check_narrative(sentence, data)})
    return out


def report_out(r: Report, client: Client, session: TrainingSession, full: bool, signer: str | None = None) -> dict:
    out = {
        "id": str(r.id), "sessionId": str(r.session_id), "clientId": str(client.id), "clientName": client.full_name, "addressAs": client.address_as,
        "startedAt": session.started_at.isoformat(), "status": r.status, "exceptions": r.exceptions, "consistent": r.narrative_consistent,
        "source": r.narrative_source, "signedAt": r.signed_at.isoformat() if r.signed_at else None, "signedBy": signer,
        "planVersion": session.plan_version, "demo": session.demo,
    }
    if full:
        out.update({"data": r.data, "narrative": r.narrative, "sentences": annotate(r.narrative, r.data), "issues": r.narrative_issues,
                    "llmAvailable": llm.available()})
    return out


def _report(db: Session, org_id: uuid.UUID, report_id: uuid.UUID) -> tuple[Report, Client, TrainingSession]:
    r = db.get(Report, report_id)
    if not r or r.org_id != org_id:
        raise HTTPException(404, "找不到這份報告")
    client = db.get(Client, r.client_id)
    session = db.get(TrainingSession, r.session_id)
    assert client is not None and session is not None
    return r, client, session


@router.get("/reports")
def list_reports(status: str = "draft", client_id: uuid.UUID | None = None, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    q = (select(Report, Client, TrainingSession).join(Client, Client.id == Report.client_id).join(TrainingSession, TrainingSession.id == Report.session_id)
         .where(Report.org_id == ctx.org.id, TrainingSession.demo == ctx.org.demo_mode))
    if status in ("draft", "signed"):
        q = q.where(Report.status == status)
    if client_id:
        q = q.where(Report.client_id == client_id)
    rows = db.execute(q.order_by(TrainingSession.started_at.desc()).limit(200)).all()
    items = [report_out(r, c, s, full=False) for r, c, s in rows]
    if status == "draft":
        # The ones that need reading come first.
        items.sort(key=lambda i: (len(i["exceptions"]) == 0 and i["consistent"], i["startedAt"]))
    return {"reports": items, "batchable": sum(1 for i in items if i["status"] == "draft" and not i["exceptions"] and i["consistent"])}


@router.get("/reports/{report_id}")
def get_report(report_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    r, client, session = _report(db, ctx.org.id, report_id)
    signer = db.get(User, r.signed_by).display_name if r.signed_by else None  # type: ignore[union-attr]
    audit_user(db, ctx, "report.read", "report", r.id)
    return report_out(r, client, session, full=True, signer=signer)


def _set_narrative(r: Report, text: str, source: str) -> None:
    r.narrative = text.strip()
    r.narrative_source = source
    r.narrative_issues = check_narrative(r.narrative, r.data)
    r.narrative_consistent = not r.narrative_issues


class NarrativeIn(Camel):
    text: str


@router.put("/reports/{report_id}/narrative")
def edit_narrative(report_id: uuid.UUID, body: NarrativeIn, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    r, client, session = _report(db, ctx.org.id, report_id)
    if r.status == "signed":
        raise HTTPException(409, "已簽核的報告已鎖定。需要修改請先「重新開啟」，原版本會保留在紀錄中")
    if not body.text.strip():
        raise HTTPException(422, "敘述不能是空的")
    _set_narrative(r, body.text, "edited")
    audit_user(db, ctx, "report.edit", "report", r.id)
    return report_out(r, client, session, full=True)


@router.post("/reports/{report_id}/draft")
def llm_draft(report_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    """Asks the language model for a draft. The draft is checked against the data before anyone sees it as signable."""
    r, client, session = _report(db, ctx.org.id, report_id)
    if r.status == "signed":
        raise HTTPException(409, "已簽核的報告已鎖定")
    if not org_service.features(db, ctx.org.id).get("llmNarrative"):
        raise HTTPException(409, "「報告敘述草稿（LLM）」功能目前關閉")
    if not llm.available():
        raise HTTPException(409, "尚未設定語言模型。請在伺服器的 .env 設定後再試；目前使用固定句型")
    result = llm.draft_report(r.data)
    if not result:
        raise HTTPException(502, "語言模型沒有回應，敘述維持原樣")
    text, _, reply = result
    _set_narrative(r, text, "llm")
    audit_user(db, ctx, "report.llmDraft", "report", r.id, {"model": reply.model, "ms": reply.ms, "consistent": r.narrative_consistent})
    return report_out(r, client, session, full=True)


@router.post("/reports/{report_id}/reset")
def reset_narrative(report_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    r, client, session = _report(db, ctx.org.id, report_id)
    if r.status == "signed":
        raise HTTPException(409, "已簽核的報告已鎖定")
    _set_narrative(r, template_narrative(r.data), "template")
    return report_out(r, client, session, full=True)


def _sign(db: Session, ctx: UserCtx, r: Report) -> None:
    r.status = "signed"
    r.signed_by = ctx.user.id
    r.signed_at = datetime.now(timezone.utc)
    audit_user(db, ctx, "report.sign", "report", r.id, {"source": r.narrative_source})


@router.post("/reports/{report_id}/sign")
def sign(report_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    r, client, session = _report(db, ctx.org.id, report_id)
    if r.status == "signed":
        return report_out(r, client, session, full=True, signer=ctx.user.display_name)
    # Checked again at the moment of signing, against the stored data.
    r.narrative_issues = check_narrative(r.narrative, r.data)
    r.narrative_consistent = not r.narrative_issues
    if not r.narrative_consistent:
        raise HTTPException(409, detail={"code": "inconsistent", "message": "敘述和數據不一致，請先修正標示的句子", "issues": r.narrative_issues})
    _sign(db, ctx, r)
    return report_out(r, client, session, full=True, signer=ctx.user.display_name)


@router.post("/reports/batch-sign")
def batch_sign(ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    """Signs every draft that has no exception and whose wording checks out. Anything else is left for reading."""
    rows = db.scalars(select(Report).join(TrainingSession, TrainingSession.id == Report.session_id)
                      .where(Report.org_id == ctx.org.id, Report.status == "draft", TrainingSession.demo == ctx.org.demo_mode)).all()
    signed = 0
    for r in rows:
        if r.exceptions or check_narrative(r.narrative, r.data):
            continue
        _sign(db, ctx, r)
        signed += 1
    return {"signed": signed, "left": len(rows) - signed}


@router.post("/reports/{report_id}/reopen")
def reopen(report_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    r, client, session = _report(db, ctx.org.id, report_id)
    if r.status != "signed":
        raise HTTPException(409, "這份報告還沒有簽核")
    # The signed wording is kept in the audit trail as the earlier version.
    audit_user(db, ctx, "report.reopen", "report", r.id, {"narrative": r.narrative, "signedAt": r.signed_at.isoformat() if r.signed_at else None,
                                                          "signedBy": str(r.signed_by)})
    r.status = "draft"
    r.signed_by = None
    r.signed_at = None
    return report_out(r, client, session, full=True)


@router.get("/reports/{report_id}/versions")
def versions(report_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    r, _, _ = _report(db, ctx.org.id, report_id)
    rows = db.scalars(select(AuditLog).where(AuditLog.entity == "report", AuditLog.entity_id == str(r.id), AuditLog.action == "report.reopen")
                      .order_by(AuditLog.at.desc())).all()
    return {"versions": [{"at": a.at.isoformat(), "narrative": a.detail.get("narrative"), "signedAt": a.detail.get("signedAt")} for a in rows]}


CSV_HEAD = ["日期", "個案", "方案版本", "動作", "結果", "組數", "已驗證次數", "未驗證次數", "帶做次數", "達標", "接近", "未達", "紀錄項目", "峰值中位數",
            "單位", "個人基線", "可信度", "代償次數", "訓練前疼痛", "訓練後疲勞", "結束原因", "報告狀態", "資料性質"]


def _csv_rows(r: Report, client: Client, session: TrainingSession) -> list[list]:
    d = r.data
    rows = []
    for it in d.get("items", []):
        rows.append([session.started_at.astimezone().strftime("%Y-%m-%d %H:%M"), client.full_name, session.plan_version, it["name"], it["outcomeText"],
                     it["sets"], it["repsVerified"], it["repsUnverified"], it["repsLed"], it["achieved"], it["near"], it["below"], it["recordLabel"],
                     "" if it["peakMedian"] is None else round(it["peakMedian"], 2), it["unit"], "" if it["baseline"] is None else round(it["baseline"], 2),
                     it["confidence"], it["compensationReps"], d.get("pain"), d.get("fatigue"), d.get("endReasonText"),
                     "已簽核" if r.status == "signed" else "草稿", "示範資料" if session.demo else "正式資料"])
    return rows


def _csv_response(rows: list[list], filename: str) -> Response:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(CSV_HEAD)
    w.writerows(rows)
    # The byte-order mark makes Excel read the file as UTF-8.
    return Response(content="\ufeff" + buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@router.get("/reports/{report_id}/export.csv")
def export_one(report_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> Response:
    r, client, session = _report(db, ctx.org.id, report_id)
    audit_user(db, ctx, "report.export", "report", r.id)
    return _csv_response(_csv_rows(r, client, session), f"novatera-report-{session.started_at:%Y%m%d}.csv")


@router.get("/clients/{client_id}/export.csv")
def export_client(client_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> Response:
    client = get_client(db, ctx.org.id, client_id)
    rows = db.execute(select(Report, TrainingSession).join(TrainingSession, TrainingSession.id == Report.session_id)
                      .where(Report.client_id == client.id, TrainingSession.demo == client.demo).order_by(TrainingSession.started_at)).all()
    audit_user(db, ctx, "client.export", "client", client.id, {"reports": len(rows)})
    out: list[list] = []
    for r, s in rows:
        out.extend(_csv_rows(r, client, s))
    return _csv_response(out, "novatera-client-records.csv")


# ------------------------------------------------------------------ one person's trends


def _direction(values: list[float], baseline: float | None, unit: str) -> str:
    if baseline is None or len(values) < 2:
        return "unknown"
    recent = statistics.median(values[-3:])
    # A change smaller than this is treated as no change: single-camera estimates are not finer than that.
    tolerance = 8.0 if unit == "度" else max(0.05, abs(baseline) * 0.08)
    if recent - baseline > tolerance:
        return "up"
    if baseline - recent > tolerance:
        return "down"
    return "flat"


MIN_SESSIONS_FOR_TREND = 4


def trends_for(db: Session, client: Client, weeks: int) -> dict:
    lib = exercises()
    since = datetime.now(timezone.utc) - timedelta(weeks=weeks)
    rows = db.execute(
        select(SessionExercise, TrainingSession)
        .join(TrainingSession)
        .where(SessionExercise.client_id == client.id, TrainingSession.demo == client.demo, TrainingSession.started_at >= since)
        .order_by(TrainingSession.started_at)
    ).all()
    sessions = {ts.id: ts for _, ts in rows}
    by_ex: dict[str, list[tuple[SessionExercise, TrainingSession]]] = {}
    for se, ts in rows:
        by_ex.setdefault(se.exercise_id, []).append((se, ts))

    charts = []
    for ex_id, items in by_ex.items():
        d = lib.get(ex_id, {})
        measured = [(se, ts) for se, ts in items if se.peak_median is not None and se.reps_verified > 0]
        first = [se.peak_median for se, _ in measured[:3]]
        baseline = statistics.median(first) if len(measured) >= 3 else None
        points = []
        segment = 0
        prev_key = None
        for se, ts in measured:
            key = (ts.plan_version, se.definition_version)
            if prev_key is not None and key != prev_key:
                segment += 1
            prev_key = key
            total = se.reps_verified + se.reps_unverified
            trusted = se.reps_verified >= 4 and (total == 0 or se.reps_unverified / total <= 0.2) and d.get("reliability") != "低"
            points.append({"sessionId": str(ts.id), "at": ts.started_at.isoformat(), "value": round(se.peak_median, 3), "trusted": trusted,
                           "segment": segment, "planVersion": ts.plan_version, "target": (se.target or {}).get("left") or (se.target or {}).get("right")})
        values = [p["value"] for p in points]
        comp_first = [(sum(v.get("yellow", 0) + v.get("red", 0) for k, v in (se.compensations or {}).items() if k != "shadow"), se.reps_verified)
                      for se, _ in measured[: max(1, len(measured) // 2)]]
        comp_last = [(sum(v.get("yellow", 0) + v.get("red", 0) for k, v in (se.compensations or {}).items() if k != "shadow"), se.reps_verified)
                     for se, _ in measured[len(measured) // 2:]] if len(measured) >= 2 else []

        def ratio(pairs: list[tuple[int, int]]) -> float | None:
            reps = sum(n for _, n in pairs)
            return round(sum(c for c, _ in pairs) / reps, 2) if reps else None

        charts.append({
            "exerciseId": ex_id, "name": d.get("name", ex_id), "unit": d.get("unit", ""), "recordLabel": d.get("recordLabel", ""),
            "lifeMeaning": d.get("lifeMeaning"), "reliability": d.get("reliability", "中"), "judged": d.get("judged", True),
            "baseline": round(baseline, 3) if baseline is not None else None, "points": points,
            "enough": len(measured) >= MIN_SESSIONS_FOR_TREND, "needMore": max(0, MIN_SESSIONS_FOR_TREND - len(measured)),
            "direction": _direction(values, baseline, d.get("unit", "")) if len(measured) >= MIN_SESSIONS_FOR_TREND else "unknown",
            "compensationEarly": ratio(comp_first), "compensationLate": ratio(comp_last), "sessions": len(items),
        })

    started = [s for s in sessions.values() if s.end_reason not in NOT_STARTED]
    with_direction = [c for c in charts if c["direction"] != "unknown"]
    return {
        "weeks": weeks,
        "lifeGoal": client.life_goal,
        "related": {"total": len(with_direction), "up": sum(1 for c in with_direction if c["direction"] == "up"),
                    "down": sum(1 for c in with_direction if c["direction"] == "down")},
        "charts": charts,
        "completionRate": round(sum(1 for s in started if s.end_reason == "completed") / len(started), 2) if started else None,
        "perWeek": round(len(started) / weeks, 1) if started else 0,
        "sessions": len(started),
        "disclaimer": "趨勢來自單一攝影機的估計，不是醫療量測。",
    }


@router.get("/clients/{client_id}/trends")
def client_trends(client_id: uuid.UUID, weeks: int = 4, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    client = get_client(db, ctx.org.id, client_id)
    if weeks not in (4, 12):
        raise HTTPException(422, "期間可選 4 週或 12 週")
    if not org_service.features(db, ctx.org.id).get("trends"):
        raise HTTPException(409, "「趨勢分析」功能目前關閉")
    audit_user(db, ctx, "client.trends", "client", client.id)
    return trends_for(db, client, weeks)


@router.get("/sessions/{session_id}")
def session_detail(session_id: uuid.UUID, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    s = db.get(TrainingSession, session_id)
    if not s or s.org_id != ctx.org.id:
        raise HTTPException(404, "找不到這次訓練")
    r = db.scalar(select(Report).where(Report.session_id == s.id))
    return {"id": str(s.id), "clientId": str(s.client_id), "startedAt": s.started_at.isoformat(), "endedAt": s.ended_at.isoformat(),
            "endReason": s.end_reason, "planVersion": s.plan_version, "activeMinutes": s.active_minutes, "demo": s.demo,
            "events": s.record.get("events", []), "reportId": str(r.id) if r else None}


# ------------------------------------------------------------------ organisation settings


@router.get("/settings")
def get_settings_view(ctx: UserCtx = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    org = ctx.org
    defs = param_defs()
    overrides = {o.key: o.value for o in db.scalars(select(ParamOverride).where(ParamOverride.org_id == org.id))}
    feats = org_service.features(db, org.id)
    signoff = org_service.current_signoff(db, org.id)
    real_clients = db.scalar(select(func.count()).select_from(Client).where(Client.org_id == org.id, Client.demo.is_(False))) or 0
    return {
        "org": {"id": str(org.id), "name": org.name, "phone": org.phone, "demoMode": org.demo_mode},
        "params": [{**d, "default": d["value"], "value": overrides.get(k, d["value"]), "changed": k in overrides} for k, d in defs.items()],
        "features": [{"key": k, **v, "enabled": feats[k]} for k, v in FEATURES.items()],
        "signoff": {"signerName": signoff.signer_name, "licenceNo": signoff.licence_no, "signedAt": signoff.signed_at.isoformat()} if signoff else None,
        "realClients": real_clients,
        "llm": {"configured": llm.available()},
        "role": ctx.user.role,
    }


class ParamIn(Camel):
    value: float | None  # None resets to the default


@router.put("/settings/params/{key}")
def set_param(key: str, body: ParamIn, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    d = param_defs().get(key)
    if not d:
        raise HTTPException(404, "沒有這個參數")
    clinical = key in clinical_keys()
    if clinical and not ctx.is_therapist:
        raise HTTPException(403, "臨床參數只有治療師能改")
    row = db.scalar(select(ParamOverride).where(ParamOverride.org_id == ctx.org.id, ParamOverride.key == key))
    if body.value is None:
        if row:
            db.delete(row)
    else:
        if not d["min"] <= body.value <= d["max"]:
            raise HTTPException(422, f"「{d['label']}」要在 {d['min']:g} 到 {d['max']:g} 之間")
        if row:
            row.value = body.value
            row.updated_by = ctx.user.id
            row.updated_at = datetime.now(timezone.utc)
        else:
            db.add(ParamOverride(org_id=ctx.org.id, key=key, value=body.value, updated_by=ctx.user.id))
    back_to_demo = False
    if clinical and not ctx.org.demo_mode:
        org_service.invalidate_signoff(db, ctx.org)
        back_to_demo = True
    audit_user(db, ctx, "param.set", "param", key, {"value": body.value, "clinical": clinical})
    return {"ok": True, "backToDemo": back_to_demo}


class FeatureIn(Camel):
    enabled: bool


@router.put("/settings/features/{key}")
def set_feature(key: str, body: FeatureIn, ctx: UserCtx = Depends(require("therapist", "admin")), db: Session = Depends(get_db)) -> dict:
    f = FEATURES.get(key)
    if not f:
        raise HTTPException(404, "沒有這個功能")
    if not f.get("built", True):
        raise HTTPException(409, "這項功能還沒有完成，暫時不能開啟")
    if f["elderFacing"] and not ctx.is_therapist:
        raise HTTPException(403, "長者會用到的功能，要由治療師決定開關")
    row = db.scalar(select(FeatureFlag).where(FeatureFlag.org_id == ctx.org.id, FeatureFlag.key == key))
    if row:
        row.enabled = body.enabled
        row.updated_by = ctx.user.id
        row.updated_at = datetime.now(timezone.utc)
    else:
        db.add(FeatureFlag(org_id=ctx.org.id, key=key, enabled=body.enabled, updated_by=ctx.user.id))
    back_to_demo = False
    # Switching on something elders will use that the signature did not cover makes the signature stale.
    if f["elderFacing"] and body.enabled and not ctx.org.demo_mode:
        signoff = org_service.current_signoff(db, ctx.org.id)
        if not signoff or not signoff.features.get(key):
            org_service.invalidate_signoff(db, ctx.org)
            back_to_demo = True
    audit_user(db, ctx, "feature.set", "feature", key, {"enabled": body.enabled})
    return {"ok": True, "backToDemo": back_to_demo}


class SignoffIn(Camel):
    signer_name: str
    licence_no: str
    confirm: bool = False


@router.post("/settings/signoff")
def signoff(body: SignoffIn, ctx: UserCtx = Depends(require("therapist")), db: Session = Depends(get_db)) -> dict:
    """An occupational therapist puts their name to the clinical values in force and to the unvalidated features that are on.

    This ends demonstration mode. It is a person's professional decision, recorded with their licence number;
    nothing in the product can make it for them.
    """
    if not body.confirm or not body.signer_name.strip() or not body.licence_no.strip():
        raise HTTPException(422, "請填寫姓名與執業執照字號，並勾選確認")
    params = org_service.effective_params(db, ctx.org.id)
    feats = org_service.features(db, ctx.org.id)
    org_service.invalidate_signoff(db, ctx.org)
    db.add(ParamSignoff(org_id=ctx.org.id, signed_by=ctx.user.id, signer_name=body.signer_name.strip()[:80], licence_no=body.licence_no.strip()[:40],
                        params={k: params[k] for k in sorted(clinical_keys())}, features=feats))
    ctx.org.demo_mode = False
    audit_user(db, ctx, "params.signoff", "org", ctx.org.id, {"features": [k for k, v in feats.items() if v]})
    return {"ok": True, "demoMode": False}


class OrgIn(Camel):
    name: str | None = None
    phone: str | None = None


@router.patch("/settings/org")
def patch_org(body: OrgIn, ctx: UserCtx = Depends(require("admin")), db: Session = Depends(get_db)) -> dict:
    if body.name is not None and body.name.strip():
        ctx.org.name = body.name.strip()[:120]
    if body.phone is not None:
        ctx.org.phone = body.phone.strip()[:30] or None
    audit_user(db, ctx, "org.update", "org", ctx.org.id)
    return {"ok": True}


class UserIn(Camel):
    email: str
    display_name: str
    role: str
    password: str


@router.get("/users")
def users(ctx: UserCtx = Depends(require("admin")), db: Session = Depends(get_db)) -> dict:
    rows = db.scalars(select(User).where(User.org_id == ctx.org.id).order_by(User.created_at)).all()
    return {"users": [{"id": str(u.id), "email": u.email, "name": u.display_name, "role": u.role, "active": u.active,
                       "mustChangePassword": u.must_change_password} for u in rows]}


@router.post("/users", status_code=201)
def create_user(body: UserIn, ctx: UserCtx = Depends(require("admin")), db: Session = Depends(get_db)) -> dict:
    email = body.email.strip().lower()
    if body.role not in ("admin", "therapist", "staff"):
        raise HTTPException(422, "角色不正確")
    if "@" not in email or not body.display_name.strip():
        raise HTTPException(422, "請填寫姓名與電子郵件")
    problem = password_problem(body.password, email=email, name=body.display_name.strip())
    if problem:
        raise HTTPException(422, problem)
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(409, "這個電子郵件已經有帳號")
    # The manager chose this password, so it is a first password only: the person sets their own at first sign-in.
    u = User(org_id=ctx.org.id, email=email, display_name=body.display_name.strip()[:80], role=body.role, password_hash=hash_password(body.password),
             must_change_password=True)
    db.add(u)
    db.flush()
    audit_user(db, ctx, "user.create", "user", u.id, {"role": body.role})
    return {"id": str(u.id)}


class UserPatch(Camel):
    active: bool | None = None
    role: str | None = None


@router.patch("/users/{user_id}")
def patch_user(user_id: uuid.UUID, body: UserPatch, ctx: UserCtx = Depends(require("admin")), db: Session = Depends(get_db)) -> dict:
    u = db.get(User, user_id)
    if not u or u.org_id != ctx.org.id:
        raise HTTPException(404, "找不到這個帳號")
    if u.id == ctx.user.id and (body.active is False or (body.role and body.role != "admin")):
        raise HTTPException(409, "不能停用自己或拿掉自己的管理權限")
    if body.active is not None:
        u.active = body.active
    if body.role:
        if body.role not in ("admin", "therapist", "staff"):
            raise HTTPException(422, "角色不正確")
        u.role = body.role
    audit_user(db, ctx, "user.update", "user", u.id, body.model_dump(exclude_none=True))
    return {"ok": True}


@router.post("/users/{user_id}/reset-password")
def reset_password(user_id: uuid.UUID, ctx: UserCtx = Depends(require("admin")), db: Session = Depends(get_db)) -> dict:
    """For someone who has forgotten their password: a one-time password, shown to the manager once.

    The person's existing sign-ins stop working, and the one-time password only lets them choose their own.
    """
    u = db.get(User, user_id)
    if not u or u.org_id != ctx.org.id:
        raise HTTPException(404, "找不到這個帳號")
    if u.id == ctx.user.id:
        raise HTTPException(409, "自己的密碼請用「變更密碼」")
    temporary = new_temporary_password()
    u.password_hash = hash_password(temporary)
    u.password_changed_at = datetime.now(timezone.utc).replace(microsecond=0)
    u.must_change_password = True
    audit_user(db, ctx, "user.password.reset", "user", u.id)
    return {"temporaryPassword": temporary}


@router.get("/audit")
def audit_log(limit: int = 100, ctx: UserCtx = Depends(require("admin")), db: Session = Depends(get_db)) -> dict:
    rows = db.scalars(select(AuditLog).where(AuditLog.org_id == ctx.org.id).order_by(AuditLog.at.desc()).limit(min(limit, 500))).all()
    names = {str(u.id): u.display_name for u in db.scalars(select(User).where(User.org_id == ctx.org.id))}
    # The manager sees who did what and when; the content of clinical records is not repeated here.
    return {"entries": [{"at": a.at.isoformat(), "actor": names.get(a.actor_id or "", a.actor_type), "actorType": a.actor_type, "action": a.action,
                         "entity": a.entity, "entityId": a.entity_id} for a in rows]}
