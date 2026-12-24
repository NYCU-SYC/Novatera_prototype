"""Who is calling, and what they may do.

Three kinds of caller, each with its own credential:
  - staff users (admin, therapist, staff) with a signed access token;
  - stations with a device token;
  - family devices with a device token tied to one elder.
Every dependency returns a context carrying the organisation id, and routers
filter by it on every query.
"""
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Depends, Header, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .models import AuditLog, Client, FamilyDevice, FamilyLink, Org, Station, User
from .security import read_access_token, token_hash

ROLE_RANK = {"staff": 1, "therapist": 2, "admin": 3}


@dataclass
class UserCtx:
    user: User
    org: Org

    @property
    def is_therapist(self) -> bool:
        return self.user.role == "therapist"

    @property
    def is_admin(self) -> bool:
        return self.user.role == "admin"


@dataclass
class StationCtx:
    station: Station
    org: Org


@dataclass
class FamilyCtx:
    link: FamilyLink
    device: FamilyDevice
    client: Client


def _bearer(authorization: str | None) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "需要登入")
    return authorization[7:].strip()


def token_still_good(user: User, payload: dict) -> bool:
    """A sign-in from before the password last changed no longer counts."""
    if user.password_changed_at is None:
        return True
    issued = payload.get("iat")
    return isinstance(issued, (int, float)) and issued >= int(user.password_changed_at.timestamp())


def signed_in_user(authorization: str | None = Header(default=None), db: Session = Depends(get_db)) -> UserCtx:
    """Whoever holds a valid sign-in, including someone who still has to choose their own password.

    Only the account's own endpoints use this directly (who am I, change my password).
    """
    payload = read_access_token(_bearer(authorization))
    if not payload:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "登入已過期，請重新登入")
    try:
        user = db.get(User, uuid.UUID(str(payload.get("sub"))))
    except ValueError:
        user = None
    if not user or not user.active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "帳號無法使用")
    if not token_still_good(user, payload):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "密碼已經變更，請重新登入")
    org = db.get(Org, user.org_id)
    assert org is not None
    return UserCtx(user=user, org=org)


def current_user(ctx: UserCtx = Depends(signed_in_user)) -> UserCtx:
    """A signed-in member of staff who may use the system: everything except the account's own endpoints."""
    if ctx.user.must_change_password:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "請先設定自己的密碼")
    return ctx


def require(*roles: str):
    """Dependency factory: the caller must hold one of the given roles.

    The manager (admin) is not a superuser: clinical records belong to therapists, and an
    endpoint that the manager may use says so by naming "admin".
    """

    def dep(ctx: UserCtx = Depends(current_user)) -> UserCtx:
        if ctx.user.role not in roles:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "您的帳號沒有這項權限")
        return ctx

    dep.roles = frozenset(roles)  # type: ignore[attr-defined]  # read by the permission tests
    return dep


def current_station(authorization: str | None = Header(default=None), db: Session = Depends(get_db)) -> StationCtx:
    station = db.scalar(select(Station).where(Station.token_hash == token_hash(_bearer(authorization))))
    if not station:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "這台訓練站還沒有配對")
    station.last_seen_at = datetime.now(timezone.utc)
    org = db.get(Org, station.org_id)
    assert org is not None
    return StationCtx(station=station, org=org)


def current_family(authorization: str | None = Header(default=None), db: Session = Depends(get_db)) -> FamilyCtx:
    device = db.scalar(select(FamilyDevice).where(FamilyDevice.token_hash == token_hash(_bearer(authorization))))
    now = datetime.now(timezone.utc)
    if not device or device.remembered_until < now:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "需要重新輸入開通碼")
    link = db.get(FamilyLink, device.link_id)
    if not link or link.revoked_at is not None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "這個連結已經停用")
    client = db.get(Client, link.client_id)
    if not client or not client.active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "這個連結已經停用")
    device.last_seen_at = now
    return FamilyCtx(link=link, device=device, client=client)


def audit(db: Session, *, org_id: uuid.UUID | None, actor_type: str, actor_id: str | None, action: str,
          entity: str | None = None, entity_id: str | None = None, detail: dict | None = None) -> None:
    db.add(AuditLog(org_id=org_id, actor_type=actor_type, actor_id=actor_id, action=action, entity=entity,
                    entity_id=entity_id, detail=detail or {}))


def audit_user(db: Session, ctx: UserCtx, action: str, entity: str | None = None, entity_id: object = None,
               detail: dict | None = None) -> None:
    audit(db, org_id=ctx.org.id, actor_type="user", actor_id=str(ctx.user.id), action=action, entity=entity,
          entity_id=str(entity_id) if entity_id is not None else None, detail=detail)


def get_client(db: Session, org_id: uuid.UUID, client_id: uuid.UUID) -> Client:
    client = db.get(Client, client_id)
    if not client or client.org_id != org_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "找不到這位個案")
    return client
