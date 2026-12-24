import time
from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import UserCtx, audit, current_user
from ..models import Org, User
from ..schemas import Camel
from ..security import make_access_token, verify_password

router = APIRouter(prefix="/auth", tags=["auth"])

# A small brake on password guessing: five failures locks the address for a minute.
_failures: dict[str, list[float]] = defaultdict(list)
LOCK_AFTER = 5
LOCK_SECONDS = 60


class LoginIn(Camel):
    email: str
    password: str


def user_out(user: User, org: Org) -> dict:
    return {
        "id": str(user.id),
        "name": user.display_name,
        "email": user.email,
        "role": user.role,
        "org": {"id": str(org.id), "name": org.name, "demoMode": org.demo_mode},
    }


@router.post("/login")
def login(body: LoginIn, db: Session = Depends(get_db)) -> dict:
    email = body.email.strip().lower()
    now = time.monotonic()
    recent = [t for t in _failures[email] if now - t < LOCK_SECONDS]
    _failures[email] = recent
    if len(recent) >= LOCK_AFTER:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "嘗試太多次，請一分鐘後再試")
    user = db.scalar(select(User).where(User.email == email))
    if not user or not user.active or not verify_password(body.password, user.password_hash):
        _failures[email].append(now)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "帳號或密碼不對")
    _failures.pop(email, None)
    org = db.get(Org, user.org_id)
    assert org is not None
    audit(db, org_id=org.id, actor_type="user", actor_id=str(user.id), action="login")
    return {"token": make_access_token(str(user.id), str(org.id), user.role), "user": user_out(user, org)}


@router.get("/me")
def me(ctx: UserCtx = Depends(current_user)) -> dict:
    return user_out(ctx.user, ctx.org)
