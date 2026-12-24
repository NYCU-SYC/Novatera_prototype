"""The live channel between stations and staff.

Stations report a small status once a second and their alerts; staff devices
listen. Only status travels here: no images and no landmarks ever do.

One process holds the connections in memory, which is right for a single
institution's server. The interface is small on purpose so it can be put on
a message broker when more than one process serves an organisation.
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

from fastapi import WebSocket


class Hub:
    def __init__(self) -> None:
        self.staff: dict[uuid.UUID, set[WebSocket]] = defaultdict(set)
        self.stations: dict[uuid.UUID, WebSocket] = {}
        # Latest status per station, so a staff device that connects gets the picture at once.
        self.status: dict[uuid.UUID, dict[str, Any]] = {}
        self.station_org: dict[uuid.UUID, uuid.UUID] = {}
        # When each station was last heard from, to notice a connection that died without closing.
        self.heard: dict[uuid.UUID, float] = {}
        self.loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self) -> None:
        self.loop = asyncio.get_running_loop()

    async def add_staff(self, org_id: uuid.UUID, ws: WebSocket) -> None:
        self.staff[org_id].add(ws)
        snapshot = [s for sid, s in self.status.items() if self.station_org.get(sid) == org_id]
        await ws.send_text(json.dumps({"type": "snapshot", "stations": snapshot}, default=str))

    def remove_staff(self, org_id: uuid.UUID, ws: WebSocket) -> None:
        self.staff[org_id].discard(ws)

    def add_station(self, org_id: uuid.UUID, station_id: uuid.UUID, ws: WebSocket) -> None:
        self.stations[station_id] = ws
        self.station_org[station_id] = org_id
        self.heard[station_id] = time.monotonic()

    def touch(self, station_id: uuid.UUID) -> None:
        self.heard[station_id] = time.monotonic()

    async def drop_silent(self, max_silence_s: float) -> list[uuid.UUID]:
        """Marks as offline every station that has said nothing for too long.

        A station reports once a second and pings every few seconds. When the Wi-Fi drops or a cable is
        pulled the connection can stay "open" for minutes; staff would go on seeing the station as online
        and their commands would vanish. The limit is generous because a station whose page is in the
        background is slowed down by the browser and speaks much less often.
        """
        now = time.monotonic()
        gone = [(sid, ws) for sid, ws in list(self.stations.items()) if now - self.heard.get(sid, now) > max_silence_s]
        for sid, ws in gone:
            await self.remove_station(sid, ws)
            try:
                await ws.close(code=4408)
            except Exception:
                pass
        return [sid for sid, _ in gone]

    async def remove_station(self, station_id: uuid.UUID, ws: WebSocket) -> None:
        if self.stations.get(station_id) is ws:
            del self.stations[station_id]
            org_id = self.station_org.get(station_id)
            prev = self.status.get(station_id)
            if org_id and prev:
                prev = {**prev, "online": False, "at": datetime.now(timezone.utc).isoformat()}
                self.status[station_id] = prev
                await self.to_staff(org_id, {"type": "station", "station": prev})

    async def station_status(self, org_id: uuid.UUID, station_id: uuid.UUID, status: dict[str, Any]) -> None:
        status = {**status, "stationId": str(station_id), "online": True, "at": datetime.now(timezone.utc).isoformat()}
        self.status[station_id] = status
        await self.to_staff(org_id, {"type": "station", "station": status})

    async def to_staff(self, org_id: uuid.UUID, message: dict[str, Any]) -> None:
        text = json.dumps(message, default=str)
        for ws in list(self.staff.get(org_id, ())):
            try:
                await ws.send_text(text)
            except Exception:
                self.staff[org_id].discard(ws)

    async def to_station(self, station_id: uuid.UUID, message: dict[str, Any]) -> bool:
        ws = self.stations.get(station_id)
        if ws is None:
            return False
        try:
            await ws.send_text(json.dumps(message, default=str))
            return True
        except Exception:
            return False

    def is_online(self, station_id: uuid.UUID) -> bool:
        return station_id in self.stations

    # Request handlers run in worker threads; these let them hand a message to the event loop.
    def notify_staff(self, org_id: uuid.UUID, message: dict[str, Any]) -> None:
        if self.loop and self.loop.is_running():
            asyncio.run_coroutine_threadsafe(self.to_staff(org_id, message), self.loop)

    def send_station(self, station_id: uuid.UUID, message: dict[str, Any], timeout: float = 2.0) -> bool:
        if not self.loop or not self.loop.is_running():
            return False
        fut = asyncio.run_coroutine_threadsafe(self.to_station(station_id, message), self.loop)
        try:
            return fut.result(timeout)
        except Exception:
            return False


hub = Hub()
