"""Metrics for one cleaning run, and for walks on a known reference loop."""

from __future__ import annotations

import numpy as np

from .clean import ACCURACY, BAD_COORDS, DUPLICATE, INVALID, SPEED, CleanResult
from .geo import haversine_m, path_length_m, point_to_polyline_m, to_local_xy
from .loops import Loop
from .track import Track


def step_stats(track: Track) -> dict:
    """Jumps between consecutive fixes: metres and implied km/h."""
    if len(track) < 2:
        return {"max_jump_m": 0.0, "median_jump_m": 0.0, "max_implied_kmh": 0.0, "median_implied_kmh": 0.0}
    d = haversine_m(track.lat[:-1], track.lon[:-1], track.lat[1:], track.lon[1:])
    dt = np.diff(track.t)
    v = np.where(dt > 0, d / np.where(dt > 0, dt, 1) * 3.6, np.inf)
    return {
        "max_jump_m": float(np.max(d)),
        "median_jump_m": float(np.median(d)),
        "max_implied_kmh": float(np.max(v)),
        "median_implied_kmh": float(np.median(v)),
    }


def cleaning_metrics(res: CleanResult) -> dict:
    """Raw vs cleaned distance, how many fixes were removed and why, jump statistics."""
    raw_d = path_length_m(res.raw.lat, res.raw.lon)
    clean_d = path_length_m(res.cleaned.lat, res.cleaned.lon)
    n_raw = len(res.raw)
    removed = res.removed_count()
    raw_steps = step_stats(res.raw)
    clean_steps = step_stats(res.cleaned)
    return {
        "n_raw": n_raw,
        "n_clean": len(res.cleaned),
        "removed": removed,
        "removed_share": removed / n_raw if n_raw else 0.0,
        "removed_invalid": res.removed_count(INVALID),
        "removed_bad_coords": res.removed_count(BAD_COORDS),
        "removed_duplicate": res.removed_count(DUPLICATE),
        "removed_accuracy": res.removed_count(ACCURACY),
        "removed_speed": res.removed_count(SPEED),
        "duration_s": float(res.raw.t[-1] - res.raw.t[0]) if n_raw else 0.0,
        "raw_distance_m": raw_d,
        "clean_distance_m": clean_d,
        "distance_removed_m": raw_d - clean_d,
        "distance_removed_share": (raw_d - clean_d) / raw_d if raw_d else 0.0,
        **{f"raw_{k}": v for k, v in raw_steps.items()},
        **{f"clean_{k}": v for k, v in clean_steps.items()},
    }


def _arc_positions(points_xy: np.ndarray, loop_xy: np.ndarray) -> np.ndarray:
    """Position (metres along the loop polyline) of the closest loop point for every track point."""
    a, b = loop_xy[:-1], loop_xy[1:]
    seg = b - a
    seg_len = np.linalg.norm(seg, axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg_len)])
    len2 = np.where(seg_len == 0, 1e-12, seg_len**2)
    p = points_xy[:, None, :]
    t = np.clip(np.sum((p - a[None]) * seg[None], axis=2) / len2[None], 0, 1)
    proj = a[None] + t[..., None] * seg[None]
    k = np.argmin(np.linalg.norm(p - proj, axis=2), axis=1)
    return cum[k] + t[np.arange(len(points_xy)), k] * seg_len[k]


def estimate_laps(track: Track, loop: Loop) -> float:
    """Laps walked = net arc distance along the loop / loop length (direction-independent)."""
    if len(track) < 2:
        return 0.0
    origin = loop.origin
    loop_xy = loop.xy(origin)
    perim = float(np.sum(np.linalg.norm(np.diff(loop_xy, axis=0), axis=1)))
    s = _arc_positions(to_local_xy(track.lat, track.lon, origin), loop_xy)
    ds = np.diff(s)
    ds = (ds + perim / 2) % perim - perim / 2  # shortest signed step around the loop
    return float(abs(np.sum(ds)) / perim)


def loop_metrics(track: Track, loop: Loop, laps: float | None = None) -> dict:
    """Deviation of fixes from the loop line and distance error against `loop length x laps`.

    If `laps` is not known it is estimated from the track and rounded to the nearest half lap.
    """
    origin = loop.origin
    dev = point_to_polyline_m(to_local_xy(track.lat, track.lon, origin), loop.xy(origin))
    laps_est = estimate_laps(track, loop)
    laps_used = laps if laps is not None else max(0.5, round(laps_est * 2) / 2)
    ref = loop.length_m * laps_used
    dist = path_length_m(track.lat, track.lon)
    return {
        "loop": loop.name,
        "laps": laps_used,
        "laps_estimated": laps_est,
        "reference_distance_m": ref,
        "track_distance_m": dist,
        "distance_error_m": dist - ref,
        "distance_error_share": (dist - ref) / ref if ref else 0.0,
        "dev_mean_m": float(np.mean(dev)) if dev.size else 0.0,
        "dev_median_m": float(np.median(dev)) if dev.size else 0.0,
        "dev_p95_m": float(np.percentile(dev, 95)) if dev.size else 0.0,
        "dev_max_m": float(np.max(dev)) if dev.size else 0.0,
    }
