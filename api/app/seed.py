"""Creates the demonstration organisation: made-up people, plans and five weeks of made-up history.

Run once on an empty database:  python -m app.seed
It never touches a database that already has an organisation. Passwords and
codes are generated at run time and printed once; none are written in code.
"""
from __future__ import annotations

import os
import random
import secrets
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from .catalog import PLAN_TEMPLATES
from .db import session_factory
from .demo import make_record
from .models import Alert, Client, FamilyLink, FamilyNotice, Org, Plan, Station, User
from .security import hash_password, new_code, token_hash
from .services.plans import order_items
from .services.reports import ensure_report
from .services.sessions import ingest

PEOPLE = [
    # name, address, template, start level, weekly gain, compensation start, note for staff, life goal
    ("王大明（示範）", "王伯伯", "reach-and-lift", 0.86, 0.035, 0.30, "右肩不要舉過頭", "自己拿櫃子上的碗"),
    ("陳美玉（示範）", "陳奶奶", "upper-basic", 0.95, 0.02, 0.18, None, "自己梳頭"),
    ("林文雄（示範）", "林伯伯", "upper-basic", 0.80, 0.0, 0.22, "聽力較差，請站在左邊說話", "自己穿上外套"),
    ("吳秀蘭（示範）", "吳奶奶", "trunk-and-legs", 0.92, 0.015, 0.12, None, "自己從椅子站起來"),
    ("張正義（示範）", "張爺爺", "trunk-and-legs", 0.9, 0.01, 0.15, "使用四腳拐，起身時請在旁邊", "自己走到門口拿報紙"),
]


def run() -> None:
    with session_factory()() as db:
        if db.scalar(select(Org.id).limit(1)):
            print("資料庫裡已經有機構資料，沒有做任何變更。")
            return
        password = os.environ.get("NOVATERA_SEED_PASSWORD") or secrets.token_urlsafe(9)
        org = Org(name="日光日照中心（示範）", phone="02-0000-0000", demo_mode=True)
        db.add(org)
        db.flush()
        users = {}
        for role, email, name in (("admin", "admin@demo.novatera.test", "周主任"), ("therapist", "ot@demo.novatera.test", "李治療師"),
                                  ("staff", "staff@demo.novatera.test", "小芳")):
            users[role] = User(org_id=org.id, email=email, display_name=name, role=role, password_hash=hash_password(password))
            db.add(users[role])
        db.flush()
        codes = []
        for i in (1, 2, 3):
            code = new_code(6)
            db.add(Station(org_id=org.id, name=f"{i} 號站", pair_code_hash=token_hash(code),
                           pair_code_expires_at=datetime.now(timezone.utc) + timedelta(days=7)))
            codes.append((f"{i} 號站", code))

        rng = random.Random(20261224)
        now = datetime.now().astimezone()
        monday = (now - timedelta(days=now.weekday())).replace(hour=10, minute=0, second=0, microsecond=0)
        first: Client | None = None
        for idx, (name, address, template, level, gain, comp, note, goal) in enumerate(PEOPLE):
            c = Client(org_id=org.id, full_name=name, address_as=address, birth_year=1940 + idx * 2, staff_note=note, life_goal=goal,
                       seat=f"A{idx + 1}", demo=True, needs_onboarding=False, consent_at=now - timedelta(days=40), consent_by="本人（示範）",
                       consent_family={"attendance": True, "progress": True, "events": True, "advice": True}, created_by=users["therapist"].id,
                       affected_side="right" if idx == 0 else "none")
            db.add(c)
            db.flush()
            first = first or c
            items = order_items([{**i, "target": {}} for i in PLAN_TEMPLATES[template]["items"]])
            plan = Plan(client_id=c.id, version=1, status="published", template=template, items=items, max_minutes=15, auto_adjust_reps=2,
                        created_by=users["therapist"].id, published_by=users["therapist"].id, published_at=now - timedelta(days=38),
                        reviewed_at=now - timedelta(days=6))
            db.add(plan)
            db.flush()
            for week in range(5, -1, -1):
                for day in (0, 2, 4):
                    if rng.random() < (0.45 if idx == 3 and week <= 1 else 0.12):
                        continue  # a missed day
                    when = monday - timedelta(weeks=week) + timedelta(days=day, minutes=rng.randint(0, 90) + idx * 7)
                    if when.date() >= now.date():
                        continue  # today and later are left empty, so sessions can be started
                    outcomes = {}
                    pain = "none"
                    if idx == 2 and week == 1 and day == 2:
                        outcomes = {items[1]["exerciseId"]: "skipped:pain"}
                    record = make_record(client_id=c.id, plan_id=plan.id, plan_version=1, items=items, started_at=when, rng=rng,
                                         level=level + gain * (5 - week), comp_rate=max(0.04, comp - 0.04 * (5 - week)), unverified_rate=0.02,
                                         fatigue=rng.choice(["none", "some", "some"]), pain=pain, outcomes=outcomes,
                                         end_reason="completed")
                    session, _ = ingest(db, org_id=org.id, station_id=None, client=c, record=record)
                    ensure_report(db, c, session)
                    if outcomes:
                        db.add(Alert(org_id=org.id, client_id=c.id, level="red", code="pain", text="按了「會痛」，訓練已暫停", raised_at=when + timedelta(minutes=6),
                                     acknowledged_by=users["staff"].id, acknowledged_at=when + timedelta(minutes=6, seconds=25),
                                     resolved_by=users["staff"].id, resolved_at=when + timedelta(minutes=8), resolution="換動作繼續", note="右肩", demo=True))

        assert first is not None
        link = FamilyLink(org_id=org.id, client_id=first.id, contact_name="王小華（示範）", relation="女兒", created_by=users["therapist"].id)
        family_code = new_code(8)
        link.code_hash = token_hash(family_code)
        link.code_expires_at = datetime.now(timezone.utc) + timedelta(days=7)
        db.add(link)
        db.add(FamilyNotice(org_id=org.id, client_id=first.id, kind="advice", title="在家可以做的事", status="confirmed",
                            body={"items": ["拿高處的東西時，先用左手扶穩", "每天飯後坐著做雙手前舉 10 下", "右肩會痛就先停，隔天告訴工作人員"], "author": "李治療師"},
                            created_by=users["therapist"].id, confirmed_by=users["therapist"].id, confirmed_at=datetime.now(timezone.utc) - timedelta(days=4)))
        db.commit()

    print("已建立示範機構「日光日照中心（示範）」。所有個案與紀錄都是虛構的示範資料。\n")
    print(f"  登入密碼（三個帳號相同，只顯示這一次）：{password}")
    print("  治療師   ot@demo.novatera.test")
    print("  現場人員 staff@demo.novatera.test")
    print("  機構主管 admin@demo.novatera.test\n")
    for name, code in codes:
        print(f"  {name} 配對碼：{code}（7 天內有效）")
    print(f"\n  家屬開通碼（王伯伯的家屬）：{family_code}（7 天內有效）")


if __name__ == "__main__":
    run()
