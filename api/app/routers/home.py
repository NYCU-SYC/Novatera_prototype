"""The home version's AI coach: a vision model on the same machine or the same private network.

The home version has no accounts and keeps the person's records on their own device, so nothing here
reads or writes the database. These endpoints exist for one purpose: to put a still from the person's
camera, together with what the skeleton rules measured, in front of a local vision model, and to hand
back at most one checked sentence.

Three rules hold for every call:
  * the model's address must be on this machine or the private network (the still never goes further);
  * the request itself must come from this machine or the private network;
  * what the model writes is never passed on as it is. It is checked by services/posture.py, the same
    check the institution's stations use, or it only chooses among fixed, approved sentences.

When there is no model, the model is slow, or its answer fails the check, the answer is "nothing to
say", and the skeleton rules carry on by themselves.
"""
from __future__ import annotations

import base64
import json
import re
import time

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request

from ..catalog import exercises
from ..config import get_settings
from ..net import is_local_peer
from ..schemas import Camel
from ..services import posture
from ..services import vlm
from ..services.llm import ELDER_BANNED, ELDER_PATTERNS, grounded, numbers_in

router = APIRouter(prefix="/home", tags=["home"])

LOOK_MIN_GAP_S = 2.0
_last_look: dict[str, float] = {}
_JSON = re.compile(r"\{.*\}", re.S)


def local_peer(request: Request) -> str:
    """A dependency, so that a caller from outside is turned away before anything it sent is even read."""
    host = request.client.host if request.client else None
    s = get_settings()
    if s.is_production and not s.home_coach_in_production:
        raise HTTPException(403, "這個環境沒有開放居家版的 AI 教練")
    if not is_local_peer(host):
        raise HTTPException(403, "AI 教練只在同一台電腦或同一個區域網路內使用，影像不會傳到外面")
    return host or "local"


def _model() -> tuple[str, str] | None:
    """The local server and the model that has been checked to answer in time (see services/vlm.py)."""
    choice = vlm.resolve().choice
    return (choice.base, choice.model) if choice else None


def _unavailable() -> str | None:
    return vlm.unavailable_reason() or vlm.resolve().reason


def _image(data: str) -> str:
    try:
        raw = base64.b64decode(data.split(",")[-1], validate=True)
    except Exception:
        raise HTTPException(422, "影像格式不正確") from None
    if len(raw) > 300_000:
        raise HTTPException(413, "影像太大")
    return "data:image/jpeg;base64," + base64.b64encode(raw).decode()


def _ask(base: str, model: str, messages: list[dict], max_tokens: int, timeout: float) -> tuple[str | None, int]:
    started = time.monotonic()
    try:
        with httpx.Client(timeout=timeout) as http:
            r = http.post(base + "/chat/completions", json={"model": model, "max_tokens": max_tokens, "temperature": 0, "stream": False,
                                                            "response_format": {"type": "json_object"}, "messages": messages})
            r.raise_for_status()
            text = r.json()["choices"][0]["message"]["content"] or ""
    except httpx.TimeoutException:
        # Slow on this one picture. The model is still the right one; nothing is said this time.
        return None, round((time.monotonic() - started) * 1000)
    except Exception:
        # The server or the model has gone: check again before the next question.
        vlm.forget()
        return None, round((time.monotonic() - started) * 1000)
    return text, round((time.monotonic() - started) * 1000)


@router.get("/coach")
def coach_status(peer: str = Depends(local_peer)) -> dict:
    """Whether the AI coach can be used from here, and why not when it cannot.

    Cheap: it reads the settings and whatever the last check found. ``checked`` is false until
    ``/coach/warmup`` has actually asked the model a question.
    """
    reason = vlm.unavailable_reason()
    if reason:
        return {"available": False, "checked": True, "model": None, "configured": None, "note": None, "reason": reason, "fix": None}
    last = vlm.known()
    configured = vlm.configured()
    if last is None:
        return {"available": True, "checked": False, "model": configured[1] if configured else None, "configured": configured[1] if configured else None, "note": None, "reason": None, "fix": None}
    c = last.choice
    return {"available": c is not None, "checked": True, "model": c.model if c else None, "configured": configured[1] if configured else None,
            "note": c.note if c else None, "reason": last.reason, "fix": last.fix}


@router.post("/coach/warmup")
def coach_warmup(peer: str = Depends(local_peer)) -> dict:
    """Finds the model that can answer in time and leaves it in memory, before the first movement. No picture is sent."""
    if vlm.unavailable_reason():
        return {"ok": False, "ms": 0, "model": None, "configured": None, "note": None, "reason": vlm.unavailable_reason(), "fix": None}
    started = time.monotonic()
    verdict = vlm.resolve()
    ms = round((time.monotonic() - started) * 1000)
    configured = vlm.configured()
    c = verdict.choice
    return {"ok": c is not None, "ms": ms, "model": c.model if c else None, "configured": configured[1] if configured else None,
            "note": c.note if c else None, "reason": verdict.reason, "fix": verdict.fix}


class LookFacts(Camel):
    # During a movement.
    step: str | None = None
    sides: dict[str, float] = {}
    lagging: str | None = None
    rule_cue: str | None = None
    # After a set.
    issues: list[str] = []
    reps: int = 0
    reached: int = 0
    too_fast: int = 0


class LookIn(Camel):
    mode: str  # "rep" | "review" | "setup"
    exercise_id: str
    image: str
    facts: LookFacts = LookFacts()


def _nothing(ms: int, model: str, rejected: str | None, view: str | None = None) -> dict:
    return {"source": "none", "issue": None, "advice": None, "ms": ms, "model": model, "rejected": rejected, "modelView": view}


# What the model may notice about the room and the way the person is sitting, and the one fixed sentence
# for each. The model only answers true or false; the wording is ours. First match wins.
SETUP_PROMPT = (
    "這是一張使用者在家裡準備坐著做運動的鏡頭畫面。只回答一個 JSON 物件，不要其他文字，四個鍵都用 true、false 或 null（看不出來）："
    '{"seated": 畫面中的人坐在椅子上, "backlit": 人背對窗戶或強光、臉和身體偏暗, "clutter": 人的兩側手臂伸展的範圍內有東西擋住, "others": 畫面中還有其他人}'
)
SETUP_LINES: list[tuple[str, bool, str]] = [
    ("seated", False, "請先坐在椅子上，坐穩再開始。"),
    ("others", True, "旁邊有人，請他先離開鏡頭。"),
    ("backlit", True, "背後有點亮，換個方向坐會看得更清楚。"),
    ("clutter", True, "手邊的東西先移開，比較好伸展。"),
]
SETUP_FINE = "坐得很好，位置也剛好。"

REVIEW_SYSTEM = (
    "你是陪長者在家做運動的教練助手。長者剛做完一組動作，現在在休息。你會看到這一組最後一下的畫面，以及系統在這一組記錄到的事。"
    "請從「這一組記錄到的重點」裡選一個最值得提醒的，用一句話告訴他下一組可以怎麼做。\n"
    "規則：\n"
    "1. issue 只能填「這一組記錄到的重點」裡的代號。清單是空的，或你沒有把握時，issue 填 \"none\"，advice 填空字串。\n"
    "2. 不可以提到疼痛、受傷、疾病、藥物、治療、次數、角度、秒數、強度，也不可以要求用力、加快、多做或站起來。\n"
    "3. advice 用臺灣的繁體中文，口語、溫和，只有一句，最多 20 個字，不要用數字。\n"
    "只輸出一個 JSON 物件，不要其他文字：{\"issue\": \"代號\", \"advice\": \"一句話\"}"
)


@router.post("/coach/look")
def coach_look(body: LookIn, peer: str = Depends(local_peer)) -> dict:
    """One still and the rules' own measurements go to the local vision model; one checked sentence, or nothing, comes back.

    The still is held in memory for the call and is never written anywhere.
    """
    found = _model()
    if not found:
        raise HTTPException(409, _unavailable() or "AI 教練目前不能使用")
    base, model = found
    ex = exercises().get(body.exercise_id)
    if not ex or ex.get("input") != "pose":
        raise HTTPException(422, "這個動作不能用姿勢提醒")
    if body.mode not in ("rep", "review", "setup"):
        raise HTTPException(422, "不認得的用途")
    image = _image(body.image)
    now = time.monotonic()
    if now - _last_look.get(peer, -1e9) < LOOK_MIN_GAP_S:
        raise HTTPException(429, "上一張還在判讀")
    if len(_last_look) > 2000:
        _last_look.clear()
    _last_look[peer] = now
    timeout = get_settings().vlm_timeout_s
    picture = {"type": "image_url", "image_url": {"url": image}}

    if body.mode == "setup":
        text, ms = _ask(base, model, [{"role": "user", "content": [{"type": "text", "text": SETUP_PROMPT}, picture]}], 60, timeout)
        if text is None:
            return _nothing(ms, model, "noReply")
        m = _JSON.search(text)
        try:
            reading = json.loads(m.group(0)) if m else None
        except ValueError:
            reading = None
        if not isinstance(reading, dict):
            return _nothing(ms, model, "notJson")
        for key, bad, line in SETUP_LINES:
            if reading.get(key) is bad:
                return {"source": "vlm", "issue": f"setup:{key}", "advice": line, "ms": ms, "model": model, "rejected": None, "modelView": None}
        if reading.get("seated") is True:
            return {"source": "vlm", "issue": "setup:fine", "advice": SETUP_FINE, "ms": ms, "model": model, "rejected": None, "modelView": "none"}
        return _nothing(ms, model, None, "unsure")

    allowed = set(posture.correction_ids(body.exercise_id))
    if body.mode == "review":
        issues = [i for i in body.facts.issues if i in allowed]
        if not issues:
            # The rules recorded nothing in this set, so there is nothing a review may be about.
            return _nothing(0, model, None, "none")
        by_id = {c["id"]: c["text"] for c in posture.coaching(body.exercise_id)}
        user = "\n".join([
            f"動作：{ex['spokenName']}",
            "這一組記錄到的重點（issue 只能填這些代號，或 none）：",
            *[f"- {i}：{by_id[i]}" for i in issues],
            f"系統數據：這一組{'大多有做到位' if body.facts.reached * 2 >= max(1, body.facts.reps) else '多數沒有到位'}"
            + ("；有幾下做得比較快" if body.facts.too_fast > 0 else "") + "。",
        ])
        text, ms = _ask(base, model, [{"role": "system", "content": REVIEW_SYSTEM}, {"role": "user", "content": [{"type": "text", "text": user}, picture]}], 64, timeout)
        if text is None:
            return _nothing(ms, model, "noReply")
        # The same check as during a movement. A review is about a finished set, so "a little higher" is allowed
        # exactly when the rules recorded repetitions short of the target, which is what `issues` already says.
        verdict = posture.check(body.exercise_id, text, {"ruleCue": issues[0], "sides": {"left": 0.0, "right": 0.0}})
        advice = verdict.advice
        if advice and advice.issue not in issues:
            advice = posture.Advice("rule", issues[0], by_id[issues[0]])
        return {"source": advice.source if advice else "none", "issue": advice.issue if advice else None, "advice": advice.text if advice else None,
                "ms": ms, "model": model, "rejected": verdict.rejected, "modelView": verdict.model_view}

    facts = {
        "step": body.facts.step if body.facts.step in ("start", "more", "hold", "back") else None,
        "sides": {k: max(0.0, min(1.5, float(v))) for k, v in body.facts.sides.items() if k in ("left", "right")},
        "lagging": body.facts.lagging if body.facts.lagging in ("left", "right") else None,
        "ruleCue": body.facts.rule_cue if body.facts.rule_cue in allowed else None,
    }
    text, ms = _ask(base, model, [{"role": "system", "content": posture.SYSTEM},
                                  {"role": "user", "content": [{"type": "text", "text": posture.build_user_text(body.exercise_id, facts)}, picture]}], 64, timeout)
    if text is None:
        return _nothing(ms, model, "noReply")
    verdict = posture.check(body.exercise_id, text, facts)
    advice = verdict.advice
    return {"source": advice.source if advice else "none", "issue": advice.issue if advice else None, "advice": advice.text if advice else None,
            "ms": ms, "model": model, "rejected": verdict.rejected, "modelView": verdict.model_view}


class SummaryFacts(Camel):
    # Counts only: how many repetitions, how many on target, how many steady. No names of people, no pictures.
    reps: int = 0
    on_target: int = 0
    steady: int = 0
    minutes: int = 0
    exercises: list[dict] = []


class SummaryIn(Camel):
    facts: SummaryFacts


SUMMARY_SYSTEM = (
    "你是陪長者在家做運動的教練小葉。長者剛做完今天的運動。請依照「今天的紀錄」，用臺灣的繁體中文寫一句溫和、具體的鼓勵，給長者看。\n"
    "規則：\n"
    "1. 只寫一句，最多 28 個字。\n"
    "2. 不要出現任何數字（阿拉伯數字或國字數字都不要），不要提次數、角度、分數、百分比或時間。\n"
    "3. 只能提到「今天的紀錄」裡出現的動作名稱。\n"
    "4. 不比較別人，不批評，不說退步；不提疾病、疼痛、治療；不要求下次多做、加快或用力。\n"
    "5. 不要稱呼名字，不要用驚嘆號。\n"
    "6. 紀錄裡做得好的地方可以稱讚；還不夠好的地方不要稱讚、也不要批評，可以說慢慢來、不用急。\n"
    "只輸出一個 JSON 物件，不要其他文字：{\"text\": \"一句話\"}"
)
# A closing line must not turn into a prescription for next time.
# Nor mention pain, illness or treatment, or praise pushing through.
SUMMARY_BANNED = [*ELDER_BANNED, "下次要", "明天要", "每天要", "應該", "建議你", "建議您", "增加", "加到", "挑戰",
                  "痛", "疼", "酸", "麻", "暈", "喘", "傷", "病", "藥", "診", "醫", "治療", "忍", "撐", "堅持", "用力", "努力一點", "不要停",
                  # Leaning or shrugging to get there is what the exercise is trying to avoid. A real model, told that a few
                  # repetitions "borrowed strength", wrote "身體借力也很好": it must never be praised, so it is never mentioned.
                  "借力", "代償", "聳肩", "歪"]
# The numbers are the device's own, shown above the sentence. The model's sentence carries none, so it cannot
# attach the right number to the wrong thing ("5 下到位" when 5 were done and 3 were on target).
_ANY_COUNT = re.compile(r"\d|[二兩三四五六七八九十百千]+\s*(?:下|次|組|分鐘|個動作|度|天|週|秒)|一(?:組|分鐘|個動作|度|秒)")
_ALL_ON_TARGET = re.compile(r"(?:每一?下|每一?次|全部|通通|都).{0,4}(?:到位|做到)")
_ALL_STEADY = re.compile(r"(?:每一?下|每一?次|全部|通通|都).{0,4}穩")


def _picture_in_words(f: SummaryFacts) -> str:
    """The session as the model is told it: which movements, and how they went, in words. No numbers."""
    reps = max(1, f.reps)
    on, steady = f.on_target / reps, f.steady / reps
    names = [str(e.get("name")) for e in f.exercises if e.get("name")]
    reach = "每一下都到位" if f.on_target >= f.reps else "大多有到位" if on >= 0.75 else "大約一半到位" if on >= 0.4 else "多數還差一點，沒有關係"
    hold = "姿勢都很穩" if f.steady >= f.reps else "姿勢大多很穩" if steady >= 0.75 else "有幾下還不太穩，沒有關係"
    return "今天的紀錄：\n" + (f"做的動作：{'、'.join(names)}\n" if names else "") + f"動作幅度：{reach}\n姿勢：{hold}"


def _closing_line(text: str) -> str | None:
    """The sentence out of the model's JSON answer, tidied. None when the answer is not what was asked for."""
    m = _JSON.search(text)
    try:
        parsed = json.loads(m.group(0)) if m else None
    except ValueError:
        parsed = None
    line = parsed.get("text") if isinstance(parsed, dict) else None
    if not isinstance(line, str):
        return None
    line = re.sub(r"\s+", "", line.strip().strip("「」\"'"))
    line = line.replace("你", "您")
    if line and line[-1] not in "。！？":
        line += "。"
    return line


def _closing_problems(line: str, f: SummaryFacts) -> list[str]:
    """What is wrong with a closing sentence, given the record it is about. Empty means it may be shown."""
    problems = grounded(line, set(), banned=SUMMARY_BANNED, patterns=ELDER_PATTERNS, max_sentences=1, max_sentence_chars=30)
    # `grounded` refuses "一下" as a count; here it is everyday speech ("慢慢來一下"). What must not appear is a real count.
    problems = [p for p in problems if not p.startswith("數量請用阿拉伯數字")]
    if _ANY_COUNT.search(line):
        problems.append("這一句不能有數字，數字由紀錄顯示")
    if re.search(r"[A-Za-z]", line) or any(ch in posture.SIMPLIFIED_ONLY for ch in line):
        problems.append("不是臺灣的繁體中文")
    today = {str(e.get("name")) for e in f.exercises if e.get("name")}
    known = {str(e.get("spokenName")) for e in exercises().values()} | {str(e.get("name")) for e in exercises().values()}
    if any(name and name in line and name not in today for name in known):
        problems.append("提到今天沒有做的動作")
    if f.on_target < f.reps and _ALL_ON_TARGET.search(line):
        problems.append("說每一下都到位，和紀錄不符")
    if f.steady < f.reps and _ALL_STEADY.search(line):
        problems.append("說每一下都很穩，和紀錄不符")
    # Praise has to be for something the record shows. "Steady" when a quarter or more were not, or "on target"
    # when most were not, is praise for what did not happen.
    if f.steady / max(1, f.reps) < 0.75 and "穩" in line:
        problems.append("說姿勢很穩，和紀錄不符")
    if f.on_target / max(1, f.reps) < 0.4 and re.search(r"到位|標準|完美", line):
        problems.append("說動作到位，和紀錄不符")
    return problems


@router.post("/summary")
def home_summary(body: SummaryIn, peer: str = Depends(local_peer)) -> dict:
    """One closing sentence of encouragement from the local model, written from how the session went. Checked; null when it does not pass.

    The counts themselves are never the model's to state: the device shows them, and this sentence is not allowed a number.
    A sentence that fails the check is never shown. The model is told once what was wrong and asked for another;
    if that one fails too, nothing of the model's is shown and the device keeps its own fixed wording.
    """
    found = _model()
    if not found:
        return {"text": None, "reason": "noModel"}
    base, model = found
    f = body.facts
    if f.reps <= 0 or len(json.dumps(f.exercises)) > 4000:
        raise HTTPException(422, "沒有可以寫的紀錄")
    record = _picture_in_words(f)
    messages = [{"role": "system", "content": SUMMARY_SYSTEM}, {"role": "user", "content": record}]
    total_ms = 0
    reason, problems = "noReply", []
    for attempt in (1, 2):
        text, ms = _ask(base, model, messages, 80, 8.0)
        total_ms += ms
        if text is None:
            reason, problems = "noReply", []
            break
        line = _closing_line(text)
        if line is None:
            reason, problems = "notJson", []
            again = "上一個回答不是要求的 JSON 格式。請只輸出一個 JSON 物件：{\"text\": \"一句話\"}"
        else:
            problems = _closing_problems(line, f)
            if not problems:
                return {"text": line, "reason": None, "ms": total_ms, "model": model, "attempts": attempt}
            reason = "failedCheck"
            again = f"上一句「{line}」不能用，原因：{'；'.join(problems)}。請依照同一份紀錄和同樣的規則，換一句不一樣的話。"
        messages = [*messages, {"role": "assistant", "content": text}, {"role": "user", "content": again}]
    out = {"text": None, "reason": reason, "ms": total_ms, "model": model}
    if problems:
        out["problems"] = problems
    return out
