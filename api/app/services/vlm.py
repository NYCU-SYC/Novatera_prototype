"""Which local vision model answers, and whether it can answer in time.

A model being installed does not mean it can do this job. The coach needs one short
sentence within a few seconds. A "thinking" model (one that writes out its reasoning
before it answers) can spend the whole budget on that reasoning and return nothing,
every time. That was found on a real machine with ``qwen3-vl:2b``: twelve hundred
characters of reasoning, an empty answer, and from the outside nothing looked wrong.

So before a model is used it is asked a question of the real kind with the real
budget (no picture). If it answers, it is used. If it does not, the models in ``vlm_fallback_models`` that are
already installed on the same server are tried the same way. Nothing is downloaded,
the address never changes, and whichever model ends up answering is named in the
status, together with why it is not the configured one.
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass

import httpx

from ..config import get_settings
from ..net import vlm_is_local
from . import posture

# The test question is the real one: the coach's own instructions and one movement's measurements, with the
# same budget the coach gets, only without the picture. An easier question would be answered by models that
# then spend a real question's whole budget on reasoning (seen with ``qwen3-vl:2b``: it answers "is there a
# person, true or false", and returns nothing for the coaching prompt).
PROBE_EXERCISE = "arm-abduction"
PROBE_FACTS = {"step": "more", "sides": {"left": 0.6, "right": 0.9}, "lagging": "left", "ruleCue": None}
PROBE_TOKENS = 64
PROBE_TIMEOUT_S = 40.0  # the first call also loads the model into memory
GOOD_FOR_S = 600.0
BAD_FOR_S = 45.0
# A model found to spend its budget on reasoning is not asked again for this long. Asking means loading it into
# memory first, which on a laptop takes seconds every time the check comes round, all to learn the same thing.
UNUSABLE_FOR_S = 6 * 3600.0


@dataclass(frozen=True)
class Choice:
    base: str
    model: str
    configured: str
    #: Why the model in use is not the configured one; None when it is.
    note: str | None
    #: How long the answering probe took, ms. The first one includes loading the model.
    ms: int


@dataclass(frozen=True)
class Verdict:
    choice: Choice | None
    #: Why no model can be used, in words for the screen. None when one can.
    reason: str | None
    #: The same, for whoever set the machine up.
    fix: str | None


_lock = threading.Lock()
_cached: tuple[float, str, Verdict] | None = None
_unusable: dict[tuple[str, str], tuple[float, str]] = {}  # (base, model) -> (when, "thinking" | "silent")


def configured() -> tuple[str, str] | None:
    """The configured local server and model, or None when there is none or it is not local."""
    s = get_settings()
    if not s.vlm_base_url or not s.vlm_model or not vlm_is_local(s.vlm_base_url):
        return None
    return s.vlm_base_url.rstrip("/"), s.vlm_model


def unavailable_reason() -> str | None:
    s = get_settings()
    if not s.vlm_base_url or not s.vlm_model:
        return "這台電腦還沒有安裝本機視覺模型（執行 scripts/setup-vlm.sh）"
    if not vlm_is_local(s.vlm_base_url):
        return "視覺模型的位址不在本機或區域網路內，為了不讓影像離開家裡，已停用"
    return None


def probe(base: str, model: str, timeout: float = PROBE_TIMEOUT_S) -> tuple[str, int]:
    """Asks the test question. Returns (``ok`` | ``thinking`` | ``silent`` | ``down``, ms)."""
    started = time.monotonic()
    try:
        with httpx.Client(timeout=timeout) as http:
            r = http.post(base + "/chat/completions", json={
                "model": model, "max_tokens": PROBE_TOKENS, "temperature": 0, "stream": False,
                "response_format": {"type": "json_object"},
                "messages": [{"role": "system", "content": posture.SYSTEM},
                             {"role": "user", "content": posture.build_user_text(PROBE_EXERCISE, PROBE_FACTS)}],
            })
            r.raise_for_status()
            choice = r.json()["choices"][0]
            message = choice.get("message") or {}
    except Exception:
        return "down", round((time.monotonic() - started) * 1000)
    ms = round((time.monotonic() - started) * 1000)
    if "{" in (message.get("content") or ""):
        return "ok", ms
    if message.get("reasoning") or message.get("reasoning_content") or message.get("thinking"):
        return "thinking", ms
    return "silent", ms


def _installed(base: str) -> set[str] | None:
    try:
        with httpx.Client(timeout=5) as http:
            r = http.get(base + "/models")
            r.raise_for_status()
            return {m.get("id", "") for m in r.json().get("data", [])}
    except Exception:
        return None


def _decide() -> Verdict:
    found = configured()
    if not found:
        return Verdict(None, unavailable_reason() or "AI 教練目前不能使用", None)
    base, model = found
    seen = _unusable.get((base, model))
    if seen and time.monotonic() - seen[0] < UNUSABLE_FOR_S:
        state, ms = seen[1], 0
    else:
        state, ms = probe(base, model)
        if state in ("thinking", "silent"):
            _unusable[(base, model)] = (time.monotonic(), state)
        else:
            _unusable.pop((base, model), None)
    if state == "ok":
        return Verdict(Choice(base, model, model, None, ms), None, None)
    if state == "down":
        return Verdict(None, "這台電腦上的 AI 模型沒有回應", "確認 Ollama 有開著，而且模型已經下載（bash scripts/setup-vlm.sh）")
    why = "會先寫一長段推理，來不及在幾秒內回答" if state == "thinking" else "沒有給出答案"
    wanted = [m.strip() for m in get_settings().vlm_fallback_models.split(",") if m.strip() and m.strip() != model]
    have = _installed(base) or set()
    for other in wanted:
        if other not in have:
            continue
        other_state, other_ms = probe(base, other)
        if other_state == "ok":
            return Verdict(Choice(base, other, model, f"設定的模型 {model} {why}，所以改用這台電腦上已經安裝的 {other}", other_ms), None, None)
    suggestion = wanted[0] if wanted else "qwen3-vl:4b-instruct"
    return Verdict(None, f"設定的 AI 模型（{model}）{why}", f"改用可以即時回答的模型：bash scripts/setup-vlm.sh {suggestion}")


def resolve(force: bool = False) -> Verdict:
    """The model to use, checked. Cached: ten minutes when one answers, under a minute when none does."""
    global _cached
    s = get_settings()
    key = f"{s.vlm_base_url}|{s.vlm_model}|{s.vlm_fallback_models}"
    with _lock:
        now = time.monotonic()
        if not force and _cached and _cached[1] == key:
            at, _, verdict = _cached
            if now - at < (GOOD_FOR_S if verdict.choice else BAD_FOR_S):
                return verdict
        verdict = _decide()
        _cached = (time.monotonic(), key, verdict)
        return verdict


def known() -> Verdict | None:
    """What the last check found, without asking again. None when nothing has been checked yet (or the settings changed)."""
    s = get_settings()
    key = f"{s.vlm_base_url}|{s.vlm_model}|{s.vlm_fallback_models}"
    with _lock:
        return _cached[2] if _cached and _cached[1] == key else None


def forget(everything: bool = False) -> None:
    """Drops the cached check (a call just failed). `everything` also drops what is known about unusable models (tests)."""
    global _cached
    with _lock:
        _cached = None
        if everything:
            _unusable.clear()
