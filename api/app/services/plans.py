"""Plan rules: the order exercises run in, how long a plan takes, and what must be true before it is published.

The suggested ranges here are product assumptions until an occupational
therapist signs them off; they produce a "please confirm" step, never a silent
change. The hard limits protect against typing mistakes and against anything
the station cannot run safely (a standing exercise without a standing permit).
"""
from __future__ import annotations

from ..catalog import default_params, exercises
from ..models import Client

VIEW_ORDER = {"front": 0, "frontNear": 1, "side": 2}
HARD = {"reps": (1, 30), "sets": (1, 4), "rest": (10, 180), "minutes": (5, 30), "items": 8, "autoAdjust": (0, 4)}
SUGGESTED = {"reps": 12, "sets": 3, "items": 6, "minutes": 15}


def _side_values(raw: object) -> dict[str, float]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, float] = {}
    for side in ("left", "right"):
        v = raw.get(side)
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            out[side] = float(v)
    return out


def order_items(items: list[dict]) -> list[dict]:
    """Normalises items and groups them by camera position: front, then close-up, then side.

    The chair is turned at most once per session, so every side-view exercise runs together at
    the end. Within a group the therapist's own order is kept.
    """
    lib = exercises()
    clean: list[dict] = []
    for raw in items:
        if not isinstance(raw, dict):
            continue
        ex_id = str(raw.get("exerciseId", ""))
        item: dict = {
            "exerciseId": ex_id,
            "reps": int(raw.get("reps", 8) or 0),
            "sets": int(raw.get("sets", 1) or 0),
            "side": raw.get("side") if raw.get("side") in ("left", "right", "both") else "both",
            "target": _side_values(raw.get("target")),
        }
        safe = _side_values(raw.get("safeMax"))
        if safe:
            item["safeMax"] = safe
        if isinstance(raw.get("restSeconds"), (int, float)) and not isinstance(raw.get("restSeconds"), bool):
            item["restSeconds"] = int(raw["restSeconds"])
        clean.append(item)
    return sorted(clean, key=lambda i: VIEW_ORDER.get(lib.get(i["exerciseId"], {}).get("view", "front"), 0))


def estimate_minutes(items: list[dict]) -> int:
    """A planning estimate: warm-up and cool-down, a demonstration per exercise, each rep at the coached tempo, rests between sets."""
    p = default_params()
    rep_s = (p["tempo.upMs"] + p["tempo.holdMs"] + p["tempo.downMs"]) / 1000
    rest_default = p.get("rest.betweenSetsMs", 30000) / 1000
    lib = exercises()
    total = 120.0  # warm-up and cool-down
    turned = False
    for it in items:
        d = lib.get(it["exerciseId"], {})
        if d.get("view") == "side" and not turned:
            total += 40  # turning the chair, with staff
            turned = True
        # Alternating exercises (marching) count each step, and a step is quicker than a full raise-and-lower.
        per_rep = rep_s * 0.6 if d.get("laterality") == "alternating" else rep_s
        total += 30  # naming the exercise, the demonstration, getting ready
        total += it["reps"] * it["sets"] * per_rep
        total += max(0, it["sets"] - 1) * it.get("restSeconds", rest_default)
        total += 12  # moving on
    return max(1, round(total / 60))


def check_plan(items: list[dict], max_minutes: int, auto_adjust_reps: int, client: Client, disabled: set[str]) -> dict:
    """The pre-publish check. `blockers` stop publishing; `warnings` need one explicit confirmation."""
    lib = exercises()
    blockers: list[str] = []
    warnings: list[str] = []
    passed: list[str] = []

    if not items:
        blockers.append("方案裡還沒有任何動作")
    if len(items) > HARD["items"]:
        blockers.append(f"一次訓練最多 {HARD['items']} 個動作")
    elif len(items) > SUGGESTED["items"]:
        warnings.append(f"動作數 {len(items)} 個，高於建議的 {SUGGESTED['items']} 個")

    standing_ok = True
    range_ok = True
    target_ok = True
    for it in items:
        d = lib.get(it["exerciseId"])
        if not d:
            blockers.append(f"動作庫裡沒有「{it['exerciseId']}」")
            continue
        name = d["name"]
        if it["exerciseId"] in disabled:
            blockers.append(f"「{name}」已在本機構的動作庫停用")
        if d.get("input") == "hand":
            blockers.append(f"「{name}」需要手部追蹤，這個版本還沒有完成，暫時不能排入方案")
        if d.get("standingPermit") and not client.standing_permit:
            standing_ok = False
            blockers.append(f"「{name}」需要站立許可，這位個案目前僅限坐姿")
        lo, hi = HARD["reps"]
        if not lo <= it["reps"] <= hi:
            range_ok = False
            blockers.append(f"「{name}」的次數要在 {lo} 到 {hi} 下之間")
        elif it["reps"] > SUGGESTED["reps"]:
            warnings.append(f"「{name}」每組 {it['reps']} 下，高於建議的 {SUGGESTED['reps']} 下")
        lo, hi = HARD["sets"]
        if not lo <= it["sets"] <= hi:
            range_ok = False
            blockers.append(f"「{name}」的組數要在 {lo} 到 {hi} 組之間")
        elif it["sets"] > SUGGESTED["sets"]:
            warnings.append(f"「{name}」{it['sets']} 組，高於建議的 {SUGGESTED['sets']} 組")
        if "restSeconds" in it:
            lo, hi = HARD["rest"]
            if not lo <= it["restSeconds"] <= hi:
                range_ok = False
                blockers.append(f"「{name}」的組間休息要在 {lo} 到 {hi} 秒之間")
        ceiling = d.get("maxTarget")
        for side, value in it.get("target", {}).items():
            if value <= 0:
                target_ok = False
                blockers.append(f"「{name}」的目標必須大於 0")
            elif ceiling is not None and value > ceiling:
                target_ok = False
                blockers.append(f"「{name}」的目標 {value:g} 超過這個動作的上限 {ceiling:g}")
            safe = it.get("safeMax", {}).get(side)
            if safe is not None and value > safe:
                target_ok = False
                blockers.append(f"「{name}」的目標 {value:g} 高於您設定的安全上限 {safe:g}")
        for side, safe in it.get("safeMax", {}).items():
            if ceiling is not None and safe > ceiling:
                target_ok = False
                blockers.append(f"「{name}」的安全上限 {safe:g} 超過這個動作的上限 {ceiling:g}")
        if not d.get("judged", True):
            warnings.append(f"「{name}」只帶節奏與計次，系統不判斷動作品質")
        if client.affected_side in ("left", "right") and it["side"] == "both" and d.get("laterality") == "single":
            warnings.append(f"「{name}」一次只量靠近鏡頭的一側。個案的患側是{'左' if client.affected_side == 'left' else '右'}側，請選擇要做哪一側")

    lo, hi = HARD["minutes"]
    minutes = estimate_minutes(items) if items else 0
    if not lo <= max_minutes <= hi:
        blockers.append(f"單次時間上限要在 {lo} 到 {hi} 分鐘之間")
    else:
        if max_minutes > SUGGESTED["minutes"]:
            warnings.append(f"單次時間上限 {max_minutes} 分鐘，高於建議的 {SUGGESTED['minutes']} 分鐘")
        if minutes > max_minutes:
            blockers.append(f"預估 {minutes} 分鐘，超過您設定的單次上限 {max_minutes} 分鐘")
        elif items:
            passed.append(f"預估 {minutes} 分鐘，在單次上限 {max_minutes} 分鐘以內")
    lo, hi = HARD["autoAdjust"]
    if not lo <= auto_adjust_reps <= hi:
        blockers.append(f"自動調整的次數範圍要在 {lo} 到 {hi} 下之間")

    views = [lib[i["exerciseId"]]["view"] for i in items if i["exerciseId"] in lib]
    needs_turn = "side" in views and any(v != "side" for v in views)
    if items and standing_ok:
        passed.append("沒有需要站立許可卻未許可的動作" if not client.standing_permit else "站立動作已有站立許可")
    if items and range_ok:
        passed.append("次數、組數與休息時間都在可執行的範圍內")
    if items and target_ok:
        passed.append("目標都在動作上限與安全上限以內")
    if items:
        passed.append("側面鏡位的動作已排在一起，整次訓練最多轉一次椅子" if needs_turn else "全程同一個鏡位，不需要轉椅子")
    if not client.consent_at:
        warnings.append("這位個案的同意書還沒有完成：方案可以發佈，但訓練無法啟動")

    return {
        "blockers": blockers,
        "warnings": warnings,
        "passed": passed,
        "minutes": minutes,
        "needsChairTurn": needs_turn,
        "exerciseCount": len(items),
        "suggested": SUGGESTED,
    }
