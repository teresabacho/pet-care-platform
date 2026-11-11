"""Track cleaning: sanity checks, the speed filter (main method) and a median filter (second variant).

Pipeline (`clean_track`):
1. sanity — drop fixes the device itself marks invalid, impossible coordinates, repeated timestamps,
   and fixes whose reported accuracy is worse than `max_accuracy_m` (only when accuracy is reported;
   the MT710 sends 0 = "unknown");
2. speed filter — drop a fix when reaching it from the last accepted fix needs a speed above
   `v_max_kmh`;
3. optional median filter — replace each coordinate by the median of a centred window (removes
   small zig-zag noise; does not drop points).
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .geo import haversine_m
from .track import Track

# Reasons stored per raw fix; "" = kept.
KEPT = ""
INVALID = "invalid"
BAD_COORDS = "bad_coords"
DUPLICATE = "duplicate"
ACCURACY = "accuracy"
SPEED = "speed"


@dataclass
class CleanParams:
    v_max_kmh: float = 15.0
    max_consecutive_drops: int = 3
    max_accuracy_m: float = 50.0
    median_window: int = 0  # 0 or 1 = off; odd number >= 3 = on

    def as_dict(self) -> dict:
        return dict(self.__dict__)


@dataclass
class CleanResult:
    raw: Track
    cleaned: Track
    reasons: np.ndarray  # str per raw fix
    params: CleanParams
    extra: dict = field(default_factory=dict)

    @property
    def kept_mask(self) -> np.ndarray:
        return self.reasons == KEPT

    def removed_count(self, reason: str | None = None) -> int:
        if reason is None:
            return int(np.sum(self.reasons != KEPT))
        return int(np.sum(self.reasons == reason))


def sanity_reasons(track: Track, max_accuracy_m: float = 50.0) -> np.ndarray:
    """Per-fix reason for dropping it in the sanity step ("" = keep). Track must be time-sorted."""
    n = len(track)
    reasons = np.full(n, KEPT, dtype=object)
    if track.valid is not None:
        reasons[~track.valid] = INVALID
    bad = (
        ~np.isfinite(track.lat)
        | ~np.isfinite(track.lon)
        | (np.abs(track.lat) > 90)
        | (np.abs(track.lon) > 180)
        | ((track.lat == 0) & (track.lon == 0))
    )
    reasons[(reasons == KEPT) & bad] = BAD_COORDS
    if track.accuracy is not None:
        acc = track.accuracy
        too_coarse = np.isfinite(acc) & (acc > 0) & (acc > max_accuracy_m)
        reasons[(reasons == KEPT) & too_coarse] = ACCURACY
    # Same timestamp as the previous kept fix: keep the first one only.
    last_t = None
    for i in range(n):
        if reasons[i] != KEPT:
            continue
        if last_t is not None and track.t[i] <= last_t:
            reasons[i] = DUPLICATE
            continue
        last_t = track.t[i]
    return reasons


def _speed_kmh(track: Track, i: int, j: int) -> float:
    dt = track.t[j] - track.t[i]
    if dt <= 0:
        return float("inf")
    d = float(haversine_m(track.lat[i], track.lon[i], track.lat[j], track.lon[j]))
    return d / dt * 3.6


def speed_filter(track: Track, v_max_kmh: float, max_consecutive_drops: int = 3) -> np.ndarray:
    """Boolean keep-mask.

    A fix is dropped when the speed needed to reach it from the last *accepted* fix is above
    `v_max_kmh`. Comparing with the last accepted fix (not the previous raw fix) means one wild
    jump costs one point, not two. If more than `max_consecutive_drops` fixes in a row are
    rejected, the movement is taken as real (e.g. the device re-acquired GPS somewhere else) and
    the filter re-anchors at the current fix, so a bad anchor cannot delete the rest of the walk.
    A bad *first* fix is caught by checking it against the next two fixes.
    """
    n = len(track)
    keep = np.zeros(n, dtype=bool)
    if n == 0:
        return keep
    anchor = 0
    if (
        n >= 3
        and _speed_kmh(track, 0, 1) > v_max_kmh
        and _speed_kmh(track, 0, 2) > v_max_kmh
        and _speed_kmh(track, 1, 2) <= v_max_kmh
    ):
        anchor = 1
    keep[anchor] = True
    drops = 0
    for i in range(anchor + 1, n):
        if _speed_kmh(track, anchor, i) <= v_max_kmh:
            keep[i] = True
            anchor = i
            drops = 0
        else:
            drops += 1
            if drops > max_consecutive_drops:
                keep[i] = True
                anchor = i
                drops = 0
    return keep


def median_smooth(track: Track, window: int) -> Track:
    """Centred running median of lat and lon (window shrinks at the ends). Keeps every fix."""
    if window < 3 or len(track) < 3:
        return track
    if window % 2 == 0:
        raise ValueError("median window must be odd")
    h = window // 2
    n = len(track)
    lat = np.empty(n)
    lon = np.empty(n)
    for i in range(n):
        lo, hi = max(0, i - h), min(n, i + h + 1)
        lat[i] = np.median(track.lat[lo:hi])
        lon[i] = np.median(track.lon[lo:hi])
    return track.with_coords(lat, lon)


def clean_track(track: Track, params: CleanParams | None = None) -> CleanResult:
    """Run the full pipeline on a time-sorted track."""
    params = params or CleanParams()
    order = np.argsort(track.t, kind="stable")
    raw = track.subset(order)
    reasons = sanity_reasons(raw, params.max_accuracy_m)
    sane_idx = np.flatnonzero(reasons == KEPT)
    sane = raw.subset(sane_idx)
    keep = speed_filter(sane, params.v_max_kmh, params.max_consecutive_drops)
    reasons[sane_idx[~keep]] = SPEED
    cleaned = raw.subset(reasons == KEPT)
    if params.median_window and params.median_window >= 3:
        cleaned = median_smooth(cleaned, params.median_window)
    return CleanResult(raw=raw, cleaned=cleaned, reasons=reasons, params=params)
