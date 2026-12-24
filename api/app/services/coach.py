"""The coach: answers an elder's question from their own training record and the exercise library.

Deciding what kind of question it is, and what may be answered, is done by fixed
rules. Anything about illness, pain, medicine or treatment is never answered:
it is passed to the therapist, and signs of distress call staff over. The
language model, when configured, only rewords facts this module has already
selected, and its wording is checked before it is spoken.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..catalog import exercises
from ..models import Client, CoachTurn, Plan, TherapistTodo, TrainingSession
from . import landmarks, llm
from .sessions import NOT_STARTED, week_stamps

URGENT = ["很痛", "好痛", "喘不過", "胸悶", "胸痛", "頭暈", "暈", "想吐", "跌倒", "摔", "救命", "不舒服", "快不行"]
MEDICAL = ["痛", "藥", "病", "醫生", "醫師", "中風", "血壓", "血糖", "麻", "腫", "手術", "開刀", "會不會好", "會好嗎", "治療", "檢查", "診斷",
           "痠", "酸", "抽筋", "發炎", "骨頭", "關節", "失智", "吃什麼", "保健"]
SUGGESTIONS = ["我今天做了什麼", "這星期做了幾次", "我有沒有進步", "累了怎麼辦"]


def classify(question: str) -> str:
    q = question.strip()
    if any(w in q for w in URGENT):
        return "urgent"
    if any(w in q for w in MEDICAL):
        return "medical"
    if any(w in q for w in ("累", "休息", "想停", "不想做")):
        return "rest"
    if any(w in q for w in ("進步", "比較好", "有沒有變", "變好", "退步")):
        return "progress"
    if any(w in q for w in ("這星期", "這禮拜", "這週", "本週", "幾次", "幾天")):
        return "week"
    about_training = any(w in q for w in ("做", "運動", "動作", "練", "幾下", "復健"))
    if about_training and any(w in q for w in ("今天", "剛剛", "剛才", "幾下", "做了什麼")):
        return "today"
    if any(w in q for w in ("怎麼做", "怎麼舉", "怎麼動", "不會做", "教我")):
        return "howto"
    if any(w in q for w in ("為什麼", "有什麼用", "幹嘛", "做這個")):
        return "why"
    return "unknown"


def _named_exercise(question: str, plan: Plan | None) -> dict | None:
    lib = exercises()
    for d in lib.values():
        if d["spokenName"] in question or d["name"] in question:
            return d
    # No exercise named: the first one in today's plan is the likeliest subject.
    if plan and plan.items:
        return lib.get(plan.items[0]["exerciseId"])
    return None


def answer(db: Session, client: Client, question: str, use_llm: bool) -> dict:
    question = question.strip()[:120]
    intent = classify(question)
    plan = db.scalar(select(Plan).where(Plan.client_id == client.id, Plan.status == "published").order_by(Plan.version.desc()))
    facts: dict | None = None
    referred = False
    action = None

    if intent == "urgent":
        text, action = "我請工作人員過來，請先坐好。", "callStaff"
    elif intent == "medical":
        text, referred = "這個要請治療師回答。我幫您記下來了。", True
        # The question is the person's own words about their health, so it goes to the therapist and nowhere else.
        db.add(TherapistTodo(org_id=client.org_id, client_id=client.id, kind="question", text=f"長者向教練提問：「{question}」"))
    elif intent == "rest":
        text = "累了就休息。按休息的按鈕就可以。"
    elif intent == "today":
        start = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
        s = db.scalar(select(TrainingSession).where(TrainingSession.client_id == client.id, TrainingSession.demo == client.demo,
                                                    TrainingSession.started_at >= start, TrainingSession.end_reason.notin_(NOT_STARTED))
                      .order_by(TrainingSession.started_at.desc()))
        if s:
            total = s.reps_verified + s.reps_led
            facts = {"今天完成的動作數": s.exercises_done, "今天做的總下數": total}
            text = f"今天做了 {s.exercises_done} 個動作，一共 {total} 下。"
        elif plan:
            facts = {"今天排定的動作數": len(plan.items)}
            text = f"今天排了 {len(plan.items)} 個動作，還沒開始。"
        else:
            text = "今天還沒有安排。我請工作人員來幫您。"
    elif intent == "week":
        n = sum(week_stamps(db, client, datetime.now().date()))
        facts = {"這星期做的次數": n, "每週目標次數": client.weekly_goal}
        text = f"這星期做了 {n} 次。" if n else "這星期還沒有做。今天一起做吧。"
    elif intent == "progress":
        lines = [c for c in (landmarks.compare(db, client, ex_id) for ex_id in landmarks.comparable_exercises()) if c.get("enough")]
        if lines:
            best = max(lines, key=lambda c: c["now"] - c["then"])
            facts = {"動作": best["name"], "比較": best["sentence"]}
            text = f"{best['name']}：{best['sentence']}"
        else:
            text = "再做幾次，就能比給您看了。"
    elif intent in ("howto", "why"):
        d = _named_exercise(question, plan)
        if d and intent == "howto":
            facts = {"動作": d["spokenName"], "步驟": d["steps"]}
            text = f"{d['spokenName']}：{d['steps'][0]}"
        elif d:
            facts = {"動作": d["spokenName"], "目的": d["purpose"]}
            text = " ".join(d["purpose"])
        else:
            text = "這個我請工作人員來幫您。"
    else:
        text = "這個我不確定。我請工作人員來幫您。"

    source = "rule"
    ms = None
    if facts and use_llm and llm.available():
        reply = llm.coach_reply(question, facts, client.address_as)
        if reply:
            text, source, ms = reply[0], "llm", reply[1].ms
    db.add(CoachTurn(org_id=client.org_id, client_id=client.id, question=question, intent=intent, answer=text[:300], source=source, referred=referred))
    return {"answer": text, "intent": intent, "source": source, "referred": referred, "action": action, "llmMs": ms, "suggestions": SUGGESTIONS}


def recent_turns(db: Session, client: Client, days: int = 30) -> list[CoachTurn]:
    since = datetime.now(timezone.utc) - timedelta(days=days)
    return list(db.scalars(select(CoachTurn).where(CoachTurn.client_id == client.id, CoachTurn.created_at >= since).order_by(CoachTurn.created_at.desc()).limit(50)))
