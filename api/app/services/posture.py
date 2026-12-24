"""Posture reminders written by a vision model, kept inside what a therapist has approved.

During an exercise the station's rules judge the movement many times a second.
They can say that something is off; they are not good at saying, in words that
fit the moment, what to do about it. A vision model looks at one still from
the camera, together with what the rules measured, and writes one short
sentence telling the person how to put it right.

A model that talks to an elder about their body is not trusted on its own:

* It is given the exercise's coaching points (app/catalog.json, exported from
  the exercise library) and told to draw on nothing else.
* It must name which of those points its sentence is about, or say that it
  sees no problem, or that it cannot tell.
* What it writes is checked here before anyone hears it. A sentence that
  mentions pain, illness, effort, counts or numbers, that asks for a part of
  the body the exercise's own wording never mentions, or that is not in
  Traditional Chinese, is thrown away.
* When the sentence is thrown away and the rules themselves saw a problem, the
  fixed, approved sentence for that problem is used instead.

The model address must be local (see routers/ai.py): the still never leaves
the building, and it is never written to disk.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass

from ..catalog import exercises

# What the model may answer besides a coaching point.
NO_PROBLEM = "none"
CANNOT_TELL = "unsure"

MAX_CHARS = 24
MIN_CHARS = 4

# Never said to an elder by a model, whatever the exercise: anything about pain, illness or treatment,
# effort and intensity, counting, and encouragement to push on. A word is let through only when the
# exercise's own approved wording contains it (sit-to-stand says "站起來").
BANNED = (
    "痛", "疼", "酸", "麻", "暈", "喘", "傷", "病", "藥", "診", "醫", "治療", "復健", "中風", "骨折", "發炎", "血壓", "心跳",
    "用力", "出力", "使力", "加快", "快一點", "再快", "更快", "加重", "重量", "負重", "強度", "加強", "多做", "加做", "再做",
    "次數", "角度", "幾下", "幾次", "秒", "分鐘",
    "忍", "撐", "堅持", "不要停", "不能停", "站起", "起立", "站立", "走", "跑", "跳", "蹲",
    "必須", "一定要", "禁止", "不准", "錯", "不對", "不好", "太差", "失敗",
)

# Body parts, longest first so that 手 inside 手肘 is not counted twice.
BODY_PARTS = (
    "上半身", "下半身", "手肘", "手腕", "手掌", "手指", "手臂", "肩膀", "脖子", "下巴", "肚子", "屁股", "大腿", "膝蓋", "小腿",
    "腳尖", "腳跟", "腳掌", "身體", "椅背", "肩", "頭", "背", "腰", "胸", "臀", "髖", "腳", "腿", "手",
)
# Posture words that apply to every seated exercise and need no mention in its wording.
ALWAYS_ALLOWED_PARTS = {"身體", "上半身"}
# Everyday speech uses these interchangeably ("手" for the whole arm, "腳" for the leg): a sentence may
# use either word when the exercise's wording uses one of them.
SAME_PART = ({"手", "手臂"}, {"肩", "肩膀"}, {"腳", "腿"}, {"屁股", "臀"})

# Frequent characters that exist only in Simplified Chinese. A model trained mostly on Simplified text
# slips into it; the elders here read Traditional.
SIMPLIFIED_ONLY = set(
    "们这来时个说对还没为过后发会动举点边么让请头脚节关张开弯压缩盖体稳将双侧轻松紧带视线练习继续复运现应该样贴离远进较两"
    "着臂质间题长门问见车东乐观学习实际处从众亲响产业专义乌书买卖亚产亿仅价优传伤伦侧储儿兴养兽冲决况净凉减凑凤击创别刚剑剧劝办务"
    "动势区医华协单卫厂厅历压县叁参变叙叠号后吗听启员呐咏响问哑唤喷团园围图场坏块声处备复够头夹夺奋奖妆妇妈娱婴孙学宁宝实审宫宽宾"
    "对寻导寿将尔尘尝层岁岂岗岛峡币帅师帐帘带帮干并广庄庆库应庙废开异弃张弥弯弹强归当录彻径忆态怀总恋恳恶悬惊惧惨惯惫愤愿懒戏战户扑"
    "执扩扫扬扰抚抛抢护报担拟拢拣择挂挡挤挥损换据捣掳掷搀搁摄摆摇撑撵擞敌敛数斩断无旧时旷昼显晋晒晓暂术机杀杂权条来杨极构枪柜栏树样"
) - set("干并面只臂")  # these are ordinary Traditional characters too; do not reject on them

_JSON = re.compile(r"\{.*\}", re.S)
_DIGITS = re.compile(r"[0-9０-９]")
# A spelled-out count or measure. "一下" alone is "for a moment" (停一下), not a count, and is left alone.
# "下一組" and "下一次" (the next set, next time) are not counts.
_COUNTED = re.compile(r"[二兩三四五六七八九十百][一二兩三四五六七八九十百]*\s*下|(?<!下)[一二兩三四五六七八九十百]+\s*(?:次|秒|度|分|公分|遍|回|組)|下[二兩三四五六七八九十百]+\s*(?:次|組)")
_LATIN = re.compile(r"[A-Za-z]")


@dataclass(frozen=True)
class Advice:
    """One reminder that passed the check, or the fixed sentence used in its place."""
    source: str  # "vlm" | "rule"
    issue: str
    text: str


@dataclass(frozen=True)
class Verdict:
    advice: Advice | None
    # Why nothing from the model is being said, for the record and for tuning. Never shown to an elder.
    rejected: str | None = None
    # What the model answered when it did not ask for anything: "none" or "unsure".
    model_view: str | None = None


def coaching(exercise_id: str) -> list[dict]:
    ex = exercises().get(exercise_id)
    return list(ex.get("coaching", [])) if ex else []


def correction_ids(exercise_id: str) -> list[str]:
    """The coaching points a reminder may be about: the corrections, not the plain steps."""
    return [c["id"] for c in coaching(exercise_id) if c["id"] not in ("start", "move", "hold", "return")]


def fixed_sentence(exercise_id: str, issue: str | None) -> str | None:
    for c in coaching(exercise_id):
        if c["id"] == issue:
            return c["text"]
    return None


SYSTEM = (
    "你是復健訓練站的動作教練助手。你會看到一張長者坐在鏡頭前做動作的畫面，以及系統量到的數據。"
    "你只做一件事：判斷長者此刻的姿勢有沒有「可以提醒的重點」裡的問題，如果有，用一句話告訴他該怎麼做。\n"
    "規則：\n"
    "1. 只能依據「可以提醒的重點」提醒，不能要求清單以外的事。\n"
    "2. 不可以提到疼痛、受傷、疾病、藥物、治療、次數、角度、秒數、強度，也不可以要求用力、加快、多做或站起來。\n"
    "3. 左邊或右邊以系統數據為準，不要自己從畫面判斷左右。\n"
    "4. 姿勢沒有問題時，issue 填 \"none\"；看不清楚或沒有把握時，issue 填 \"unsure\"。這兩種情況 advice 填空字串。\n"
    "5. advice 用臺灣的繁體中文，口語、溫和，只有一句，最多 20 個字，直接說該怎麼做，不要用數字。\n"
    "只輸出一個 JSON 物件，不要其他文字：{\"issue\": \"代號\", \"advice\": \"一句話\"}"
)

_STEP_WORDS = {"start": "還沒開始動", "more": "正在做動作，還沒到目標", "hold": "已經到目標，正在停住", "back": "正在回到起始姿勢"}


def build_user_text(exercise_id: str, facts: dict) -> str:
    """The exercise, its coaching points, and what the rules measured, as the model is told them."""
    ex = exercises()[exercise_id]
    points = coaching(exercise_id)
    by_id = {c["id"]: c["text"] for c in points}
    lines = [
        f"動作：{ex['spokenName']}",
        f"起始姿勢：{by_id.get('start', '')}",
        f"動作步驟：{by_id.get('move', '')}{by_id.get('hold', '')}{by_id.get('return', '')}",
        "可以提醒的重點（issue 只能填這些代號，或 none、unsure）：",
    ]
    for cid in correction_ids(exercise_id):
        lines.append(f"- {cid}：{by_id[cid]}")
    step = _STEP_WORDS.get(str(facts.get("step")), "正在做動作")
    measured = [f"現在的階段：{step}"]
    sides = facts.get("sides") or {}
    words = {"left": "左邊", "right": "右邊"}
    for side in ("left", "right"):
        value = sides.get(side)
        if isinstance(value, (int, float)):
            # Said in words, not figures: the model is not to repeat a number to the person.
            p = float(value)
            level = "已經到目標" if p >= 1 else "快到目標" if p >= 0.8 else "大約到一半" if p >= 0.4 else "才剛開始"
            measured.append(f"{words[side]}{level}")
    if facts.get("lagging") in words:
        measured.append(f"{words[facts['lagging']]}比另一邊落後")
    cue = facts.get("ruleCue")
    measured.append(f"骨架規則目前偵測到的問題：{cue}" if cue else "骨架規則目前沒有偵測到問題")
    lines.append("系統數據：" + "；".join(measured) + "。")
    return "\n".join(lines)


def check(exercise_id: str, raw: str, facts: dict) -> Verdict:
    """Decides what, if anything, may be said. `raw` is the model's reply, untrusted."""
    rule_cue = facts.get("ruleCue")
    fallback = _fallback(exercise_id, rule_cue)
    m = _JSON.search(raw or "")
    try:
        parsed = json.loads(m.group(0)) if m else None
    except ValueError:
        parsed = None
    if not isinstance(parsed, dict):
        return Verdict(fallback, rejected="notJson")
    issue = parsed.get("issue")
    text = parsed.get("advice")
    if issue in (NO_PROBLEM, CANNOT_TELL):
        # The model asks for nothing. The rules keep their own say through the usual channel.
        return Verdict(None, model_view=str(issue))
    if not isinstance(issue, str) or issue not in correction_ids(exercise_id):
        return Verdict(fallback, rejected="unknownIssue")
    if not isinstance(text, str):
        return Verdict(fallback, rejected="noAdvice")
    if issue == "amplitude" and _at_target(exercise_id, facts):
        # "A little higher" to someone who has reached the range the therapist set would be the model
        # raising the prescription. The measurement decides, not the picture.
        return Verdict(fallback if rule_cue != "amplitude" else None, rejected="alreadyAtTarget")
    text = _tidy(text)
    reason = _refuse(exercise_id, text)
    if reason:
        return Verdict(fallback, rejected=reason)
    return Verdict(Advice("vlm", issue, text))


def _at_target(exercise_id: str, facts: dict) -> bool:
    """Whether the rules measured the movement at its target. Unknown counts as "at target": the model gets no benefit of the doubt."""
    values = [float(v) for v in (facts.get("sides") or {}).values() if isinstance(v, (int, float))]
    if not values:
        return True
    together = exercises()[exercise_id].get("laterality") == "bilateral"
    return (min(values) if together else max(values)) >= 0.95


def _fallback(exercise_id: str, rule_cue: str | None) -> Advice | None:
    sentence = fixed_sentence(exercise_id, rule_cue)
    return Advice("rule", rule_cue, sentence) if rule_cue and sentence else None


def _tidy(text: str) -> str:
    text = text.strip().strip("「」\"'“”")
    text = re.sub(r"\s+", "", text)
    if text and text[-1] not in "。！？":
        text += "。"
    return text


def _refuse(exercise_id: str, text: str) -> str | None:
    """The reason a sentence may not be said, or None when it may."""
    bare = re.sub(r"[，。！？、：；\s]", "", text)
    if len(bare) < MIN_CHARS:
        return "tooShort"
    if len(bare) > MAX_CHARS:
        return "tooLong"
    if text.count("。") + text.count("！") + text.count("？") > 1:
        return "moreThanOneSentence"
    if _DIGITS.search(text) or _COUNTED.search(text):
        return "number"
    if _LATIN.search(text):
        return "notChinese"
    if any(ch in SIMPLIFIED_ONLY for ch in text):
        return "simplified"
    approved = "".join(c["text"] for c in coaching(exercise_id))
    for word in BANNED:
        if word in text and word not in approved:
            return f"banned:{word}"
    rest = text
    for part in BODY_PARTS:
        if part in rest:
            names = next((group for group in SAME_PART if part in group), {part})
            if part not in ALWAYS_ALLOWED_PARTS and not any(name in approved for name in names):
                return f"bodyPart:{part}"
            rest = rest.replace(part, "＿")
    return None
