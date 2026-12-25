"""The home version's AI coach: local model only, local requests only, checked wording only."""
import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.main import app
from app.routers import home as home_router
from app.services import vlm

V = "/api/v1"
IMG = "aGVsbG8="


class FakeModel:
    """Stands in for the local vision model's HTTP endpoint. Its replies are whatever the test sets."""

    def __init__(self):
        self.sent: list[dict] = []
        self.text = "{}"
        self.fail = False

    def client(self):
        outer = self

        class Client:
            def __init__(self, *a, **k): pass
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def post(self, target, json):  # noqa: A002
                outer.sent.append({"url": target, "json": json})
                if outer.fail:
                    raise RuntimeError("no model")
                class R:
                    def raise_for_status(self): pass
                    def json(self): return {"choices": [{"message": {"content": outer.text}}]}
                return R()

        return Client


@pytest.fixture
def model(monkeypatch):
    monkeypatch.setenv("NOVATERA_VLM_MODEL", "test-vlm")
    monkeypatch.setenv("NOVATERA_VLM_BASE_URL", "http://127.0.0.1:9/v1")
    get_settings.cache_clear()
    fake = FakeModel()
    monkeypatch.setattr(home_router.httpx, "Client", fake.client())
    monkeypatch.setattr(home_router, "LOOK_MIN_GAP_S", 0.0)
    home_router._last_look.clear()
    # The model is checked once before it is used (services/vlm.py). Do that here, so each test starts
    # with a model that has answered and an empty record of what was sent.
    vlm.forget()
    assert vlm.resolve().choice.model == "test-vlm"
    fake.sent.clear()
    yield fake
    vlm.forget()
    get_settings.cache_clear()


def look(api, mode, facts=None, exercise="arm-abduction"):
    return api.post(f"{V}/home/coach/look", json={"mode": mode, "exerciseId": exercise, "image": IMG, "facts": facts or {}})


def test_without_a_model_the_coach_says_so_and_nothing_else_breaks(api):
    status = api.get(f"{V}/home/coach").json()
    assert status["available"] is False and status["model"] is None and "本機視覺模型" in status["reason"]
    assert api.post(f"{V}/home/coach/warmup").json()["ok"] is False
    assert look(api, "rep").status_code == 409
    assert api.post(f"{V}/home/summary", json={"facts": {"reps": 8}}).json() == {"text": None, "reason": "noModel"}


def test_a_model_outside_the_home_is_refused(monkeypatch, api):
    monkeypatch.setenv("NOVATERA_VLM_MODEL", "test-vlm")
    monkeypatch.setenv("NOVATERA_VLM_BASE_URL", "https://8.8.8.8/v1")
    get_settings.cache_clear()
    try:
        status = api.get(f"{V}/home/coach").json()
        assert status["available"] is False and "不讓影像離開家裡" in status["reason"]
        assert look(api, "rep").status_code == 409
    finally:
        get_settings.cache_clear()


def test_a_request_from_outside_the_home_network_is_refused(model):
    with TestClient(app, client=("8.8.8.8", 50000)) as outside:
        for call in (lambda: outside.get(f"{V}/home/coach"), lambda: outside.post(f"{V}/home/coach/warmup"), lambda: look(outside, "rep"),
                     lambda: outside.post(f"{V}/home/summary", json={"facts": {}})):
            assert call().status_code == 403
    assert model.sent == []


def test_a_reminder_during_a_movement_is_checked_like_the_stations(api, model):
    facts = {"step": "more", "sides": {"left": 0.6, "right": 0.9}, "lagging": "left", "ruleCue": "comp:trunkLean"}
    model.text = '{"issue":"comp:trunkLean","advice":"身體坐正一點，不要往旁邊歪"}'
    out = look(api, "rep", facts).json()
    assert out == {"source": "vlm", "issue": "comp:trunkLean", "advice": "身體坐正一點，不要往旁邊歪。", "ms": out["ms"], "model": "test-vlm", "rejected": None, "modelView": None}
    request = model.sent[-1]
    assert request["url"] == "http://127.0.0.1:9/v1/chat/completions"
    user = request["json"]["messages"][1]["content"]
    assert sum(1 for part in user if part["type"] == "image_url") == 1
    # A sentence that mentions pain or a number never reaches the person; the fixed sentence for what the rules saw does.
    model.text = '{"issue":"amplitude","advice":"忍著痛把手舉到九十度"}'
    out = look(api, "rep", facts).json()
    assert out["source"] == "rule" and out["advice"] == "身體坐正，不要歪一邊。" and out["rejected"]
    # "Higher" to someone the rules measured at the target is the model raising the bar: refused.
    model.text = '{"issue":"amplitude","advice":"手再抬高一點"}'
    out = look(api, "rep", {"step": "hold", "sides": {"left": 1.0, "right": 1.0}}).json()
    assert out["source"] == "none" and out["rejected"] == "alreadyAtTarget"
    # No answer in time: nothing is said.
    model.fail = True
    assert look(api, "rep", facts).json()["source"] == "none"
    model.fail = False
    # Not a movement this can comment on, not a picture, too large a picture.
    assert look(api, "rep", facts, exercise="fist-open-close").status_code == 422
    assert api.post(f"{V}/home/coach/look", json={"mode": "rep", "exerciseId": "arm-abduction", "image": "***", "facts": {}}).status_code == 422
    assert api.post(f"{V}/home/coach/look", json={"mode": "other", "exerciseId": "arm-abduction", "image": IMG, "facts": {}}).status_code == 422


def test_a_review_of_a_set_can_only_be_about_what_the_rules_recorded(api, model):
    # Nothing recorded: the model is not even asked.
    before = len(model.sent)
    out = look(api, "review", {"issues": [], "reps": 8, "reached": 8}).json()
    assert out["source"] == "none" and len(model.sent) == before
    facts = {"issues": ["comp:shrug", "pace"], "reps": 8, "reached": 6, "tooFast": 2}
    model.text = '{"issue":"comp:shrug","advice":"下一組肩膀放鬆一點"}'
    out = look(api, "review", facts).json()
    assert out["source"] == "vlm" and out["issue"] == "comp:shrug" and out["advice"] == "下一組肩膀放鬆一點。"
    text = next(part["text"] for part in model.sent[-1]["json"]["messages"][1]["content"] if part["type"] == "text")
    assert "comp:shrug" in text and "pace" in text and "comp:trunkLean" not in text and "8" not in text
    # The model picks something the rules did not record: the rules' own first point is used instead.
    model.text = '{"issue":"comp:trunkLean","advice":"身體坐正一點"}'
    out = look(api, "review", facts).json()
    assert out["source"] == "rule" and out["issue"] == "comp:shrug" and out["advice"] == "肩膀放鬆，不要聳起來。"
    # An issue the exercise does not have at all is dropped from what the device sent.
    out = look(api, "review", {"issues": ["comp:made-up"], "reps": 4, "reached": 4}).json()
    assert out["source"] == "none"


def test_the_look_at_the_room_only_chooses_among_fixed_sentences(api, model):
    model.text = '{"seated": true, "backlit": false, "clutter": false, "others": false}'
    out = look(api, "setup").json()
    assert out["source"] == "vlm" and out["issue"] == "setup:fine" and out["advice"] == "坐得很好，位置也剛好。"
    model.text = '{"seated": true, "backlit": true, "clutter": true, "others": false}'
    assert look(api, "setup").json()["advice"] == "背後有點亮，換個方向坐會看得更清楚。"
    model.text = '{"seated": false, "backlit": null, "clutter": null, "others": null}'
    assert look(api, "setup").json()["advice"] == "請先坐在椅子上，坐穩再開始。"
    # Whatever else the model writes is not passed on.
    model.text = '{"seated": true, "note": "你看起來生病了，應該去看醫生"}'
    out = look(api, "setup").json()
    assert out["advice"] == "坐得很好，位置也剛好。" and "醫生" not in str(out)
    model.text = '{"seated": null}'
    assert look(api, "setup").json() == {"source": "none", "issue": None, "advice": None, "ms": out["ms"], "model": "test-vlm", "rejected": None, "modelView": "unsure"} | {"ms": look(api, "setup").json()["ms"]}
    model.text = "我覺得看起來不錯"
    assert look(api, "setup").json()["rejected"] == "notJson"


def test_the_closing_sentence_carries_no_numbers_and_prescribes_nothing(api, model):
    facts = {"reps": 12, "onTarget": 10, "steady": 12, "minutes": 6, "exercises": [{"name": "雙手側舉", "reps": 8, "onTarget": 7}, {"name": "手摸頭頂", "reps": 4, "onTarget": 3}]}
    url = f"{V}/home/summary"
    model.text = '{"text": "雙手側舉做得很穩，慢慢來就很好"}'
    assert api.post(url, json={"facts": facts}).json()["text"] == "雙手側舉做得很穩，慢慢來就很好。"
    # The model is told how the session went in words. It is given no number to repeat, and no picture.
    sent = model.sent[-1]["json"]["messages"][1]["content"]
    assert sent == "今天的紀錄：\n做的動作：雙手側舉、手摸頭頂\n動作幅度：大多有到位\n姿勢：姿勢都很穩"
    # Everyday "一下" is speech, not a count.
    model.text = '{"text": "今天辛苦了，休息一下再喝點水。"}'
    assert api.post(url, json={"facts": facts}).json()["text"] == "今天辛苦了，休息一下再喝點水。"
    # Any count (in digits or in words), a prescription, an angle, pain, another language, a movement that was not done,
    # two sentences, or "every one was on target" when the record says otherwise: each is refused.
    for bad in ('{"text": "今天做了 12 下，很棒。"}', '{"text": "今天完成十二下，表現很好。"}', '{"text": "做得很好，下次要增加一點。"}',
                '{"text": "手舉到九十度了，很好。"}', '{"text": "忍著痛也完成了，很棒。"}', '{"text": "Great job today."}',
                '{"text": "身體側彎做得很順。"}', '{"text": "做得很好。明天繼續。"}', '{"text": "每一下都到位，真好。"}', "不是 JSON"):
        model.text = bad
        out = api.post(url, json={"facts": facts}).json()
        assert out["text"] is None and out["reason"] in ("failedCheck", "notJson"), bad
    # "Every one was steady" is fine here, because the record says so; it is refused when it does not.
    model.text = '{"text": "每一下都很穩，照這樣就很好。"}'
    assert api.post(url, json={"facts": facts}).json()["text"] == "每一下都很穩，照這樣就很好。"
    assert api.post(url, json={"facts": {**facts, "steady": 9}}).json()["reason"] == "failedCheck"
    # Praise for what the record does not show, and any mention of leaning or shrugging (a real model wrote
    # "身體借力也很好" about repetitions that were not steady): refused.
    shaky = {**facts, "onTarget": 4, "steady": 6}
    assert "有幾下還不太穩，沒有關係" in home_router._picture_in_words(home_router.SummaryFacts(reps=12, on_target=4, steady=6))
    for bad in ('{"text": "動作很穩，真好。"}', '{"text": "雙手側舉都很到位，真好。"}', '{"text": "身體借力也很自然，很好。"}'):
        model.text = bad
        assert api.post(url, json={"facts": shaky}).json()["reason"] == "failedCheck", bad
    model.text = '{"text": "慢慢來就好，今天辛苦了。"}'
    assert api.post(url, json={"facts": shaky}).json()["text"] == "慢慢來就好，今天辛苦了。"
    # Nothing to write about: refused before the model is asked.
    assert api.post(url, json={"facts": {"reps": 0}}).status_code == 422
    model.fail = True
    assert api.post(url, json={"facts": facts}).json()["reason"] == "noReply"


def test_a_refused_closing_sentence_gets_one_second_try_and_no_more(api, model, monkeypatch):
    facts = {"reps": 26, "onTarget": 22, "steady": 24, "exercises": [{"name": "雙手側舉", "reps": 26, "onTarget": 22}]}
    url = f"{V}/home/summary"
    answers = ['{"text": "每一下都很穩，真好。"}', '{"text": "雙手側舉做得很順，慢慢來就好。"}']
    asked: list[list[dict]] = []

    def ask(base, name, messages, max_tokens, timeout):
        asked.append(messages)
        return answers[min(len(asked), len(answers)) - 1], 5

    monkeypatch.setattr(home_router, "_ask", ask)
    out = api.post(url, json={"facts": facts}).json()
    # The first sentence claimed every repetition was steady when two were not: never shown. The second is.
    assert out["text"] == "雙手側舉做得很順，慢慢來就好。" and out["attempts"] == 2 and out["ms"] == 10
    # The model was told what was wrong with its own sentence, and nothing about the person beyond the same record.
    assert len(asked) == 2 and asked[1][2] == {"role": "assistant", "content": answers[0]}
    assert "每一下都很穩，真好。" in asked[1][3]["content"] and "說每一下都很穩，和紀錄不符" in asked[1][3]["content"]
    assert asked[1][:2] == asked[0]
    # A second sentence that fails as well ends it: two tries, nothing shown, and the reason is reported.
    asked.clear()
    answers[1] = '{"text": "每一下都很穩，照這樣就好。"}'
    out = api.post(url, json={"facts": facts}).json()
    assert out["text"] is None and out["reason"] == "failedCheck" and out["problems"] == ["說每一下都很穩，和紀錄不符"] and len(asked) == 2
    # An answer that is not JSON is asked for once more in the right shape.
    asked.clear()
    answers[:] = ["好的，這是一句話", '{"text": "今天辛苦了，慢慢來就好。"}']
    out = api.post(url, json={"facts": facts}).json()
    assert out["text"] == "今天辛苦了，慢慢來就好。" and "JSON" in asked[1][3]["content"]
    # A sentence that passes first time is not asked for twice.
    asked.clear()
    answers[:] = ['{"text": "今天辛苦了，慢慢來就好。"}']
    assert api.post(url, json={"facts": facts}).json()["attempts"] == 1 and len(asked) == 1


def test_how_the_session_went_is_put_in_words_not_numbers():
    f = home_router.SummaryFacts
    words = home_router._picture_in_words
    assert words(f(reps=5, on_target=5, steady=5)) == "今天的紀錄：\n動作幅度：每一下都到位\n姿勢：姿勢都很穩"
    assert "大約一半到位" in words(f(reps=10, on_target=5, steady=8)) and "姿勢大多很穩" in words(f(reps=10, on_target=5, steady=8))
    assert "多數還差一點，沒有關係" in words(f(reps=10, on_target=2, steady=3)) and "有幾下還不太穩，沒有關係" in words(f(reps=10, on_target=2, steady=3))
    assert not any(ch.isdigit() for ch in words(f(reps=26, on_target=22, steady=24, exercises=[{"name": "雙手側舉", "reps": 16}])))


# ---------------------------------------------------------------- is the model able to answer in time?

class FakeServer:
    """A local model server with several models installed. Each either answers, or "thinks" and returns nothing, or is down."""

    def __init__(self, models: dict[str, str]):
        self.models = models  # name -> "answers" | "thinks" | "silent"
        self.down = False
        self.calls: list[tuple[str, str, str | None]] = []  # (method, url, model)

    def client(self):
        outer = self

        class R:
            def __init__(self, body): self.body = body
            def raise_for_status(self): pass
            def json(self): return self.body

        class Client:
            def __init__(self, *a, **k): pass
            def __enter__(self): return self
            def __exit__(self, *a): return False

            def get(self, target):
                outer.calls.append(("GET", target, None))
                if outer.down:
                    raise RuntimeError("down")
                return R({"data": [{"id": name} for name in outer.models]})

            def post(self, target, json):  # noqa: A002
                outer.calls.append(("POST", target, json["model"]))
                kind = outer.models.get(json["model"])
                if outer.down or kind is None:
                    raise RuntimeError("down")
                if kind == "thinks":
                    return R({"choices": [{"finish_reason": "length", "message": {"content": "", "reasoning": "首先，理解任務……"}}]})
                if kind == "silent":
                    return R({"choices": [{"finish_reason": "stop", "message": {"content": ""}}]})
                return R({"choices": [{"finish_reason": "stop", "message": {"content": '{"ok": true}'}}]})

        return Client


@pytest.fixture
def server(monkeypatch):
    def make(models: dict[str, str], configured: str, fallbacks: str = "good-vlm"):
        monkeypatch.setenv("NOVATERA_VLM_MODEL", configured)
        monkeypatch.setenv("NOVATERA_VLM_BASE_URL", "http://127.0.0.1:9/v1")
        monkeypatch.setenv("NOVATERA_VLM_FALLBACK_MODELS", fallbacks)
        get_settings.cache_clear()
        vlm.forget(everything=True)
        fake = FakeServer(models)
        monkeypatch.setattr(vlm.httpx, "Client", fake.client())
        return fake

    yield make
    vlm.forget(everything=True)
    get_settings.cache_clear()


def test_a_model_that_only_thinks_is_found_out_before_it_is_relied_on(api, server):
    fake = server({"slow-thinker": "thinks"}, configured="slow-thinker")
    # Before anything has been asked, the status says only what is configured, and that it is unchecked.
    before = api.get(f"{V}/home/coach").json()
    assert before["available"] is True and before["checked"] is False and before["model"] == "slow-thinker"
    warm = api.post(f"{V}/home/coach/warmup").json()
    assert warm["ok"] is False and warm["model"] is None
    assert "slow-thinker" in warm["reason"] and "來不及" in warm["reason"]
    assert warm["fix"] == "改用可以即時回答的模型：bash scripts/setup-vlm.sh good-vlm"
    after = api.get(f"{V}/home/coach").json()
    assert after["available"] is False and after["checked"] is True and after["reason"] == warm["reason"]
    # Nothing is said on its behalf: a look is refused, and the closing words fall back to the fixed ones.
    assert look(api, "rep").status_code == 409
    assert api.post(f"{V}/home/summary", json={"facts": {"reps": 8}}).json() == {"text": None, "reason": "noModel"}
    # It was asked once, and the list of installed models was read. Nothing else: no download, no other address.
    assert {(m, u) for m, u, _ in fake.calls} == {("POST", "http://127.0.0.1:9/v1/chat/completions"), ("GET", "http://127.0.0.1:9/v1/models")}


def test_another_model_already_installed_takes_over_and_the_status_says_so(api, server):
    fake = server({"slow-thinker": "thinks", "good-vlm": "answers", "unrelated": "answers"}, configured="slow-thinker")
    warm = api.post(f"{V}/home/coach/warmup").json()
    assert warm["ok"] is True and warm["model"] == "good-vlm" and warm["configured"] == "slow-thinker"
    assert warm["note"] == "設定的模型 slow-thinker 會先寫一長段推理，來不及在幾秒內回答，所以改用這台電腦上已經安裝的 good-vlm"
    status = api.get(f"{V}/home/coach").json()
    assert status == {"available": True, "checked": True, "model": "good-vlm", "configured": "slow-thinker", "note": warm["note"], "reason": None, "fix": None}
    # Only models named in the settings are tried, never just any model that happens to be installed.
    assert [m for _, _, m in fake.calls if m] == ["slow-thinker", "good-vlm"]
    # The check is remembered: asking again does not ask the models again.
    n = len(fake.calls)
    api.post(f"{V}/home/coach/warmup")
    assert len(fake.calls) == n
    # When the check does come round again, the model already found to only think is not loaded and asked again:
    # the one that answers is asked, and nothing else.
    vlm.forget()
    again = api.post(f"{V}/home/coach/warmup").json()
    assert again["model"] == "good-vlm" and again["note"] == warm["note"]
    assert [m for _, _, m in fake.calls[n:] if m] == ["good-vlm"]


def test_a_fallback_that_is_not_installed_is_never_fetched(api, server):
    fake = server({"slow-thinker": "thinks"}, configured="slow-thinker", fallbacks="good-vlm, other-vlm")
    assert api.post(f"{V}/home/coach/warmup").json()["ok"] is False
    assert [m for _, _, m in fake.calls if m] == ["slow-thinker"]


def test_a_model_that_answers_is_used_as_configured(api, server):
    fake = server({"plain-vlm": "answers", "good-vlm": "answers"}, configured="plain-vlm")
    warm = api.post(f"{V}/home/coach/warmup").json()
    assert warm["ok"] is True and warm["model"] == "plain-vlm" and warm["note"] is None
    assert [m for _, _, m in fake.calls if m] == ["plain-vlm"]


def test_a_server_that_is_not_running_is_reported_as_such(api, server):
    fake = server({"plain-vlm": "answers"}, configured="plain-vlm")
    fake.down = True
    warm = api.post(f"{V}/home/coach/warmup").json()
    assert warm["ok"] is False and warm["reason"] == "這台電腦上的 AI 模型沒有回應" and "Ollama" in warm["fix"]
    # It is asked again soon after, not ten minutes later: here the server comes back.
    fake.down = False
    vlm.forget()
    assert api.post(f"{V}/home/coach/warmup").json()["ok"] is True


def test_in_production_the_home_coach_stays_closed_until_it_is_opened_on_purpose(monkeypatch, api, model):
    monkeypatch.setenv("NOVATERA_ENV", "production")
    monkeypatch.setenv("NOVATERA_SECRET_KEY", "k" * 48)
    get_settings.cache_clear()
    try:
        for call in (lambda: api.get(f"{V}/home/coach"), lambda: api.post(f"{V}/home/coach/warmup"), lambda: look(api, "rep"),
                     lambda: api.post(f"{V}/home/summary", json={"facts": {"reps": 5}})):
            r = call()
            assert r.status_code == 403 and "沒有開放" in r.json()["detail"]
        assert model.sent == []
        monkeypatch.setenv("NOVATERA_HOME_COACH_IN_PRODUCTION", "true")
        get_settings.cache_clear()
        assert api.get(f"{V}/home/coach").status_code == 200
    finally:
        monkeypatch.delenv("NOVATERA_ENV")
        monkeypatch.delenv("NOVATERA_HOME_COACH_IN_PRODUCTION", raising=False)
        get_settings.cache_clear()
