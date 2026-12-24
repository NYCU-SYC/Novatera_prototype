from collections.abc import Iterator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings


class Base(DeclarativeBase):
    pass


_engine = None
_Session: sessionmaker[Session] | None = None


def engine():
    global _engine, _Session
    if _engine is None:
        _engine = create_engine(get_settings().database_url, pool_pre_ping=True)
        _Session = sessionmaker(_engine, expire_on_commit=False)
    return _engine


def session_factory() -> sessionmaker[Session]:
    engine()
    assert _Session is not None
    return _Session


def reset_engine() -> None:
    """Drops the cached engine; tests use this after pointing at the test database."""
    global _engine, _Session
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _Session = None


def get_db() -> Iterator[Session]:
    db = session_factory()()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def migrate_to_head() -> str | None:
    """Brings the schema up to the newest migration. Returns the revision it moved from, or None if nothing was pending.

    Only additive migrations are written for this project; this is called at start-up in development
    only (see main.lifespan). A database that Alembic has never stamped is left alone.
    """
    from pathlib import Path

    from alembic import command
    from alembic.config import Config
    from alembic.runtime.migration import MigrationContext
    from alembic.script import ScriptDirectory

    cfg = Config(str(Path(__file__).parent.parent / "alembic.ini"))
    cfg.attributes["configure_logger"] = False
    head = ScriptDirectory.from_config(cfg).get_current_head()
    with engine().connect() as conn:
        current = MigrationContext.configure(conn).get_current_revision()
    if current is None or current == head:
        return None
    command.upgrade(cfg, "head")
    return current

