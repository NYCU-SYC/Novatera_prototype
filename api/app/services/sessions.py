"""Turning a station's session record into rows, history and things for a therapist to look at."""
from __future__ import annotations

import statistics
import uuid
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..catalog import exercises
from ..models import Client, SessionExercise, TherapistTodo, TrainingSession

NOT_STARTED = ("notStarted:unwell", "notStarted:pain", "notStarted:noAnswer", "notStarted:notConfirmed")


def _weaker_peak(rep: dict) -> float | None:
    values = [v for v in (rep.get("peak") or {}).values() if isinstance(v, (int, float))]
    return min(values) if values else None


def summarise_exercise(ex: dict) -> dict:
    """Lifts the numbers a therapist asks about out of one exercise's sets."""
    reps = [r for s in ex.get("sets", []) for r in s.get("reps", [])]
    verified = [r for r in reps if r.get("verified")]
    peaks = [p for p in (_weaker_peak(r) for r in verified) if p is not None]
    comps: dict[str, dict[str, int]] = {}
    shadow: dict[str, dict[str, int]] = {}
    for r in verified:
        for c in r.get("compensations", []):
            if c.get("level") == "green":
                continue
            bucket = shadow if c.get("shadow") else comps
            bucket.setdefault(c["id"], {"yellow": 0, "red": 0})[c["level"]] += 1
    if shadow:
        comps["shadow"] = shadow  # type: ignore[assignment]

    def side_median(side: str) -> float | None:
        xs = [r["peak"][side] for r in verified if isinstance((r.get("peak") or {}).get(side), (int, float))]
        return statistics.median(xs) if xs else None

    return {
        "sets": len(ex.get("sets", [])),
        "reps_verified": len(verified),
        "reps_unverified": len(reps) - len(verified),
        "reps_led": sum(s.get("ledReps", 0) for s in ex.get("sets", [])),
        "achieved": sum(1 for r in verified if r.get("grade") == "achieved"),
        "near": sum(1 for r in verified if r.get("grade") == "near"),
        "below": sum(1 for r in verified if r.get("grade") == "below"),
        "peak_median": statistics.median(peaks) if peaks else None,
        "peak_best": max(peaks) if peaks else None,
        "peak_spread": statistics.pstdev(peaks) if len(peaks) > 1 else None,
        "peak_left": side_median("left"),
        "peak_right": side_median("right"),
        "mean_rep_ms": statistics.fmean(r["durationMs"] for r in verified) if verified else None,
        "compensations": comps,
        "ability_limited": any(s.get("abilityLimited") for s in ex.get("sets", [])),
        "tired": any(s.get("tired") for s in ex.get("sets", [])),
    }


def ingest(db: Session, *, org_id: uuid.UUID, station_id: uuid.UUID | None, client: Client, record: dict) -> tuple[TrainingSession, bool]:
    """Stores a session record. Safe to call twice with the same record: the second call changes nothing."""
    sid = uuid.UUID(record["id"])
    existing = db.get(TrainingSession, sid)
    if existing:
        return existing, False

    rows: list[SessionExercise] = []
    for ex in record.get("exercises", []):
        s = summarise_exercise(ex)
        rows.append(
            SessionExercise(
                client_id=client.id,
                exercise_id=ex["exerciseId"],
                definition_version=ex.get("definitionVersion", 1),
                outcome=ex.get("outcome", "done"),
                downgraded=bool(ex.get("downgraded")),
                target=ex.get("target") or {},
                **s,
            )
        )
    plan_id = record.get("planId")
    try:
        plan_uuid = uuid.UUID(plan_id) if plan_id else None
    except ValueError:
        plan_uuid = None

    session = TrainingSession(
        id=sid,
        org_id=org_id,
        client_id=client.id,
        plan_id=plan_uuid,
        plan_version=record.get("planVersion", 0),
        station_id=station_id,
        started_at=datetime.fromisoformat(record["startedAt"].replace("Z", "+00:00")),
        ended_at=datetime.fromisoformat(record["endedAt"].replace("Z", "+00:00")),
        end_reason=record.get("endReason", "completed"),
        wellbeing=(record.get("precheck") or {}).get("wellbeing", "notAsked"),
        pain=(record.get("precheck") or {}).get("pain", "notAsked"),
        fatigue=record.get("fatigue", "notAsked"),
        shortened=bool(record.get("shortened")),
        active_minutes=float(record.get("activeMinutes", 0)),
        reps_verified=sum(r.reps_verified for r in rows),
        reps_led=sum(r.reps_led for r in rows),
        exercises_done=sum(1 for r in rows if r.outcome in ("done", "followAlong")),
        follow_along=any(r.outcome == "followAlong" for r in rows),
        # A record is demonstration data if either side says so. It can never be upgraded to real.
        demo=bool(record.get("demo")) or client.demo,
        record=record,
        exercises=rows,
    )
    db.add(session)
    db.flush()
    _todos(db, org_id, client, session, rows)
    return session, True


def _todos(db: Session, org_id: uuid.UUID, client: Client, session: TrainingSession, rows: list[SessionExercise]) -> None:
    """Things only a therapist can decide, raised from what happened."""
    names = exercises()

    def add(kind: str, text: str) -> None:
        db.add(TherapistTodo(org_id=org_id, client_id=client.id, kind=kind, text=text, session_id=session.id))

    for r in rows:
        name = names.get(r.exercise_id, {}).get("name", r.exercise_id)
        if r.outcome == "skipped:pain":
            add("pain", f"做「{name}」時說會痛，當天已停止這個動作。請評估是否調整。")
        elif r.outcome == "skipped:outOfReach":
            add("target", f"「{name}」降一階後仍做不到，已換下一個動作。請檢視目標範圍。")
        elif r.outcome == "skipped:persistentIssue":
            add("compensation", f"「{name}」的代償經提示、重播示範與降階後仍持續，已換下一個動作。")
        elif r.ability_limited:
            # One session is an observation; two in a row is a suggestion (PRD 10.3).
            prev = db.scalar(
                select(SessionExercise)
                .join(TrainingSession)
                .where(SessionExercise.client_id == client.id, SessionExercise.exercise_id == r.exercise_id,
                       TrainingSession.id != session.id, TrainingSession.demo == session.demo)
                .order_by(TrainingSession.started_at.desc())
                .limit(1)
            )
            if prev and prev.ability_limited:
                add("target", f"「{name}」連續兩次訓練幅度穩定低於目標且沒有代償，建議下修目標。")
    if session.fatigue == "very":
        add("fatigue", "訓練後回答「很累」。")
    if session.pain == "mild":
        add("pain", "訓練前回報有點痛，當天做短版。")
    if session.end_reason == "stopped:fallSuspected":
        add("safety", "訓練中觸發「疑似倒地」的輔助警示，請與現場人員確認實際情況。")


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def week_stamps(db: Session, client: Client, today: date) -> list[bool]:
    """Which days this week (Monday first) have a session that actually started."""
    start = datetime.combine(week_start(today), datetime.min.time(), tzinfo=timezone.utc)
    days = db.scalars(
        select(func.date(TrainingSession.started_at)).where(
            TrainingSession.client_id == client.id,
            TrainingSession.started_at >= start,
            TrainingSession.end_reason.notin_(NOT_STARTED),
            TrainingSession.demo == client.demo,
        )
    ).all()
    seen = {d.weekday() for d in days if isinstance(d, date)}
    return [i in seen for i in range(7)]


def history_for(db: Session, client: Client, now: datetime) -> dict[str, dict]:
    """Per exercise: what earlier sessions say. Feeds the personal-best check and the one progress line at the end."""
    since = now - timedelta(days=28)
    rows = db.execute(
        select(SessionExercise, TrainingSession.started_at)
        .join(TrainingSession)
        .where(SessionExercise.client_id == client.id, TrainingSession.started_at >= since,
               TrainingSession.demo == client.demo, SessionExercise.reps_verified > 0)
        .order_by(TrainingSession.started_at)
    ).all()
    this_week = week_start(now.date())
    last_week = this_week - timedelta(days=7)
    out: dict[str, dict] = {}
    by_ex: dict[str, list[tuple[SessionExercise, datetime]]] = {}
    for se, started in rows:
        by_ex.setdefault(se.exercise_id, []).append((se, started))
    for ex_id, items in by_ex.items():
        prior = [se for se, started in items if last_week <= started.date() < this_week]
        bests = [se.peak_best for se, _ in items if se.peak_best is not None]
        peaks = [se.peak_median for se in prior if se.peak_median is not None]
        spreads = [se.peak_spread for se in prior if se.peak_spread is not None]
        out[ex_id] = {
            "sessions": len(items),
            "best4w": max(bests) if bests else None,
            "lastWeekPeak": statistics.median(peaks) if peaks else None,
            "lastWeekSteadiness": statistics.median(spreads) if spreads else None,
            "lastWeekReps": int(statistics.median(se.reps_verified for se in prior)) if prior else None,
        }
    return out


def sessions_completed(db: Session, client: Client) -> int:
    return db.scalar(
        select(func.count()).select_from(TrainingSession).where(
            TrainingSession.client_id == client.id, TrainingSession.demo == client.demo,
            TrainingSession.end_reason.notin_(NOT_STARTED))
    ) or 0


# ------------------------------------------------------------------ rep progression within the therapist's range
#
# The therapist sets how far the system may move the rep count by itself (0 switches this off).
# Inside that range the rule below is fixed and explainable; at either end it stops and asks.
# The thresholds (three good sessions to add one, two hard sessions to take one away) are a
# product assumption awaiting an occupational therapist's sign-off.

GOOD_STREAK = 3
HARD_STREAK = 2


def _session_kind(se: SessionExercise, ts: TrainingSession) -> str:
    if se.outcome in ("skipped:pain", "skipped:outOfReach", "skipped:persistentIssue") or se.tired or ts.fatigue == "very" or ts.pain in ("mild", "severe"):
        return "hard"
    if se.outcome == "done" and not se.downgraded and se.reps_verified > 0 and se.achieved >= 0.9 * se.reps_verified:
        return "good"
    return "neutral"


def progression(db: Session, client: Client, plan_id: uuid.UUID, exercise_id: str, limit: int) -> dict:
    """How many reps to add or take away for one exercise, from the sessions done on this plan version."""
    if limit <= 0:
        return {"delta": 0, "atUpper": False, "atLower": False, "why": None}
    rows = db.execute(
        select(SessionExercise, TrainingSession)
        .join(TrainingSession)
        .where(SessionExercise.client_id == client.id, SessionExercise.exercise_id == exercise_id,
               TrainingSession.plan_id == plan_id, TrainingSession.demo == client.demo,
               SessionExercise.outcome.notin_(("skipped:shortened", "notReached", "skipped:noPermit")))
        .order_by(TrainingSession.started_at)
    ).all()
    delta = good = hard = 0
    at_upper = at_lower = False
    why = None
    for se, ts in rows:
        kind = _session_kind(se, ts)
        if kind == "good":
            good, hard = good + 1, 0
            if good == GOOD_STREAK:
                good = 0
                at_upper = delta >= limit
                delta = min(limit, delta + 1)
                at_lower = False
                why = f"連續 {GOOD_STREAK} 次達標"
        elif kind == "hard":
            hard, good = hard + 1, 0
            if hard == HARD_STREAK:
                hard = 0
                at_lower = delta <= -limit
                delta = max(-limit, delta - 1)
                at_upper = False
                why = f"連續 {HARD_STREAK} 次吃力或提早停止"
        else:
            good = hard = 0
    return {"delta": delta, "atUpper": at_upper, "atLower": at_lower, "why": why}


def adjusted_items(db: Session, client: Client, plan) -> list[dict]:
    """The plan's items with the rep count moved inside the therapist's range. `baseReps` keeps what was prescribed."""
    out = []
    for item in plan.items:
        prog = progression(db, client, plan.id, item["exerciseId"], plan.auto_adjust_reps)
        reps = max(1, min(30, item["reps"] + prog["delta"]))
        out.append({**item, "reps": reps, "baseReps": item["reps"], "adjustedBy": prog["delta"], "adjustedWhy": prog["why"] if prog["delta"] else None})
    return out


def limit_todos(db: Session, org_id: uuid.UUID, client: Client, session: TrainingSession, plan) -> None:
    """When the rule wants to go past the therapist's range, it does not: it asks."""
    if plan is None or plan.auto_adjust_reps <= 0:
        return
    names = exercises()
    for se in session.exercises:
        prog = progression(db, client, plan.id, se.exercise_id, plan.auto_adjust_reps)
        if not (prog["atUpper"] or prog["atLower"]):
            continue
        name = names.get(se.exercise_id, {}).get("name", se.exercise_id)
        text = (f"「{name}」{prog['why']}，次數已加到您設定的上限（+{plan.auto_adjust_reps}）。請決定是否調整方案。" if prog["atUpper"]
                else f"「{name}」{prog['why']}，次數已減到您設定的下限（−{plan.auto_adjust_reps}）。請決定是否調整方案。")
        open_same = db.scalar(select(TherapistTodo).where(TherapistTodo.client_id == client.id, TherapistTodo.kind == "limit",
                                                          TherapistTodo.done_at.is_(None), TherapistTodo.text.startswith(f"「{name}」")))
        if not open_same:
            db.add(TherapistTodo(org_id=org_id, client_id=client.id, kind="limit", text=text, session_id=session.id))
