"""Signing in, and the account's own password."""
import logging
import time
from collections import defaultdict
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import UserCtx, audit, audit_user, signed_in_user
from ..models import Org, User
from ..schemas import Camel
from ..security import hash_password, make_access_token, password_problem, verify_nobody, verify_password

router = APIRouter(prefix="/auth", tags=["auth"])
log = logging.getLogger("novatera.auth")

# Brakes on password guessing, kept in this process's memory (the API runs as one process).
#  - five failures for one address lock that address for a minute;
#  - thirty failures from one network address in five minutes stop that address trying anything,
#    whichever accounts it tries.
_failures: dict[str, list[float]] = defaultdict(list)
_failures_by_ip: dict[str, list[float]] = defaultdict(list)
LOCK_AFTER = 5
LOCK_SECONDS = 60
IP_LOCK_AFTER = 30
IP_WINDOW_SECONDS = 300
_MAX_TRACKED = 10_000


class LoginIn(Camel):
    email: str
    password: str


def user_out(user: User, org: Org) -> dict:
    return {
        "id": str(user.id),
        "name": user.display_name,
        "email": user.email,
        "role": user.role,
        "mustChangePassword": user.must_change_password,
        "org": {"id": str(org.id), "name": org.name, "demoMode": org.demo_mode},
    }


def _recent(book: dict[str, list[float]], key: str, window: float, now: float) -> list[float]:
    kept = [t for t in book.get(key, ()) if now - t < window]
    if kept:
        book[key] = kept
    else:
        book.pop(key, None)
    return kept


def _note_failure(book: dict[str, list[float]], key: str, now: float) -> None:
    if len(book) > _MAX_TRACKED:  # a flood of made-up addresses must not grow this without end
        book.clear()
    book[key].append(now)


@router.post("/login")
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)) -> dict:
    email = body.email.strip().lower()[:200]
    ip = request.client.host if request.client else "unknown"
    now = time.monotonic()
    if len(_recent(_failures_by_ip, ip, IP_WINDOW_SECONDS, now)) >= IP_LOCK_AFTER:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "嘗試太多次，請五分鐘後再試")
    if len(_recent(_failures, email, LOCK_SECONDS, now)) >= LOCK_AFTER:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "嘗試太多次，請一分鐘後再試")
    user = db.scalar(select(User).where(User.email == email))
    if user is None:
        verify_nobody(body.password[:200])
        good = False
    else:
        good = verify_password(body.password[:200], user.password_hash) and user.active
    if not good:
        _note_failure(_failures, email, now)
        _note_failure(_failures_by_ip, ip, now)
        if user is not None:
            # The manager can see failed sign-ins to a real account. The password tried is never recorded.
            audit(db, org_id=user.org_id, actor_type="user", actor_id=str(user.id), action="login.failed")
            db.commit()
        log.warning("failed sign-in from %s", ip)
        # One message for every cause: it does not say whether the address has an account.
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "帳號或密碼不對")
    assert user is not None
    _failures.pop(email, None)
    org = db.get(Org, user.org_id)
    assert org is not None
    audit(db, org_id=org.id, actor_type="user", actor_id=str(user.id), action="login")
    return {"token": make_access_token(str(user.id), str(org.id), user.role), "user": user_out(user, org)}


@router.get("/me")
def me(ctx: UserCtx = Depends(signed_in_user)) -> dict:
    return user_out(ctx.user, ctx.org)


class PasswordIn(Camel):
    current_password: str
    new_password: str


@router.post("/password")
def change_password(body: PasswordIn, ctx: UserCtx = Depends(signed_in_user), db: Session = Depends(get_db)) -> dict:
    """The signed-in person chooses a new password. Every other sign-in of theirs stops working."""
    user = ctx.user
    key = f"pw:{user.id}"
    now = time.monotonic()
    if len(_recent(_failures, key, LOCK_SECONDS, now)) >= LOCK_AFTER:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "嘗試太多次，請一分鐘後再試")
    if not verify_password(body.current_password[:200], user.password_hash):
        _note_failure(_failures, key, now)
        raise HTTPException(status.HTTP_403_FORBIDDEN, "目前的密碼不對")
    problem = password_problem(body.new_password, email=user.email, name=user.display_name)
    if problem:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problem)
    if verify_password(body.new_password, user.password_hash):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "新密碼不能和目前的一樣")
    user.password_hash = hash_password(body.new_password)
    # Whole seconds: the sign-in issued just below carries a whole-second time and must still count.
    user.password_changed_at = datetime.now(timezone.utc).replace(microsecond=0)
    user.must_change_password = False
    _failures.pop(key, None)
    audit_user(db, ctx, "user.password.change", "user", user.id)
    return {"token": make_access_token(str(user.id), str(ctx.org.id), user.role), "user": user_out(user, ctx.org)}
