"""Text generation, used for exactly three things: the therapist's report draft, the
one-line summary after a session, and the coach's answer to a question.

What leaves the building: numbers, exercise names and fixed labels. Never a
name, a photo, a video frame, a birth year or free text typed about a person.
The person's form of address is put back locally, after the reply arrives.

Nothing here is trusted. Every reply goes through `grounded()`: any number it
states must be one that was sent, and wording that reads as a diagnosis, a
prognosis or a prescription is refused. A reply that fails is thrown away and
the caller uses its template instead. With no provider configured every
function returns None and the product runs on templates alone.
"""
from __future__ import annotations

import json
import logging
import re
import time
from dataclasses import dataclass

import httpx

from ..config import get_settings
from .reports import BANNED, allowed_numbers

log = logging.getLogger("novatera.llm")

NAME_SLOT = "〔稱呼〕"


@dataclass
class LlmReply:
    text: str
    ms: int
    model: str


def available() -> bool:
    s = get_settings()
    return bool(s.llm_provider and s.llm_model and (s.llm_api_key or s.llm_provider == "openai-compatible" and s.llm_base_url))


def complete(system: str, user: str, max_tokens: int = 400, timeout: float | None = None) -> LlmReply | None:
    """One request, no retries. Returns None on any failure; callers always have a template to fall back on."""
    s = get_settings()
    if not available():
        return None
    started = time.monotonic()
    try:
        with httpx.Client(timeout=timeout or s.llm_timeout_s) as http:
            if s.llm_provider == "anthropic":
                r = http.post(
                    (s.llm_base_url or "https://api.anthropic.com").rstrip("/") + "/v1/messages",
                    headers={"x-api-key": s.llm_api_key, "anthropic-version": "2023-06-01"},
                    json={"model": s.llm_model, "max_tokens": max_tokens, "system": system,
                          "messages": [{"role": "user", "content": user}]},
                )
                r.raise_for_status()
                text = "".join(b.get("text", "") for b in r.json().get("content", []) if b.get("type") == "text")
            elif s.llm_provider == "openai-compatible":
                headers = {"Authorization": f"Bearer {s.llm_api_key}"} if s.llm_api_key else {}
                r = http.post(
                    s.llm_base_url.rstrip("/") + "/chat/completions",
                    headers=headers,
                    json={"model": s.llm_model, "max_tokens": max_tokens, "temperature": 0.2,
                          "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]},
                )
                r.raise_for_status()
                text = r.json()["choices"][0]["message"]["content"] or ""
            else:
                log.warning("unknown llm provider %r", s.llm_provider)
                return None
    except Exception as exc:  # network, status, shape: all the same to the caller
        log.warning("llm request failed: %s", type(exc).__name__)
        return None
    return LlmReply(text=text.strip(), ms=round((time.monotonic() - started) * 1000), model=s.llm_model)


def numbers_in(value: object) -> set[str]:
    """Every number in a facts structure, in the spellings a sentence might use."""
    out: set[str] = set()

    def walk(v: object) -> None:
        if isinstance(v, bool) or v is None:
            return
        if isinstance(v, int):
            out.add(str(abs(v)))
        elif isinstance(v, float):
            out.update({str(abs(round(v))), f"{abs(v):g}", f"{abs(v):.1f}"})
        elif isinstance(v, str):
            out.update(f"{float(m):g}" for m in re.findall(r"\d+(?:\.\d+)?", v))
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, (list, tuple)):
            for x in v:
                walk(x)

    walk(value)
    return out


ELDER_BANNED = BANNED + ["退步", "不及格", "失敗", "太差", "錯誤", "不正確", "分數"]
# Angles, percentages and scores are a therapist's numbers; they are never said to an elder.
ELDER_PATTERNS = [r"\d\s*(?:度|°|％|%)", r"\d\s*分(?!鐘)"]


def grounded(text: str, allowed: set[str], *, banned: list[str] = BANNED, patterns: list[str] | None = None,
             max_sentences: int | None = None, max_sentence_chars: int | None = None) -> list[str]:
    """What is wrong with a generated text. Empty means it may be shown."""
    issues: list[str] = []
    if not text.strip():
        return ["空白"]
    for m in re.finditer(r"\d+(?:\.\d+)?", text):
        if m.group(0) not in allowed and f"{float(m.group(0)):g}" not in allowed:
            issues.append(f"數字 {m.group(0)} 不在紀錄裡")
    # Numbers written as words slip past a digit check, so counts in Chinese numerals are not allowed at all.
    if re.search(r"[一二兩三四五六七八九十百]+(?:下|次|組|分鐘|個動作|度|天|週)", text):
        issues.append("數量請用阿拉伯數字，才能和紀錄核對")
    for word in banned:
        if word in text:
            issues.append(f"用語「{word}」不能出現")
    for pattern in patterns or []:
        if re.search(pattern, text):
            issues.append("出現不該對長者說的數值（角度、百分比或分數）")
    sentences = [s for s in re.split(r"[。！？!?\n]+", text) if s.strip()]
    if max_sentences is not None and len(sentences) > max_sentences:
        issues.append(f"超過 {max_sentences} 句")
    if max_sentence_chars is not None and any(len(s.strip()) > max_sentence_chars for s in sentences):
        issues.append(f"單句超過 {max_sentence_chars} 個字")
    return issues


# ------------------------------------------------------------------ 1. report draft

REPORT_SYSTEM = """你是協助職能治療師撰寫訓練紀錄的助理。請依照提供的 JSON 數據，用繁體中文寫一段客觀、中性的訓練紀錄草稿。
規則：
1. 只能使用 JSON 裡出現的數字，不可以自行計算、換算、估計或四捨五入出新的數字。數量一律用阿拉伯數字。
2. 只描述這次訓練發生了什麼，不做診斷、不預測、不建議治療或用藥、不評論病情。
3. 不要出現姓名或稱呼，以「個案」稱之。
4. 「可信度」為低或無的數據，要明說僅供參考或未驗證。
5. 4 到 8 句，每句一個重點，不要條列符號，不要標題。"""


def draft_report(data: dict) -> tuple[str, list[str], LlmReply] | None:
    """Returns (text, issues, reply). `issues` is empty when the draft passed the consistency check."""
    from .reports import check_narrative  # local import: reports imports nothing from here

    facts = json.dumps(_report_facts(data), ensure_ascii=False)
    reply = complete(REPORT_SYSTEM, facts, max_tokens=700)
    if not reply:
        return None
    issues = check_narrative(reply.text, data)
    if issues:
        # One repair attempt, telling the model exactly what failed.
        again = complete(REPORT_SYSTEM, facts + "\n\n上一版草稿有下列問題，請修正後重寫：\n" + "\n".join(issues[:8]), max_tokens=700)
        if again:
            again_issues = check_narrative(again.text, data)
            if len(again_issues) < len(issues):
                reply, issues = again, again_issues
    return reply.text, issues, reply


def _report_facts(data: dict) -> dict:
    """The de-identified slice of a report's data that is sent out. No ids, no names, no dates."""
    keep = ("endReasonText", "activeMinutes", "exercisesPlanned", "exercisesDone", "repsVerified", "repsLed", "pain", "fatigue",
            "shortened", "followAlong", "cuesSpoken", "cuesVisual", "corrected", "clarityEpisodes")
    item_keep = ("name", "recordLabel", "unit", "judged", "outcomeText", "sets", "repsVerified", "repsUnverified", "repsLed", "achieved",
                 "near", "below", "peakMedian", "peakBest", "baseline", "vsBaseline", "compensations", "meanRepSeconds", "downgraded",
                 "abilityLimited", "tired", "confidence")
    out = {k: data.get(k) for k in keep}
    out["items"] = [{k: it.get(k) for k in item_keep} for it in data.get("items", [])]
    out["safetyEvents"] = [e.get("kind") for e in data.get("safetyEvents", [])]
    return out


# ------------------------------------------------------------------ 2. the line after a session

SUMMARY_SYSTEM = f"""你是陪長者做復健的教練。請依照提供的 JSON，用繁體中文寫「一句」結束時對長者說的話。
規則：
1. 只有一句，20 個字以內，口語、溫暖、具體，不要驚嘆號連發。
2. 只能使用 JSON 裡的數字，數量用阿拉伯數字；不要提角度、分數、百分比。
3. 只說做到的事，不比較別人，不說退步、不批評、不提疾病與疼痛。
4. 需要稱呼時寫「{NAME_SLOT}」，不要自己編名字。
5. 不要給任何醫療或運動處方建議。"""


def session_line(facts: dict, address_as: str) -> tuple[str, LlmReply] | None:
    """One spoken line for the end of a session. None when unavailable or when the reply fails the checks."""
    reply = complete(SUMMARY_SYSTEM, json.dumps(facts, ensure_ascii=False), max_tokens=80, timeout=6.0)
    if not reply:
        return None
    text = reply.text.strip().strip("「」\"' ")
    if grounded(text.replace(NAME_SLOT, ""), numbers_in(facts), banned=ELDER_BANNED, patterns=ELDER_PATTERNS, max_sentences=1, max_sentence_chars=24):
        return None
    return text.replace(NAME_SLOT, address_as), reply


# ------------------------------------------------------------------ 3. the coach

COACH_SYSTEM = f"""你是日照中心裡陪長者做復健的教練。長者問了一個問題，請只根據提供的「事實」用繁體中文回答。
規則：
1. 最多兩句，每句 18 個字以內，口語，一次只說一件事。
2. 只能使用事實裡的內容與數字，數量用阿拉伯數字。事實裡沒有的事，回答「這個我請工作人員來幫您」。
3. 不談疾病、藥物、疼痛原因與治療；不給運動處方；不提角度、分數、百分比。
4. 需要稱呼時寫「{NAME_SLOT}」。"""


def coach_reply(question: str, facts: dict, address_as: str) -> tuple[str, LlmReply] | None:
    user = json.dumps({"問題": question, "事實": facts}, ensure_ascii=False)
    reply = complete(COACH_SYSTEM, user, max_tokens=120, timeout=8.0)
    if not reply:
        return None
    text = reply.text.strip().strip("「」\"' ")
    if grounded(text.replace(NAME_SLOT, ""), numbers_in(facts) | numbers_in(question), banned=ELDER_BANNED, patterns=ELDER_PATTERNS, max_sentences=2, max_sentence_chars=22):
        return None
    return text.replace(NAME_SLOT, address_as), reply


__all__ = ["available", "complete", "grounded", "numbers_in", "draft_report", "session_line", "coach_reply", "allowed_numbers", "NAME_SLOT"]
