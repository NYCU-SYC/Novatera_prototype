"""The home version's AI coach: local model only, local requests only, checked wording only."""
import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.main import app
from app.routers import home as home_router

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
    yield fake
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


def test_the_closing_summary_must_match_the_counts_and_prescribe_nothing(api, model):
    facts = {"reps": 12, "reached": 10, "minutes": 6, "exercises": ["坐姿雙手側舉", "手摸頭頂"]}
    url = f"{V}/home/summary"
    model.text = '{"text": "今天做了 12 下，有 10 下到位。動作越來越穩，慢慢來就很好。"}'
    assert api.post(url, json={"facts": facts}).json()["text"] == "今天做了12下，有10下到位。動作越來越穩，慢慢來就很好。"
    # A number that is not in the record, a prescription, an angle, pain: each is refused, and the device falls back to its own wording.
    for bad in ('{"text": "今天做了 15 下，很棒。"}', '{"text": "做得很好。下次要增加到 12 下。"}', '{"text": "手舉到 90 度了，很好。"}',
                '{"text": "做了 12 下，忍著痛也完成了。"}', '{"text": "Great job, 12 reps."}', "不是 JSON"):
        model.text = bad
        out = api.post(url, json={"facts": facts}).json()
        assert out["text"] is None and out["reason"] in ("failedCheck", "notJson"), bad
    # Only counts went to the model: no picture.
    sent = model.sent[-1]["json"]["messages"][1]["content"]
    assert isinstance(sent, str) and "image" not in sent
    model.fail = True
    assert api.post(url, json={"facts": facts}).json()["reason"] == "noReply"
