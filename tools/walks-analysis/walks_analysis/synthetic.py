"""Synthetic tracks with known truth: for unit tests and for testing the loop metric before real
reference walks exist. Default location is near Lviv (49.8, 24.0) — never a real walk location."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .geo import from_local_xy
from .loops import STADIUM_RADIUS_M, Loop, stadium_loop, stadium_xy
from .track import Track

LVIV = (49.8, 24.0)


@dataclass
class SyntheticTrack:
    track: Track
    true_xy: np.ndarray  # noise-free positions, metres around `origin`
    origin: tuple[float, float]
    jump_idx: np.ndarray  # indices of injected outliers


def _resample_closed(xy: np.ndarray, spacing_m: float, laps: float) -> np.ndarray:
    """Points every `spacing_m` metres along a closed polyline, for `laps` laps."""
    seg = np.linalg.norm(np.diff(xy, axis=0), axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg)])
    perim = cum[-1]
    total = perim * laps
    s = np.linspace(0.0, total, int(np.ceil(total / spacing_m)) + 1)
    s = np.where(np.isclose(s, total), perim if laps % 1 == 0 else s % perim, s % perim)
    x = np.interp(s, cum, xy[:, 0])
    y = np.interp(s, cum, xy[:, 1])
    return np.column_stack([x, y])


def _make(
    true_xy: np.ndarray,
    origin: tuple[float, float],
    interval_s: float,
    noise_m: float,
    jumps: int,
    jump_m: float,
    seed: int,
    t0: float,
) -> SyntheticTrack:
    rng = np.random.default_rng(seed)
    n = len(true_xy)
    obs = true_xy + rng.normal(0.0, noise_m, size=true_xy.shape) if noise_m > 0 else true_xy.copy()
    jump_idx = np.array([], dtype=int)
    if jumps:
        # Isolated outliers, never first/last and never adjacent.
        candidates = np.arange(2, n - 2, 3)
        jump_idx = np.sort(rng.choice(candidates, size=min(jumps, candidates.size), replace=False))
        ang = rng.uniform(0, 2 * np.pi, size=jump_idx.size)
        obs[jump_idx] += np.column_stack([np.cos(ang), np.sin(ang)]) * jump_m
    lat, lon = from_local_xy(obs, origin)
    t = t0 + np.arange(n) * interval_s
    return SyntheticTrack(Track(t=t, lat=lat, lon=lon), true_xy, origin, jump_idx)


def straight_walk(
    length_m: float = 1000.0,
    speed_kmh: float = 5.0,
    interval_s: float = 10.0,
    noise_m: float = 0.0,
    jumps: int = 0,
    jump_m: float = 300.0,
    origin: tuple[float, float] = LVIV,
    seed: int = 1,
    t0: float = 1_800_000_000.0,
) -> SyntheticTrack:
    """Walk due east at constant speed."""
    step = speed_kmh / 3.6 * interval_s
    x = np.arange(0.0, length_m + 1e-9, step)
    true_xy = np.column_stack([x, np.zeros_like(x)])
    return _make(true_xy, origin, interval_s, noise_m, jumps, jump_m, seed, t0)


def loop_walk(
    laps: float = 3.0,
    speed_kmh: float = 5.0,
    interval_s: float = 10.0,
    noise_m: float = 0.0,
    jumps: int = 0,
    jump_m: float = 300.0,
    offset_m: float = 0.0,
    center: tuple[float, float] = LVIV,
    bearing_deg: float = 30.0,
    seed: int = 1,
    t0: float = 1_800_000_000.0,
) -> tuple[SyntheticTrack, Loop]:
    """Walk `laps` laps of a 400 m stadium. `offset_m` shifts the whole walk sideways (e.g. walking
    in an outer lane) — a systematic deviation the loop metric must see."""
    loop = stadium_loop("synthetic-400", center, bearing_deg)
    xy = stadium_xy(bearing_deg=bearing_deg)
    if offset_m:
        # Outer lane: same stadium with a bigger radius.
        xy = stadium_xy(radius_m=STADIUM_RADIUS_M + offset_m, bearing_deg=bearing_deg)
    true_xy = _resample_closed(xy, speed_kmh / 3.6 * interval_s, laps)
    return _make(true_xy, center, interval_s, noise_m, jumps, jump_m, seed, t0), loop


@dataclass
class SyntheticStops:
    track: Track
    stops: list[tuple[float, float]]  # true (start_t, end_t) of every stop
    origin: tuple[float, float]


def walk_with_stops(
    stops: list[tuple[float, float]] = ((300.0, 60.0), (700.0, 120.0), (1100.0, 30.0)),
    length_m: float = 1500.0,
    speed_kmh: float = 5.0,
    interval_s: float = 10.0,
    noise_m: float = 0.0,
    out_and_back: bool = False,
    origin: tuple[float, float] = LVIV,
    seed: int = 1,
    t0: float = 1_800_000_000.0,
) -> SyntheticStops:
    """Walk east at constant speed and stand still at given points.

    `stops` = (distance along the path in metres, duration in seconds). With `out_and_back` the walk
    returns along the same line without stopping — the same places are passed again, which spatial
    clustering alone would merge with the stops.
    """
    v = speed_kmh / 3.6
    # Piecewise timeline: position along the path as a function of time.
    knots_t, knots_s = [0.0], [0.0]
    true_stops = []
    for d, dur in sorted(stops):
        knots_t.append(knots_t[-1] + (d - knots_s[-1]) / v)
        knots_s.append(d)
        true_stops.append((t0 + knots_t[-1], t0 + knots_t[-1] + dur))
        knots_t.append(knots_t[-1] + dur)
        knots_s.append(d)
    knots_t.append(knots_t[-1] + (length_m - knots_s[-1]) / v)
    knots_s.append(length_m)
    if out_and_back:
        knots_t.append(knots_t[-1] + length_m / v)
        knots_s.append(0.0)
    t_rel = np.arange(0.0, knots_t[-1] + 1e-9, interval_s)
    x = np.interp(t_rel, knots_t, knots_s)
    rng = np.random.default_rng(seed)
    xy = np.column_stack([x, np.zeros_like(x)])
    if noise_m > 0:
        xy = xy + rng.normal(0.0, noise_m, size=xy.shape)
    lat, lon = from_local_xy(xy, origin)
    return SyntheticStops(Track(t=t0 + t_rel, lat=lat, lon=lon), true_stops, origin)
