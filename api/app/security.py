"""Passwords, signed tokens and one-time codes.

Staff sign in with a password and get a short-lived signed token. Stations
and family devices hold a long random token; only its hash is stored, so a
copy of the database does not let anyone sign in as them.
"""
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

from .config import get_settings

_hasher = PasswordHasher()
ALGORITHM = "HS256"


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, hashed: str) -> bool:
    try:
        return _hasher.verify(hashed, password)
    except (VerifyMismatchError, Exception):
        return False


# Checked when the address has no account, so that "no such account" takes as long as "wrong password"
# and the time a sign-in takes does not tell a stranger which addresses exist.
_NOBODY = _hasher.hash(secrets.token_urlsafe(16))


def verify_nobody(password: str) -> None:
    verify_password(password, _NOBODY)


MIN_PASSWORD_LENGTH = 10
# The handful everyone tries first. A length rule is the main defence; this only removes the obvious.
_TOO_COMMON = {"1234567890", "0123456789", "password123", "qwertyuiop", "1q2w3e4r5t", "abcdefghij", "novatera123", "a123456789", "1111111111", "0000000000"}


def password_problem(password: str, *, email: str = "", name: str = "") -> str | None:
    """Why a new password cannot be used, in words for the person; None when it can."""
    if len(password) < MIN_PASSWORD_LENGTH:
        return f"密碼至少 {MIN_PASSWORD_LENGTH} 個字元"
    if len(password) > 200:
        return "密碼太長了"
    low = password.lower()
    if low in _TOO_COMMON or len(set(password)) < 4:
        return "這個密碼太容易被猜到，請換一個"
    local = email.split("@")[0].lower()
    if (local and len(local) >= 4 and local in low) or (name and len(name) >= 2 and name.lower() in low):
        return "密碼不要包含自己的帳號或姓名"
    return None


def new_temporary_password() -> str:
    """A one-time password read out or shown once by the manager: three groups, easy to copy by hand."""
    return "-".join(new_code(4) for _ in range(3))


def make_access_token(user_id: str, org_id: str, role: str) -> str:
    s = get_settings()
    now = datetime.now(timezone.utc)
    payload = {"sub": user_id, "org": org_id, "role": role, "iat": now, "exp": now + timedelta(minutes=s.access_token_minutes)}
    return jwt.encode(payload, s.secret_key, algorithm=ALGORITHM)


def read_access_token(token: str) -> dict | None:
    try:
        return jwt.decode(token, get_settings().secret_key, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        return None


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# No 0/O or 1/I/L: these codes are read off a slip of paper and typed on a phone.
_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def new_code(length: int = 8) -> str:
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(length))


def normalise_code(code: str) -> str:
    return "".join(ch for ch in code.upper() if ch.isalnum())
