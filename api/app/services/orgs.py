"""Organisation-level settings: tunable parameters, feature switches, and the demonstration-mode lock."""
import uuid
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..catalog import FEATURES, default_params, param_defs
from ..models import FeatureFlag, Org, ParamOverride, ParamSignoff


def effective_params(db: Session, org_id: uuid.UUID) -> dict[str, float]:
    params = default_params()
    defs = param_defs()
    for o in db.scalars(select(ParamOverride).where(ParamOverride.org_id == org_id)):
        d = defs.get(o.key)
        if d:
            params[o.key] = min(d["max"], max(d["min"], o.value))
    return params


def features(db: Session, org_id: uuid.UUID) -> dict[str, bool]:
    out = {k: v["default"] for k, v in FEATURES.items()}
    for f in db.scalars(select(FeatureFlag).where(FeatureFlag.org_id == org_id)):
        if f.key in out and FEATURES[f.key].get("built", True):
            out[f.key] = f.enabled
    return out


def current_signoff(db: Session, org_id: uuid.UUID) -> ParamSignoff | None:
    return db.scalar(
        select(ParamSignoff).where(ParamSignoff.org_id == org_id, ParamSignoff.superseded_at.is_(None))
        .order_by(ParamSignoff.signed_at.desc())
    )


def invalidate_signoff(db: Session, org: Org) -> None:
    """A clinical value or an elder-facing switch changed: the signature no longer covers what is running."""
    s = current_signoff(db, org.id)
    if s:
        s.superseded_at = datetime.now(timezone.utc)
    org.demo_mode = True
