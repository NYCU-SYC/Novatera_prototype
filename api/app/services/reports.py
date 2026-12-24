"""The therapist's per-session report.

The numbers are computed by rule from the session record. The wording is a
draft: a template by default, a language model's rewrite when one is
configured. Either way, every number in the wording must be one the data
contains, and diagnostic or predictive language is not allowed; a draft that
fails either check cannot be signed until a person fixes it.
"""
from __future__ import annotations

import re
import statistics
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..catalog import exercises
from ..models import Client, Report, SessionExercise, TrainingSession

COMP_NAMES = {
    "shrug": "聳肩", "trunkLean": "軀幹側傾", "headDown": "低頭", "trunkRotation": "軀幹旋轉", "hipLift": "臀部離開椅面",
    "trunkBack": "軀幹後仰", "trunkForward": "軀幹前傾", "shoulderForward": "肩前突",
}
END_REASONS = {
    "completed": "完成", "early:elder": "長者提早結束", "early:staff": "人員結束", "early:timeCap": "達到時間上限",
    "early:tired": "多次休息後提早結束", "notStarted:unwell": "未開始：身體狀況未確認", "notStarted:pain": "未開始：疼痛",
    "notStarted:noAnswer": "未開始：未回答", "notStarted:notConfirmed": "未開始：無人確認身分",
    "stopped:pain": "因疼痛停止", "stopped:fallSuspected": "疑似倒地警示後停止",
}
OUTCOMES = {
    "done": "完成", "followAlong": "跟做（未驗證）", "skipped:pain": "因疼痛停止", "skipped:outOfReach": "降階後仍未達，已換動作",
    "skipped:persistentIssue": "代償持續，已換動作", "skipped:noPermit": "無站立許可，未做", "skipped:shortened": "短版未排入",
    "notReached": "未進行",
}
# Wording a session report must not use: it would read as a diagnosis, a prognosis or a prescription.
BANNED = ["診斷", "確診", "惡化", "退化", "預後", "痊癒", "治癒", "處方", "劑量", "用藥", "服藥", "病情", "病變", "風險評估為", "跌倒風險高",
          "建議就醫", "應該停止復健", "中風復發", "失智"]


def _fmt(v: float | None, unit: str) -> str | None:
    if v is None:
        return None
    return f"{round(v)}°" if unit == "度" else f"{v:.2f}"


def _confidence(reliability: str, verified: int, unverified: int, follow_along: bool) -> str:
    """How far the main measure can be trusted: single-camera reliability, cut down by unverified reps."""
    if follow_along or verified == 0:
        return "無"
    level = {"高": 2, "中": 1, "低": 0}.get(reliability, 1)
    if unverified / max(1, verified + unverified) > 0.2:
        level -= 1
    if verified < 4:
        level -= 1
    return ["低", "中", "高"][max(0, min(2, level))]


def baseline_for(db: Session, client: Client, exercise_id: str, before: TrainingSession) -> float | None:
    """The person's own starting point: median peak over their first three sessions of this exercise."""
    rows = db.scalars(
        select(SessionExercise.peak_median)
        .join(TrainingSession)
        .where(SessionExercise.client_id == client.id, SessionExercise.exercise_id == exercise_id,
               SessionExercise.peak_median.is_not(None), TrainingSession.demo == before.demo,
               TrainingSession.started_at < before.started_at)
        .order_by(TrainingSession.started_at)
        .limit(3)
    ).all()
    return statistics.median(rows) if rows else None


def prior_four_weeks(db: Session, client: Client, exercise_id: str, before: TrainingSession) -> float | None:
    rows = db.scalars(
        select(SessionExercise.peak_median)
        .join(TrainingSession)
        .where(SessionExercise.client_id == client.id, SessionExercise.exercise_id == exercise_id,
               SessionExercise.peak_median.is_not(None), TrainingSession.demo == before.demo,
               TrainingSession.started_at < before.started_at,
               TrainingSession.started_at >= before.started_at - timedelta(days=28))
    ).all()
    return statistics.median(rows) if rows else None


def build_data(db: Session, client: Client, session: TrainingSession) -> tuple[dict, list[str]]:
    lib = exercises()
    record = session.record
    events = record.get("events", [])
    planned = [e for e in session.exercises if e.outcome != "skipped:shortened"]
    done = [e for e in session.exercises if e.outcome in ("done", "followAlong")]
    items = []
    for se in session.exercises:
        d = lib.get(se.exercise_id, {})
        unit = d.get("unit", "")
        base = baseline_for(db, client, se.exercise_id, session)
        prior = prior_four_weeks(db, client, se.exercise_id, session)
        comps = {k: v for k, v in (se.compensations or {}).items() if k != "shadow"}
        items.append({
            "exerciseId": se.exercise_id,
            "name": d.get("name", se.exercise_id),
            "recordLabel": d.get("recordLabel", ""),
            "unit": unit,
            "judged": d.get("judged", True),
            "outcome": se.outcome,
            "outcomeText": OUTCOMES.get(se.outcome, se.outcome),
            "sets": se.sets,
            "repsVerified": se.reps_verified,
            "repsUnverified": se.reps_unverified,
            "repsLed": se.reps_led,
            "achieved": se.achieved,
            "near": se.near,
            "below": se.below,
            "peakMedian": se.peak_median,
            "peakBest": se.peak_best,
            "peakLeft": se.peak_left,
            "peakRight": se.peak_right,
            "baseline": base,
            "prior4w": prior,
            "vsBaseline": (se.peak_median - base) if se.peak_median is not None and base is not None else None,
            "vsPrior4w": (se.peak_median - prior) if se.peak_median is not None and prior is not None else None,
            "compensations": comps,
            "compensationReps": sum(v.get("yellow", 0) + v.get("red", 0) for v in comps.values()),
            "meanRepSeconds": round(se.mean_rep_ms / 1000, 1) if se.mean_rep_ms else None,
            "downgraded": se.downgraded,
            "abilityLimited": se.ability_limited,
            "tired": se.tired,
            "confidence": _confidence(d.get("reliability", "中"), se.reps_verified, se.reps_unverified, se.outcome == "followAlong"),
            "reliability": d.get("reliability", "中"),
        })

    feedback = [e["event"] for e in events if e.get("type") == "feedback"]
    cues_spoken = sum(1 for e in feedback if e.get("type") == "cue" and e.get("spoken"))
    cues_visual = sum(1 for e in feedback if e.get("type") == "cue" and not e.get("spoken"))
    safety = [e for e in events if e.get("type") in ("safety", "exit")]
    clarity = [e for e in events if e.get("type") == "clarity" and e.get("ms", 0) > 0]
    data = {
        "endReason": session.end_reason,
        "endReasonText": END_REASONS.get(session.end_reason, session.end_reason),
        "activeMinutes": session.active_minutes,
        "exercisesPlanned": len(planned),
        "exercisesDone": len(done),
        "completionRate": round(len(done) / len(planned), 2) if planned else 0,
        "repsVerified": session.reps_verified,
        "repsLed": session.reps_led,
        "wellbeing": session.wellbeing,
        "pain": session.pain,
        "fatigue": session.fatigue,
        "shortened": session.shortened,
        "followAlong": session.follow_along,
        "items": items,
        "cuesSpoken": cues_spoken,
        "cuesVisual": cues_visual,
        "corrected": sum(1 for e in feedback if e.get("type") == "corrected"),
        "safetyEvents": [{"type": e.get("type"), "kind": e.get("kind"), "via": e.get("via")} for e in safety],
        "clarityEpisodes": len(clarity),
        # Posture reminders said by the AI coach, word for word, so the therapist can read what a model told the person.
        "aiCoach": [
            {"exerciseId": e.get("exerciseId"), "name": lib.get(e.get("exerciseId"), {}).get("name", e.get("exerciseId")),
             "source": e.get("source"), "issue": e.get("issue"), "text": str(e.get("text", ""))[:60]}
            for e in events if e.get("type") == "coach"
        ][:40],
        "demo": session.demo,
    }

    # Reasons a person should read this one, not batch-sign it.
    exceptions: list[str] = []
    if session.end_reason != "completed":
        exceptions.append(f"結束原因：{data['endReasonText']}")
    if any(e.get("kind") in ("pain", "fallSuspected") for e in data["safetyEvents"]) or session.pain in ("mild", "severe"):
        exceptions.append("有疼痛或安全事件")
    if session.fatigue == "very":
        exceptions.append("訓練後回答很累")
    if session.follow_along:
        exceptions.append("部分動作改為跟做，數據未驗證")
    by_model = sum(1 for c in data["aiCoach"] if c["source"] == "vlm")
    if by_model:
        # Sentences written by a model that has not been validated: someone reads them before signing.
        exceptions.append(f"AI 教練（視覺模型）對長者說了 {by_model} 句姿勢提醒，請閱讀內容")
    for it in items:
        if it["outcome"] in ("skipped:outOfReach", "skipped:persistentIssue"):
            exceptions.append(f"{it['name']}：{it['outcomeText']}")
        elif it["downgraded"]:
            exceptions.append(f"{it['name']}：已降一階")
        elif it["abilityLimited"]:
            exceptions.append(f"{it['name']}：幅度穩定低於目標")
        total = it["repsVerified"] + it["repsUnverified"]
        if total >= 4 and it["repsUnverified"] / total > 0.2:
            exceptions.append(f"{it['name']}：未驗證的次數超過兩成")
    return data, exceptions


def template_narrative(data: dict) -> str:
    """The default wording: plain, neutral, every number straight from the data."""
    lines: list[str] = []
    lines.append(f"本次訓練{data['endReasonText']}，完成 {data['exercisesDone']} 個動作（排定 {data['exercisesPlanned']} 個），"
                 f"活動時間 {data['activeMinutes']:g} 分鐘。")
    for it in data["items"]:
        if it["outcome"] in ("skipped:shortened", "notReached", "skipped:noPermit"):
            lines.append(f"{it['name']}：{it['outcomeText']}。")
            continue
        if it["outcome"] == "followAlong":
            lines.append(f"{it['name']}：改為跟做，帶做 {it['repsLed']} 下，未驗證。")
            continue
        parts = [f"{it['name']}：{it['sets']} 組共 {it['repsVerified']} 下"]
        if it["judged"]:
            parts.append(f"達標 {it['achieved']} 下")
        peak = _fmt(it["peakMedian"], it["unit"])
        if peak and it["unit"] == "度":
            seg = f"峰值中位數 {peak}"
            if it["vsBaseline"] is not None:
                diff = round(it["vsBaseline"])
                seg += f"，較基線{'增加' if diff >= 0 else '減少'} {abs(diff)}°"
            seg += f"（可信度：{it['confidence']}）"
            parts.append(seg)
        comp = [f"{COMP_NAMES.get(k, k)} {v.get('yellow', 0) + v.get('red', 0)} 下" for k, v in it["compensations"].items()]
        if comp:
            parts.append("代償：" + "、".join(comp))
        if it["outcome"] not in ("done",):
            parts.append(it["outcomeText"])
        if it["downgraded"]:
            parts.append("已降一階")
        lines.append("，".join(parts) + "。")
    pain = {"none": "訓練前無疼痛回報", "mild": "訓練前回報有點痛，已做短版", "severe": "訓練前回報很痛", "noAnswer": "訓練前的疼痛提問未回答"}.get(data["pain"])
    if pain:
        lines.append(pain + "。")
    fatigue = {"none": "訓練後表示不累", "some": "訓練後表示有點累", "very": "訓練後表示很累", "noAnswer": "訓練後的疲勞提問未回答"}.get(data["fatigue"])
    if fatigue:
        lines.append(fatigue + "。")
    if data["cuesSpoken"] or data["cuesVisual"]:
        lines.append(f"語音糾正 {data['cuesSpoken']} 句，畫面提示 {data['cuesVisual']} 次。")
    return "\n".join(lines)


def allowed_numbers(data: dict) -> set[str]:
    """Every number the wording may state, as text."""
    out: set[str] = set()

    def add(v: object) -> None:
        if isinstance(v, bool) or v is None:
            return
        if isinstance(v, int):
            out.add(str(abs(v)))
        elif isinstance(v, float):
            out.update({str(abs(round(v))), f"{abs(v):g}", f"{abs(v):.1f}", f"{abs(v):.2f}"})

    for key in ("activeMinutes", "exercisesPlanned", "exercisesDone", "repsVerified", "repsLed", "cuesSpoken", "cuesVisual", "corrected", "clarityEpisodes"):
        add(data.get(key))
    add(round(float(data.get("completionRate", 0)) * 100))
    for it in data.get("items", []):
        for key in ("sets", "repsVerified", "repsUnverified", "repsLed", "achieved", "near", "below", "peakMedian", "peakBest", "peakLeft",
                    "peakRight", "baseline", "prior4w", "vsBaseline", "vsPrior4w", "compensationReps", "meanRepSeconds"):
            add(it.get(key))
        for v in it.get("compensations", {}).values():
            add(v.get("yellow", 0))
            add(v.get("red", 0))
            add(v.get("yellow", 0) + v.get("red", 0))
    return out


def check_narrative(text: str, data: dict) -> list[str]:
    """Returns what is wrong with a draft; empty when it can be signed."""
    issues: list[str] = []
    allowed = allowed_numbers(data)
    for m in re.finditer(r"\d+(?:\.\d+)?", text):
        token = m.group(0)
        normal = f"{float(token):g}"
        if token not in allowed and normal not in allowed:
            around = text[max(0, m.start() - 8): m.end() + 6].replace("\n", " ")
            issues.append(f"數字 {token} 不在這次訓練的數據裡（…{around}…）")
    for word in BANNED:
        if word in text:
            issues.append(f"用語「{word}」不適合出現在訓練紀錄")
    return issues


def ensure_report(db: Session, client: Client, session: TrainingSession) -> Report:
    report = db.scalar(select(Report).where(Report.session_id == session.id))
    if report:
        return report
    data, exceptions = build_data(db, client, session)
    report = Report(session_id=session.id, org_id=session.org_id, client_id=client.id, data=data, exceptions=exceptions,
                    narrative=template_narrative(data), narrative_source="template", narrative_consistent=True, narrative_issues=[])
    db.add(report)
    db.flush()
    return report
