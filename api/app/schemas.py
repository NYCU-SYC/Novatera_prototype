"""Shared response and request shapes. JSON uses camelCase, matching the web app's types."""
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from .models import Client, Plan


class Camel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)


def client_profile(c: Client, sessions_completed: int) -> dict:
    """What a station is told about a person: how to address and accommodate them. No clinical notes."""
    return {
        "id": str(c.id),
        "addressAs": c.address_as,
        "photoUrl": f"/api/v1/station/clients/{c.id}/photo" if c.photo else None,
        "language": c.language,
        "speechRate": c.speech_rate,
        "volume": c.volume,
        "captionSize": c.caption_size,
        "highContrast": c.high_contrast,
        "mirror": c.mirror,
        "affectedSide": c.affected_side,
        "raiseLevel": c.raise_level,
        "sentenceLength": c.sentence_length,
        "promptWaitMs": c.prompt_wait_ms,
        "cueFrequency": c.cue_frequency,
        "lifeGoal": c.life_goal,
        "needsOnboarding": c.needs_onboarding,
        "sessionsCompleted": sessions_completed,
    }


def plan_out(p: Plan) -> dict:
    return {
        "id": str(p.id),
        "clientId": str(p.client_id),
        "version": p.version,
        "status": p.status,
        "template": p.template,
        "items": p.items,
        "standingPermit": p.standing_permit,
        "maxMinutes": p.max_minutes,
        "autoAdjustReps": p.auto_adjust_reps,
        "confirmedWarnings": p.confirmed_warnings,
        "note": p.note,
        "createdAt": p.created_at.isoformat(),
        "publishedAt": p.published_at.isoformat() if p.published_at else None,
        "reviewedAt": p.reviewed_at.isoformat() if p.reviewed_at else None,
    }
