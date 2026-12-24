"""DEMONSTRATION DATA ONLY.

Builds made-up session records for the demonstration organisation and for the
automated tests. Every record produced here is flagged `demo: True`, belongs
to a made-up person, and is stored through the same ingest path as a real
session, so it can never be mistaken for or mixed with real records.
Nothing in the product's real-time path imports this module.
"""
from __future__ import annotations

import random
import uuid
from datetime import datetime, timedelta

from .catalog import exercises


def make_record(*, client_id: uuid.UUID, plan_id: uuid.UUID | None, plan_version: int, items: list[dict], started_at: datetime,
                rng: random.Random, level: float = 1.0, comp_rate: float = 0.15, end_reason: str = "completed", fatigue: str = "some",
                pain: str = "none", outcomes: dict[str, str] | None = None, unverified_rate: float = 0.05) -> dict:
    """One made-up session. `level` scales how close the reps come to the target (1.0 = at target)."""
    lib = exercises()
    outcomes = outcomes or {}
    t = 60_000
    out_ex = []
    events: list[dict] = [{"type": "answer", "t": 20_000, "question": "wellbeing", "answer": "yes", "by": "elder"}]
    for item in items:
        d = lib[item["exerciseId"]]
        target = item.get("target", {}).get("left") or d["defaultTarget"]
        outcome = outcomes.get(item["exerciseId"], "done")
        sets = []
        n_sets = item["sets"] if outcome == "done" else (1 if outcome.startswith("skipped:") and outcome != "skipped:shortened" else 0)
        if outcome in ("notReached", "skipped:shortened", "skipped:noPermit"):
            n_sets = 0
        for _ in range(n_sets):
            reps = []
            n = item["reps"] if outcome == "done" else max(2, item["reps"] // 3)
            for _ in range(n):
                peak = target * level * rng.uniform(0.9, 1.08)
                ratio = peak / target
                grade = "achieved" if ratio >= 0.9 else "near" if ratio >= 0.7 else "below"
                comps = []
                for c in d["compensations"]:
                    if rng.random() < comp_rate and not c["shadow"]:
                        comps.append({"id": c["id"], "value": 0.0, "level": "yellow" if rng.random() < 0.75 else "red", "shadow": False})
                duration = rng.randint(5200, 7600)
                t += duration + 600
                side_peaks = {"left": round(peak, 3), "right": round(peak * rng.uniform(0.94, 1.04), 3)}
                reps.append({"t": t, "side": "both", "peak": side_peaks, "progress": round(min(1.2, ratio), 2), "grade": grade,
                             "durationMs": duration, "tooFast": False, "overSafeMax": False, "verified": rng.random() >= unverified_rate,
                             "compensations": comps})
            sets.append({"reps": reps, "ledReps": 0, "tired": False, "abilityLimited": level < 0.8})
            t += 30_000
        out_ex.append({"exerciseId": item["exerciseId"], "definitionVersion": d["version"], "outcome": outcome, "sets": sets, "downgraded": False,
                       "target": {"left": target, "right": target}})
        if outcome == "skipped:pain":
            events.append({"type": "exit", "t": t, "kind": "pain", "via": "button"})
    ended = started_at + timedelta(milliseconds=t + 90_000)
    return {
        "id": str(uuid.UUID(int=rng.getrandbits(128), version=4)),
        "clientId": str(client_id), "planId": str(plan_id) if plan_id else "", "planVersion": plan_version,
        "startedAt": started_at.isoformat(), "endedAt": ended.isoformat(), "endReason": end_reason,
        "precheck": {"wellbeing": "ok", "pain": pain}, "fatigue": fatigue, "shortened": pain == "mild",
        "exercises": out_ex, "events": events, "activeMinutes": round(t / 60_000, 1), "demo": True,
    }
