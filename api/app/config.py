"""Settings, read from the environment (and a local .env file in development).

Nothing secret has a usable default. The API refuses to start in production
with the development secret.
"""
from functools import lru_cache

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

    # Text generation (report drafts, session summaries, the coach). Any OpenAI-compatible
    # endpoint or the Anthropic API. Left empty, every such feature falls back to templates.
    llm_provider: str = ""  # "openai-compatible" | "anthropic" | ""
    llm_base_url: str = ""
    llm_api_key: str = ""
    llm_model: str = ""
    llm_timeout_s: float = 20.0

    # Image understanding runs on a local model only (llama.cpp server with a small VLM).
    # The station calls it directly on the local network; the API only stores this address for stations.
    vlm_base_url: str = ""
    vlm_model: str = ""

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


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    if s.is_production and (s.secret_key == DEV_SECRET or len(s.secret_key) < 32):
        raise RuntimeError("NOVATERA_SECRET_KEY must be set to a random value of at least 32 characters in production")
    return s
