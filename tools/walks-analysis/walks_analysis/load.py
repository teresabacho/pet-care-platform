"""Loading walks from the local dev DB (read-only) and the local walks config.

The DB is read through `docker exec <container> psql ... COPY (...) TO STDOUT`, so no credentials
or `.env` are needed. Container / DB / user can be changed with the env vars PETCARE_PG_CONTAINER,
PETCARE_PG_DB, PETCARE_PG_USER.

The config (`local/config.json`, git-excluded — it holds real times, the home point and loop
positions) looks like `config.example.json`.
"""

from __future__ import annotations

import csv
import io
import json
import os
import re
import subprocess
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import numpy as np

from .clean import CleanParams, CleanResult, clean_track
from .loops import Loop, loop_from_config
from .track import KNOTS_TO_KMH, Track

TOOL_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG = TOOL_DIR / "local" / "config.json"
_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]+$")


@dataclass
class WalkSpec:
    id: str
    device: str
    start: datetime
    end: datetime
    kind: str = "walk"  # "walk" | "reference"
    loop: str | None = None
    laps: float | None = None
    note: str = ""


@dataclass
class Config:
    walks: list[WalkSpec]
    loops: dict[str, Loop]
    home: tuple[float, float] | None
    home_trim_m: float = 250.0

    def walk(self, walk_id: str) -> WalkSpec:
        for w in self.walks:
            if w.id == walk_id:
                return w
        raise KeyError(f"walk {walk_id!r} is not in the config")


def _parse_time(s: str) -> datetime:
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        raise ValueError(f"time {s!r} must include a UTC offset, e.g. 2026-11-10T21:30:00+01:00")
    return dt


def load_config(path: str | Path = DEFAULT_CONFIG) -> Config:
    raw = json.loads(Path(path).read_text(encoding="utf-8"))
    walks = [
        WalkSpec(
            id=w["id"],
            device=w["device"],
            start=_parse_time(w["start"]),
            end=_parse_time(w["end"]),
            kind=w.get("kind", "walk"),
            loop=w.get("loop"),
            laps=w.get("laps"),
            note=w.get("note", ""),
        )
        for w in raw.get("walks", [])
    ]
    loops = {name: loop_from_config(name, cfg) for name, cfg in raw.get("loops", {}).items()}
    home = raw.get("home")
    return Config(
        walks=walks,
        loops=loops,
        home=(float(home["lat"]), float(home["lon"])) if home else None,
        home_trim_m=float(home.get("trim_m", 250.0)) if home else 250.0,
    )


def _psql_copy(sql: str) -> str:
    container = os.environ.get("PETCARE_PG_CONTAINER", "petcare-postgres")
    db = os.environ.get("PETCARE_PG_DB", "petcare")
    user = os.environ.get("PETCARE_PG_USER", "postgres")
    cmd = ["docker", "exec", "-i", container, "psql", "-U", user, "-d", db, "-v", "ON_ERROR_STOP=1", "-At", "-c", sql]
    out = subprocess.run(cmd, check=True, capture_output=True, text=True)
    return out.stdout


def load_positions(device: str, start: datetime, end: datetime) -> Track:
    """Fixes of `device` (devices.name) with start <= fix_time < end, sorted by time."""
    if not _NAME_RE.match(device):
        raise ValueError(f"bad device name: {device!r}")
    sql = (
        "COPY (SELECT extract(epoch FROM p.fix_time), ST_Y(p.geog::geometry), ST_X(p.geog::geometry), "
        "p.valid, p.accuracy, p.speed_knots "
        "FROM device_positions p JOIN devices d ON d.id = p.device_id "
        f"WHERE d.name = '{device}' "
        f"AND p.fix_time >= '{start.isoformat()}'::timestamptz AND p.fix_time < '{end.isoformat()}'::timestamptz "
        "ORDER BY p.fix_time) TO STDOUT WITH CSV"
    )
    rows = list(csv.reader(io.StringIO(_psql_copy(sql))))

    def num(s: str) -> float:
        return float(s) if s != "" else np.nan

    t = np.array([float(r[0]) for r in rows])
    lat = np.array([float(r[1]) for r in rows])
    lon = np.array([float(r[2]) for r in rows])
    valid = np.array([r[3] == "t" for r in rows], dtype=bool)
    acc = np.array([num(r[4]) for r in rows])
    speed = np.array([num(r[5]) for r in rows]) * KNOTS_TO_KMH
    return Track(t=t, lat=lat, lon=lon, valid=valid, accuracy=acc, speed_kmh=speed, meta={"device": device})


@dataclass
class ToiletEvent:
    t: float  # unix s
    note: str

    @property
    def approximate(self) -> bool:
        """Journal times marked «approx» (e.g. "somewhere before 21:15") are not exact."""
        return "approx" in self.note.lower()


def load_toilet_events(device: str, start: datetime, end: datetime) -> list[ToiletEvent]:
    """`toilet_events` of `device` with start <= occurred_at < end (time and note only, no position)."""
    if not _NAME_RE.match(device):
        raise ValueError(f"bad device name: {device!r}")
    sql = (
        "COPY (SELECT extract(epoch FROM e.occurred_at), coalesce(e.note, '') "
        "FROM toilet_events e JOIN devices d ON d.id = e.device_id "
        f"WHERE d.name = '{device}' "
        f"AND e.occurred_at >= '{start.isoformat()}'::timestamptz AND e.occurred_at < '{end.isoformat()}'::timestamptz "
        "ORDER BY e.occurred_at) TO STDOUT WITH CSV"
    )
    return [ToiletEvent(float(r[0]), r[1]) for r in csv.reader(io.StringIO(_psql_copy(sql)))]


def load_walk(spec: WalkSpec) -> Track:
    track = load_positions(spec.device, spec.start, spec.end)
    track.meta.update({"walk_id": spec.id, "kind": spec.kind})
    return track


def load_clean_walk(walk: str | WalkSpec, params: CleanParams | None = None, config: Config | None = None) -> CleanResult:
    """The entry point for later analyses (e.g. DBSCAN stops): walk id or spec -> cleaned fixes.

    `result.cleaned` is the cleaned Track; `result.raw` / `result.reasons` keep the audit trail.
    """
    if isinstance(walk, str):
        walk = (config or load_config()).walk(walk)
    return clean_track(load_walk(walk), params)


def detect_walks(track: Track, gap_s: float = 600.0, min_points: int = 30, min_duration_s: float = 300.0) -> list[tuple[float, float]]:
    """Split a device's fixes into walk candidates at time gaps longer than `gap_s`.

    Returns (start_t, end_t) pairs of segments with enough fixes and duration. This only finds
    *recording sessions*; whether a session is a real walk is decided by the walks log.
    """
    if len(track) == 0:
        return []
    t = np.sort(track.t)
    breaks = np.flatnonzero(np.diff(t) > gap_s)
    starts = np.concatenate([[0], breaks + 1])
    ends = np.concatenate([breaks, [len(t) - 1]])
    return [
        (float(t[s]), float(t[e]))
        for s, e in zip(starts, ends)
        if e - s + 1 >= min_points and t[e] - t[s] >= min_duration_s
    ]
