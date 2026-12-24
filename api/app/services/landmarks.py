"""Progress shown to elders and families as "where the hand reaches on the body", never as an angle.

The cut-offs that turn a measured value into a body landmark are a product
assumption awaiting an occupational therapist's sign-off. They are coarse on
purpose: a single camera cannot support finer claims.
"""
from __future__ import annotations

import statistics
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..catalog import exercises
from ..models import Client, SessionExercise, TrainingSession

LEVELS = ["腰", "胸口", "肩膀", "下巴", "額頭", "頭頂"]
# metric -> upper bounds for each level except the last
CUTS: dict[str, list[float]] = {
    "armElevation": [50, 78, 105, 118, 135],
    "reachHeight": [0.45, 0.62, 0.75, 0.85, 0.96],
}
MIN_SESSIONS = 4


def level_of(metric: str, value: float) -> int | None:
    cuts = CUTS.get(metric)
    if cuts is None:
        return None
    for i, cut in enumerate(cuts):
        if value < cut:
            return i
    return len(cuts)


def comparable_exercises() -> list[str]:
    return [e["id"] for e in exercises().values() if e["metric"] in CUTS]


def compare(db: Session, client: Client, exercise_id: str, now: datetime | None = None) -> dict:
    """Earlier versus now for one exercise, in body landmarks. Says plainly when there is not enough to compare."""
    d = exercises()[exercise_id]
    now = now or datetime.now(timezone.utc)
    rows = db.execute(
        select(SessionExercise.peak_median, TrainingSession.started_at)
        .join(TrainingSession)
        .where(SessionExercise.client_id == client.id, SessionExercise.exercise_id == exercise_id, TrainingSession.demo == client.demo,
               SessionExercise.peak_median.is_not(None), SessionExercise.reps_verified >= 4,
               TrainingSession.started_at >= now - timedelta(days=84))
        .order_by(TrainingSession.started_at)
    ).all()
    base = {"exerciseId": exercise_id, "name": d["spokenName"], "levels": LEVELS}
    if len(rows) < MIN_SESSIONS:
        return {**base, "enough": False, "needMore": MIN_SESSIONS - len(rows), "sentence": "再過幾次就能比較了。"}
    month_ago = [v for v, at in rows if now - timedelta(days=56) <= at < now - timedelta(days=21)]
    recent = [v for v, at in rows if at >= now - timedelta(days=14)] or [v for v, _ in rows[-3:]]
    if len(month_ago) >= 2:
        then_values, then_label = month_ago, "上個月"
    else:
        then_values, then_label = [v for v, _ in rows[:3]], "剛開始"
    then_level = level_of(d["metric"], statistics.median(then_values))
    now_level = level_of(d["metric"], statistics.median(recent))
    assert then_level is not None and now_level is not None
    if now_level > then_level:
        sentence = f"{then_label}舉到{LEVELS[then_level]}，現在舉到{LEVELS[now_level]}。"
    elif now_level == then_level:
        sentence = f"和{then_label}一樣，都舉到{LEVELS[now_level]}。"
    else:
        sentence = f"這陣子舉到{LEVELS[now_level]}。身體狀況每天不同，請看整體的方向。"
    return {**base, "enough": True, "thenLabel": then_label, "then": then_level, "now": now_level, "sentence": sentence,
            "note": "身體狀況每天不同，請看整體的方向。" if now_level < then_level else None}
