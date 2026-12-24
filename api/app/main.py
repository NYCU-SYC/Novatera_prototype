"""The NOVATERA API: one process serving the staff app, the therapist console, the family view and the stations."""
from __future__ import annotations

import asyncio
import json
import logging
import uuid
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select, text

from .config import get_settings
from .db import migrate_to_head, session_factory
from .deps import token_still_good
from .hub import hub
from .models import Client, Org, Station, User
from .routers import ai, auth, clients, console, family, staff, station
from .routers.staff import escalate_unanswered
from .routers.station import alert_out
from .security import read_access_token, token_hash

log = logging.getLogger("novatera")

# What a station may say about itself. Anything else in a status message is dropped: no images, no landmarks.
STATUS_KEYS = {"stage", "clientId", "clientName", "exerciseName", "exerciseIndex", "exerciseCount", "set", "sets", "rep", "reps", "overlay",
               "prompt", "followAlong", "needsStaff", "minutesLeft", "demoData", "startedAt", "nextClientName", "tracking", "latencyMs",
               # True when the station's page is not in front (another tab, a covered or minimised window):
               # the browser gives such a page no camera pictures, so nothing is being watched.
               "hidden"}


# A station that has said nothing for this long is shown as offline, whatever its connection claims.
STATION_SILENCE_LIMIT_S = 90


async def _housekeeping() -> None:
    """Repeats unanswered red alerts to every staff device, and deletes skeleton data past its retention period."""
    settings = get_settings()
    tick = 0
    while True:
        await asyncio.sleep(15)
        tick += 1
        try:
            def work() -> list[tuple[uuid.UUID, dict]]:
                out = []
                with session_factory()() as db:
                    for a in escalate_unanswered(db, settings.alert_escalate_after_s):
                        names = {a.client_id: db.get(Client, a.client_id).address_as} if a.client_id else {}  # type: ignore[union-attr]
                        stations = {a.station_id: db.get(Station, a.station_id).name} if a.station_id else {}  # type: ignore[union-attr]
                        out.append((a.org_id, alert_out(a, names, stations, {})))
                    if tick % 240 == 0:  # hourly
                        n = ai.purge_expired_pose(db)
                        if n:
                            log.info("deleted %d expired skeleton series", n)
                    db.commit()
                return out

            for org_id, alert in await asyncio.to_thread(work):
                await hub.to_staff(org_id, {"type": "alertEscalated", "alert": alert})
            await hub.drop_silent(STATION_SILENCE_LIMIT_S)
        except Exception:
            log.exception("housekeeping failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    if settings.auto_migrate and not settings.is_production:
        try:
            moved_from = await asyncio.to_thread(migrate_to_head)
            if moved_from:
                log.warning("database schema brought up to date (was at %s)", moved_from)
        except Exception:
            log.exception("could not bring the database schema up to date; run: alembic upgrade head")
    hub.bind_loop()
    task = asyncio.create_task(_housekeeping())
    yield
    task.cancel()
    with suppress(asyncio.CancelledError):
        await task


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="NOVATERA AI 智慧復健系統 API", version="0.1.0", lifespan=lifespan,
                  docs_url=None if settings.is_production else "/api/docs", redoc_url=None, openapi_url=None if settings.is_production else "/api/openapi.json")
    origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    if origins:
        app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["*"], allow_headers=["Authorization", "Content-Type"])

    @app.middleware("http")
    async def security_headers(request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        # The camera is used by the station page on this origin and by nothing embedded in it.
        response.headers.setdefault("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()")
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    api = APIRouter(prefix="/api/v1")
    for r in (auth.router, station.router, staff.router, clients.router, console.router, family.router, ai.router):
        api.include_router(r)

    @api.get("/health")
    def health() -> dict:
        with session_factory()() as db:
            db.execute(text("select 1"))
        return {"ok": True, "time": datetime.now(timezone.utc).isoformat()}

    app.include_router(api)

    @app.websocket("/ws/station")
    async def ws_station(ws: WebSocket) -> None:
        await ws.accept()
        station_id: uuid.UUID | None = None
        try:
            first = json.loads(await asyncio.wait_for(ws.receive_text(), timeout=10))

            def find() -> tuple[uuid.UUID, uuid.UUID, str] | None:
                with session_factory()() as db:
                    s = db.scalar(select(Station).where(Station.token_hash == token_hash(str(first.get("token", "")))))
                    return (s.id, s.org_id, s.name) if s else None

            found = await asyncio.to_thread(find) if first.get("type") == "auth" else None
            if not found:
                await ws.close(code=4401)
                return
            station_id, org_id, name = found
            hub.add_station(org_id, station_id, ws)
            await hub.station_status(org_id, station_id, {"stage": "standby", "stationName": name})
            await ws.send_text(json.dumps({"type": "ready"}))
            while True:
                msg = json.loads(await ws.receive_text())
                hub.touch(station_id)
                if msg.get("type") == "status":
                    status = {k: v for k, v in (msg.get("status") or {}).items() if k in STATUS_KEYS}
                    status["stationName"] = name
                    await hub.station_status(org_id, station_id, status)
                elif msg.get("type") == "ping":
                    await ws.send_text('{"type":"pong"}')
        except (WebSocketDisconnect, asyncio.TimeoutError, ValueError):
            pass
        finally:
            if station_id:
                await hub.remove_station(station_id, ws)

    @app.websocket("/ws/staff")
    async def ws_staff(ws: WebSocket) -> None:
        await ws.accept()
        org_id: uuid.UUID | None = None
        try:
            first = json.loads(await asyncio.wait_for(ws.receive_text(), timeout=10))
            payload = read_access_token(str(first.get("token", ""))) if first.get("type") == "auth" else None

            def check() -> uuid.UUID | None:
                if not payload:
                    return None
                with session_factory()() as db:
                    u = db.get(User, uuid.UUID(payload["sub"]))
                    # The same conditions as every request: active, signed in since the last password change,
                    # and not still waiting to choose a password.
                    return u.org_id if u and u.active and token_still_good(u, payload) and not u.must_change_password else None

            org_id = await asyncio.to_thread(check)
            if not org_id:
                await ws.close(code=4401)
                return
            await hub.add_staff(org_id, ws)
            while True:
                msg = json.loads(await ws.receive_text())
                if msg.get("type") == "ping":
                    await ws.send_text('{"type":"pong"}')
        except (WebSocketDisconnect, asyncio.TimeoutError, ValueError):
            pass
        finally:
            if org_id:
                hub.remove_staff(org_id, ws)

    @app.exception_handler(Exception)
    async def unhandled(request, exc):  # the message for people stays plain; the detail goes to the log
        log.exception("unhandled error on %s", request.url.path)
        return JSONResponse(status_code=500, content={"detail": "系統發生問題，請稍後再試"})

    dist = Path(settings.web_dist)
    if not dist.is_absolute():
        dist = (Path(__file__).parent.parent / dist).resolve()
    if (dist / "index.html").exists():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            if path.startswith(("api/", "ws/")):
                return JSONResponse(status_code=404, content={"detail": "Not found"})
            file = (dist / path).resolve()
            if path and file.is_file() and dist in file.parents:
                return FileResponse(file)
            return FileResponse(dist / "index.html")

    return app


app = create_app()


def org_exists() -> bool:
    with session_factory()() as db:
        return db.scalar(select(Org.id).limit(1)) is not None
