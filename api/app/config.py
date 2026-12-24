"""Settings, read from the environment (and a local .env file in development).

Nothing secret has a usable default. The API refuses to start in production
with the development secret.
"""
from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_SECRET = "dev-only-secret-not-for-production-use-change-me"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(".env", "../.env"), env_prefix="NOVATERA_", extra="ignore")

    env: str = "development"
    # No password here: the connection string, with its password, comes from .env (see .env.example).
    database_url: str = "postgresql+psycopg://novatera@127.0.0.1:5432/novatera"
    secret_key: str = DEV_SECRET
    access_token_minutes: int = 60 * 12
    # Where the built web app lives; when present the API serves it, so one origin serves everything.
    web_dist: str = "../web/dist"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    # In development the API brings the database schema up to date when it starts, so that pulling new
    # code is enough. Never in production: there a schema change is a step someone decides to run.
    auto_migrate: bool = True

    # Text generation (report drafts, session summaries, the coach). Any OpenAI-compatible
    # endpoint or the Anthropic API. Left empty, every such feature falls back to templates.
    llm_provider: str = ""  # "openai-compatible" | "anthropic" | ""
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = ""
    llm_timeout_s: float = 20.0

    # Image understanding runs on a local model only: any OpenAI-compatible server on this machine or
    # the private network (Ollama, llama.cpp). The API refuses an address that is not local, so a camera
    # picture cannot leave the building by a configuration mistake. scripts/setup-vlm.sh fills these in.
    vlm_base_url: str = ""
    vlm_model: str = ""
    # How long to wait for the model's answer about one still. A small model on a laptop needs several
    # seconds for each new picture; past this the question is given up and nothing is said.
    vlm_timeout_s: float = 12.0
    # Models tried, in order, when the configured one cannot answer in time (for example a "thinking" model that
    # spends its whole budget reasoning). Only ones already installed on the same local server are used; nothing
    # is ever downloaded. Empty turns this off.
    vlm_fallback_models: str = "qwen3-vl:4b-instruct"
    # The home version's AI coach takes no sign-in: it trusts that the caller is on this machine or this private
    # network, going by the address the request came from. Behind a reverse proxy that is only true when the
    # server is shown the real address. So in production these endpoints stay closed until this is set on purpose.
    home_coach_in_production: bool = False

    pose_series_retention_days: int = 90
    family_remember_days: int = 30
    alert_escalate_after_s: int = 120

    @field_validator("secret_key")
    @classmethod
    def _blank_secret_is_the_dev_secret(cls, v: str) -> str:
        # A copied .env.example leaves this blank. In development that means "use the development secret";
        # in production get_settings() refuses to start with it.
        return v or DEV_SECRET

    @property
    def is_production(self) -> bool:
        return self.env == "production"


def _env_stamp() -> float:
    """When the .env file was last changed; 0 when there is none."""
    stamp = 0.0
    for name in (".env", "../.env"):
        try:
            stamp = max(stamp, Path(name).stat().st_mtime)
        except OSError:
            pass
    return stamp


@lru_cache
def _load(stamp: float) -> Settings:  # noqa: ARG001 - the stamp is the cache key
    s = Settings()
    if s.is_production and (s.secret_key == DEV_SECRET or len(s.secret_key) < 32):
        raise RuntimeError("NOVATERA_SECRET_KEY must be set to a random value of at least 32 characters in production")
    return s


def get_settings() -> Settings:
    """The settings, re-read when .env changes.

    A setup script that adds a model's address to .env takes effect on the
    next request, without restarting the server. Values the process has
    already acted on (the database connection) are not re-applied.
    """
    return _load(_env_stamp())


# Tests replace the environment and need the settings rebuilt.
get_settings.cache_clear = _load.cache_clear  # type: ignore[attr-defined]
