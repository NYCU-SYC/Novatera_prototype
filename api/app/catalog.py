"""The exercise library and the parameter table.

Both are defined once, in the web app's TypeScript, and exported to
catalog.json. The API reads that file so the two sides cannot disagree about
what an exercise is or which numbers may be tuned.
"""
import json
from functools import lru_cache
from pathlib import Path


@lru_cache
def catalog() -> dict:
    return json.loads((Path(__file__).parent / "catalog.json").read_text(encoding="utf-8"))


@lru_cache
def exercises() -> dict[str, dict]:
    return {e["id"]: e for e in catalog()["exercises"]}


@lru_cache
def param_defs() -> dict[str, dict]:
    return {p["key"]: p for p in catalog()["params"]}


def default_params() -> dict[str, float]:
    return {k: p["value"] for k, p in param_defs().items()}


def clinical_keys() -> set[str]:
    return {k for k, p in param_defs().items() if p["status"] == "clinician"}


# Features that are built but not yet validated with real users. Each has its own switch,
# shows "not yet validated" wherever it appears, and is listed on the therapist's sign-off.
FEATURES: dict[str, dict] = {
    "multiStation": {"label": "多站即時監看", "phase": 3, "default": True, "elderFacing": False},
    "trends": {"label": "趨勢分析與成效頁", "phase": 2, "default": True, "elderFacing": False},
    "llmNarrative": {"label": "報告敘述草稿（LLM）", "phase": 2, "default": True, "elderFacing": False},
    "llmSummary": {"label": "訓練後個人化摘要（LLM）", "phase": 2, "default": True, "elderFacing": True},
    "aiCoach": {"label": "AI 教練問答", "phase": 4, "default": True, "elderFacing": True},
    # Not built yet: the switch is shown, greyed out, so nobody assumes it works.
    "handTracking": {"label": "手部追蹤（握拳張開）", "phase": 2, "default": False, "elderFacing": True, "built": False},
    "vlmSceneCheck": {"label": "本機 VLM 場景檢查", "phase": 2, "default": True, "elderFacing": False},
    # A vision model on the local network looks at a still during an exercise and says, in one sentence,
    # how to put the posture right. It only works where a local model is configured (scripts/setup-vlm.sh).
    "vlmPostureCoach": {"label": "VLM 即時姿勢提醒（本機視覺模型）", "phase": 2, "default": True, "elderFacing": True},
    "familyView": {"label": "家屬檢視", "phase": 4, "default": True, "elderFacing": False},
    "elderTrends": {"label": "長者端進步趨勢頁", "phase": 2, "default": True, "elderFacing": True},
    "gestureStop": {"label": "專用停止手勢（雙手胸前交叉）", "phase": 2, "default": True, "elderFacing": True},
    "voiceKeyword": {"label": "本機語音關鍵詞（會痛、休息）", "phase": 2, "default": False, "elderFacing": True},
}

PLAN_TEMPLATES: dict[str, dict] = {
    "upper-basic": {
        "label": "上肢基礎（坐姿）",
        "description": "肩與手臂的基本活動，全部正面鏡位。",
        "items": [
            {"exerciseId": "arm-abduction", "reps": 10, "sets": 2, "side": "both"},
            {"exerciseId": "hand-to-head", "reps": 8, "sets": 2, "side": "both"},
            {"exerciseId": "hand-to-opposite-shoulder", "reps": 8, "sets": 1, "side": "both"},
            {"exerciseId": "seated-marching", "reps": 10, "sets": 1, "side": "both"},
        ],
    },
    "trunk-and-legs": {
        "label": "軀幹與下肢（坐姿）",
        "description": "坐姿平衡與下肢活動，全部正面鏡位。",
        "items": [
            {"exerciseId": "trunk-side-bend", "reps": 6, "sets": 2, "side": "both"},
            {"exerciseId": "trunk-rotation", "reps": 6, "sets": 1, "side": "both"},
            {"exerciseId": "seated-marching", "reps": 10, "sets": 2, "side": "both"},
            {"exerciseId": "arm-abduction", "reps": 8, "sets": 1, "side": "both"},
        ],
    },
    "reach-and-lift": {
        "label": "伸手與舉高（含側面鏡位）",
        "description": "先做正面動作，再由人員協助轉椅子做側面動作。",
        "items": [
            {"exerciseId": "arm-abduction", "reps": 8, "sets": 2, "side": "both"},
            {"exerciseId": "hand-to-head", "reps": 8, "sets": 1, "side": "both"},
            {"exerciseId": "arm-flexion", "reps": 8, "sets": 2, "side": "both"},
            {"exerciseId": "knee-extension", "reps": 8, "sets": 1, "side": "both"},
        ],
    },
}
