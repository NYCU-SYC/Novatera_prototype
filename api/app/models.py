"""Database schema.

Every row that belongs to an organisation carries `org_id`, and every query
in the routers filters on it: one organisation can never see another's
people. Records made on demonstration data carry `demo = True` and never mix
with real ones in any list, chart or export.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, timezone

from sqlalchemy import (
    Boolean,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def now() -> datetime:
    return datetime.now(timezone.utc)


def pk() -> Mapped[uuid.UUID]:
    return mapped_column(Uuid, primary_key=True, default=uuid.uuid4)


Ts = DateTime(timezone=True)


class Org(Base):
    __tablename__ = "orgs"
    id: Mapped[uuid.UUID] = pk()
    name: Mapped[str] = mapped_column(String(120))
    # The number family members are given to call.
    phone: Mapped[str | None] = mapped_column(String(30))
    # True until an occupational therapist has signed off the clinical parameters.
    # While true, only demonstration clients can exist and every screen says so.
    demo_mode: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)


class User(Base):
    """Staff accounts. Roles: admin (the institution's manager), therapist, staff (care workers)."""

    __tablename__ = "users"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    email: Mapped[str] = mapped_column(String(200), unique=True)
    display_name: Mapped[str] = mapped_column(String(80))
    role: Mapped[str] = mapped_column(String(20))
    password_hash: Mapped[str] = mapped_column(String(200))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)
    # When the password last changed. A sign-in from before that moment stops working.
    password_changed_at: Mapped[datetime | None] = mapped_column(Ts, nullable=True)
    # Set when someone else chose the password (a new account, a reset): the person must choose their own
    # before the account can do anything else.
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False, server_default=text("false"))


class Station(Base):
    __tablename__ = "stations"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    name: Mapped[str] = mapped_column(String(60))
    # A station signs in with a token issued when it is paired; only its hash is kept.
    token_hash: Mapped[str | None] = mapped_column(String(64), unique=True)
    pair_code_hash: Mapped[str | None] = mapped_column(String(64))
    pair_code_expires_at: Mapped[datetime | None] = mapped_column(Ts)
    distance: Mapped[str] = mapped_column(String(10), default="far")
    buttons: Mapped[str] = mapped_column(String(10), default="one")
    gesture_stop: Mapped[bool] = mapped_column(Boolean, default=False)
    voice_keyword: Mapped[bool] = mapped_column(Boolean, default=False)
    last_seen_at: Mapped[datetime | None] = mapped_column(Ts)
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)


class Client(Base):
    """An elder. Holds what the station needs to address and accommodate the person, and the consent record."""

    __tablename__ = "clients"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    full_name: Mapped[str] = mapped_column(String(80))
    address_as: Mapped[str] = mapped_column(String(40))
    birth_year: Mapped[int | None] = mapped_column(Integer)
    photo: Mapped[bytes | None] = mapped_column(LargeBinary)
    photo_type: Mapped[str | None] = mapped_column(String(40))
    language: Mapped[str] = mapped_column(String(8), default="zh")
    speech_rate: Mapped[str] = mapped_column(String(10), default="normal")
    volume: Mapped[float] = mapped_column(Float, default=0.8)
    caption_size: Mapped[str] = mapped_column(String(10), default="large")
    high_contrast: Mapped[bool] = mapped_column(Boolean, default=False)
    mirror: Mapped[bool] = mapped_column(Boolean, default=True)
    music_era: Mapped[str | None] = mapped_column(String(40))
    # Set by a therapist only.
    affected_side: Mapped[str] = mapped_column(String(8), default="none")
    cue_frequency: Mapped[str] = mapped_column(String(10), default="standard")
    raise_level: Mapped[str] = mapped_column(String(10), default="shoulder")
    sentence_length: Mapped[str] = mapped_column(String(10), default="standard")
    prompt_wait_ms: Mapped[int] = mapped_column(Integer, default=6000)
    life_goal: Mapped[str | None] = mapped_column(String(60))
    aids: Mapped[str | None] = mapped_column(String(120))
    # Hearing and vision notes, e.g. "right ear weaker". Shown to staff so they stand on the better side.
    sensory_note: Mapped[str | None] = mapped_column(String(120))
    # Cleared by a therapist for standing exercises. Without it every plan is seated only.
    standing_permit: Mapped[bool] = mapped_column(Boolean, default=False)
    weekly_goal: Mapped[int] = mapped_column(Integer, default=3)
    # Contraindications and precautions: therapists only.
    precautions: Mapped[str | None] = mapped_column(Text)
    staff_note: Mapped[str | None] = mapped_column(String(120))
    needs_onboarding: Mapped[bool] = mapped_column(Boolean, default=True)
    consent_at: Mapped[datetime | None] = mapped_column(Ts)
    consent_by: Mapped[str | None] = mapped_column(String(80))
    # What the person agreed may be shared with family: {"attendance": bool, "progress": bool, "events": bool, "advice": bool}
    consent_family: Mapped[dict] = mapped_column(JSONB, default=dict)
    # Exercises the therapist chose not to show in the family's long-term view.
    family_hidden_exercises: Mapped[list] = mapped_column(JSONB, default=list)
    seat: Mapped[str | None] = mapped_column(String(20))
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    demo: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))

    plans: Mapped[list[Plan]] = relationship(back_populates="client", order_by="Plan.version")


class TherapistNote(Base):
    """Notes only therapists can read."""

    __tablename__ = "therapist_notes"
    id: Mapped[uuid.UUID] = pk()
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    author_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)


class Plan(Base):
    """A training plan. Publishing creates a new version; old versions are kept so old sessions stay explainable."""

    __tablename__ = "plans"
    __table_args__ = (UniqueConstraint("client_id", "version"),)
    id: Mapped[uuid.UUID] = pk()
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(12), default="draft")  # draft | published | archived
    template: Mapped[str | None] = mapped_column(String(40))
    # [{exerciseId, reps, sets, side, target: {left?, right?}, safeMax?: {left?, right?}}]
    items: Mapped[list] = mapped_column(JSONB, default=list)
    standing_permit: Mapped[bool] = mapped_column(Boolean, default=False)
    max_minutes: Mapped[int] = mapped_column(Integer, default=15)
    # How far the system may move the rep count by itself, up or down, before it must ask the therapist.
    auto_adjust_reps: Mapped[int] = mapped_column(Integer, default=2)
    # Values outside the suggested range that the therapist confirmed on publishing, kept for the record.
    confirmed_warnings: Mapped[list] = mapped_column(JSONB, default=list)
    note: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)
    published_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    published_at: Mapped[datetime | None] = mapped_column(Ts)
    reviewed_at: Mapped[datetime | None] = mapped_column(Ts)

    client: Mapped[Client] = relationship(back_populates="plans")


class TrainingSession(Base):
    """One session as the station recorded it. The full record is kept as sent; a few columns are lifted out for queries."""

    __tablename__ = "sessions"
    __table_args__ = (Index("ix_sessions_client_started", "client_id", "started_at"),)
    # The id is made on the station, so a session saved offline is the same row when it syncs.
    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"))
    plan_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("plans.id"))
    plan_version: Mapped[int] = mapped_column(Integer, default=0)
    station_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("stations.id"))
    started_at: Mapped[datetime] = mapped_column(Ts)
    ended_at: Mapped[datetime] = mapped_column(Ts)
    end_reason: Mapped[str] = mapped_column(String(40))
    wellbeing: Mapped[str] = mapped_column(String(12), default="notAsked")
    pain: Mapped[str] = mapped_column(String(12), default="notAsked")
    fatigue: Mapped[str] = mapped_column(String(12), default="notAsked")
    shortened: Mapped[bool] = mapped_column(Boolean, default=False)
    active_minutes: Mapped[float] = mapped_column(Float, default=0)
    reps_verified: Mapped[int] = mapped_column(Integer, default=0)
    reps_led: Mapped[int] = mapped_column(Integer, default=0)
    exercises_done: Mapped[int] = mapped_column(Integer, default=0)
    follow_along: Mapped[bool] = mapped_column(Boolean, default=False)
    demo: Mapped[bool] = mapped_column(Boolean, default=False)
    record: Mapped[dict] = mapped_column(JSONB)
    received_at: Mapped[datetime] = mapped_column(Ts, default=now)

    exercises: Mapped[list[SessionExercise]] = relationship(back_populates="session", cascade="all, delete-orphan")


class SessionExercise(Base):
    """Per-exercise numbers lifted out of a session record, for trends and reports."""

    __tablename__ = "session_exercises"
    id: Mapped[uuid.UUID] = pk()
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"), index=True)
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    exercise_id: Mapped[str] = mapped_column(String(40), index=True)
    definition_version: Mapped[int] = mapped_column(Integer, default=1)
    outcome: Mapped[str] = mapped_column(String(30))
    sets: Mapped[int] = mapped_column(Integer, default=0)
    reps_verified: Mapped[int] = mapped_column(Integer, default=0)
    reps_unverified: Mapped[int] = mapped_column(Integer, default=0)
    reps_led: Mapped[int] = mapped_column(Integer, default=0)
    achieved: Mapped[int] = mapped_column(Integer, default=0)
    near: Mapped[int] = mapped_column(Integer, default=0)
    below: Mapped[int] = mapped_column(Integer, default=0)
    # Weaker-side peak per verified rep: median, best, and spread.
    peak_median: Mapped[float | None] = mapped_column(Float)
    peak_best: Mapped[float | None] = mapped_column(Float)
    peak_spread: Mapped[float | None] = mapped_column(Float)
    peak_left: Mapped[float | None] = mapped_column(Float)
    peak_right: Mapped[float | None] = mapped_column(Float)
    mean_rep_ms: Mapped[float | None] = mapped_column(Float)
    # {"shrug": {"yellow": 2, "red": 1}, ...} over verified reps; shadow rules kept apart under "shadow".
    compensations: Mapped[dict] = mapped_column(JSONB, default=dict)
    downgraded: Mapped[bool] = mapped_column(Boolean, default=False)
    ability_limited: Mapped[bool] = mapped_column(Boolean, default=False)
    tired: Mapped[bool] = mapped_column(Boolean, default=False)
    target: Mapped[dict] = mapped_column(JSONB, default=dict)

    session: Mapped[TrainingSession] = relationship(back_populates="exercises")


class PoseSeries(Base):
    """Skeleton keypoint coordinates for a session: positions only, never images. Deleted after the retention period."""

    __tablename__ = "pose_series"
    id: Mapped[uuid.UUID] = pk()
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"), index=True)
    hz: Mapped[float] = mapped_column(Float)
    frames: Mapped[int] = mapped_column(Integer)
    # zlib-compressed little-endian int16: per frame, a ms offset then 33 x (x, y, visibility) scaled by 10000.
    data: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)
    expires_at: Mapped[datetime] = mapped_column(Ts, index=True)


class Alert(Base):
    """Something a station asked staff to look at. Orange: come and see. Red: needed now."""

    __tablename__ = "alerts"
    __table_args__ = (Index("ix_alerts_org_open", "org_id", "resolved_at"),)
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"))
    station_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("stations.id"))
    client_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("clients.id"), index=True)
    level: Mapped[str] = mapped_column(String(8))
    code: Mapped[str] = mapped_column(String(30))
    text: Mapped[str] = mapped_column(String(200))
    raised_at: Mapped[datetime] = mapped_column(Ts, default=now)
    acknowledged_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    acknowledged_at: Mapped[datetime | None] = mapped_column(Ts)
    escalated_at: Mapped[datetime | None] = mapped_column(Ts)
    resolved_at: Mapped[datetime | None] = mapped_column(Ts)
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    resolution: Mapped[str | None] = mapped_column(String(30))
    note: Mapped[str | None] = mapped_column(String(200))
    # A therapist marks false alarms in the weekly review; they feed rule tuning.
    false_alarm: Mapped[bool] = mapped_column(Boolean, default=False)
    demo: Mapped[bool] = mapped_column(Boolean, default=False)


class AttendanceMark(Base):
    """Why someone did not train on a given day, entered by staff."""

    __tablename__ = "attendance_marks"
    __table_args__ = (UniqueConstraint("client_id", "day"),)
    id: Mapped[uuid.UUID] = pk()
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    day: Mapped[date] = mapped_column(Date)
    reason: Mapped[str] = mapped_column(String(20))
    marked_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)


class EnvCheck(Base):
    """The daily environment checklist. The first session of the day cannot start without it."""

    __tablename__ = "env_checks"
    __table_args__ = (UniqueConstraint("station_id", "day"),)
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"))
    station_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("stations.id"))
    day: Mapped[date] = mapped_column(Date)
    items: Mapped[dict] = mapped_column(JSONB, default=dict)
    checked_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    checked_at: Mapped[datetime] = mapped_column(Ts, default=now)


class Report(Base):
    """The per-session report for the therapist: numbers by rule, wording as a draft, signed by a person."""

    __tablename__ = "reports"
    id: Mapped[uuid.UUID] = pk()
    session_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("sessions.id", ondelete="CASCADE"), unique=True)
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    status: Mapped[str] = mapped_column(String(10), default="draft")  # draft | signed
    data: Mapped[dict] = mapped_column(JSONB)
    # Reasons this report needs a person to read it rather than being batch-signed.
    exceptions: Mapped[list] = mapped_column(JSONB, default=list)
    narrative: Mapped[str] = mapped_column(Text, default="")
    narrative_source: Mapped[str] = mapped_column(String(12), default="template")  # template | llm | edited
    # False when a number in the wording does not match the data; signing is blocked until fixed.
    narrative_consistent: Mapped[bool] = mapped_column(Boolean, default=True)
    narrative_issues: Mapped[list] = mapped_column(JSONB, default=list)
    signed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    signed_at: Mapped[datetime | None] = mapped_column(Ts)
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)


class FamilyLink(Base):
    """One family member's access to one elder, opened with a one-time code handed over in person."""

    __tablename__ = "family_links"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"))
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    contact_name: Mapped[str] = mapped_column(String(60))
    relation: Mapped[str | None] = mapped_column(String(30))
    code_hash: Mapped[str | None] = mapped_column(String(64), index=True)
    code_expires_at: Mapped[datetime | None] = mapped_column(Ts)
    code_attempts: Mapped[int] = mapped_column(Integer, default=0)
    activated_at: Mapped[datetime | None] = mapped_column(Ts)
    revoked_at: Mapped[datetime | None] = mapped_column(Ts)
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)


class FamilyDevice(Base):
    __tablename__ = "family_devices"
    id: Mapped[uuid.UUID] = pk()
    link_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("family_links.id", ondelete="CASCADE"), index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    remembered_until: Mapped[datetime] = mapped_column(Ts)
    last_seen_at: Mapped[datetime | None] = mapped_column(Ts)
    label: Mapped[str | None] = mapped_column(String(120))


class FamilyNotice(Base):
    """Anything shown to family: the weekly summary, an event, the therapist's advice. Nothing is visible until staff confirm it."""

    __tablename__ = "family_notices"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"))
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    kind: Mapped[str] = mapped_column(String(12))  # weekly | event | advice
    title: Mapped[str] = mapped_column(String(80))
    # weekly: {"text"}; event: {"what", "did", "you"}; advice: {"items": [up to three]}
    body: Mapped[dict] = mapped_column(JSONB, default=dict)
    week_start: Mapped[date | None] = mapped_column(Date)
    alert_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("alerts.id"))
    status: Mapped[str] = mapped_column(String(12), default="draft")  # draft | confirmed
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)
    confirmed_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    confirmed_at: Mapped[datetime | None] = mapped_column(Ts)
    read_at: Mapped[datetime | None] = mapped_column(Ts)


class ParamOverride(Base):
    __tablename__ = "param_overrides"
    __table_args__ = (UniqueConstraint("org_id", "key"),)
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    key: Mapped[str] = mapped_column(String(60))
    value: Mapped[float] = mapped_column(Float)
    updated_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    updated_at: Mapped[datetime] = mapped_column(Ts, default=now)


class ParamSignoff(Base):
    """A therapist's signature on the clinical parameters and on which unvalidated features are switched on."""

    __tablename__ = "param_signoffs"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    signed_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    signer_name: Mapped[str] = mapped_column(String(80))
    licence_no: Mapped[str | None] = mapped_column(String(40))
    signed_at: Mapped[datetime] = mapped_column(Ts, default=now)
    params: Mapped[dict] = mapped_column(JSONB)
    features: Mapped[dict] = mapped_column(JSONB)
    # Any later change to a clinical value makes the signature stale and puts the organisation back in demonstration mode.
    superseded_at: Mapped[datetime | None] = mapped_column(Ts)


class FeatureFlag(Base):
    __tablename__ = "feature_flags"
    __table_args__ = (UniqueConstraint("org_id", "key"),)
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    key: Mapped[str] = mapped_column(String(40))
    enabled: Mapped[bool] = mapped_column(Boolean)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    updated_at: Mapped[datetime] = mapped_column(Ts, default=now)


class ExerciseSetting(Base):
    """Per-organisation switch and note for an exercise in the library."""

    __tablename__ = "exercise_settings"
    __table_args__ = (UniqueConstraint("org_id", "exercise_id"),)
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    exercise_id: Mapped[str] = mapped_column(String(40))
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    note: Mapped[str | None] = mapped_column(String(200))


class TherapistTodo(Base):
    """Things routed to a therapist: a medical question from the coach, a suggestion to lower a target, a stale plan."""

    __tablename__ = "therapist_todos"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    kind: Mapped[str] = mapped_column(String(30))
    text: Mapped[str] = mapped_column(String(300))
    session_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("sessions.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)
    done_at: Mapped[datetime | None] = mapped_column(Ts)
    done_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class CoachTurn(Base):
    """One exchange with the coach, kept so every answer can be traced to what it was built from."""

    __tablename__ = "coach_turns"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("orgs.id"), index=True)
    client_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("clients.id"), index=True)
    question: Mapped[str] = mapped_column(String(300))
    intent: Mapped[str] = mapped_column(String(30))
    answer: Mapped[str] = mapped_column(String(300))
    source: Mapped[str] = mapped_column(String(12))  # rule | llm
    referred: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(Ts, default=now)


class AuditLog(Base):
    """Who did what to which record. Reads of an elder's details are logged too."""

    __tablename__ = "audit_log"
    id: Mapped[uuid.UUID] = pk()
    org_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("orgs.id"), index=True)
    actor_type: Mapped[str] = mapped_column(String(12))  # user | station | family | system
    actor_id: Mapped[str | None] = mapped_column(String(40))
    action: Mapped[str] = mapped_column(String(60))
    entity: Mapped[str | None] = mapped_column(String(40))
    entity_id: Mapped[str | None] = mapped_column(String(40))
    detail: Mapped[dict] = mapped_column(JSONB, default=dict)
    at: Mapped[datetime] = mapped_column(Ts, default=now, index=True)
