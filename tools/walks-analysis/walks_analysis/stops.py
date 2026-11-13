"""Stop detection on a cleaned walk (task H): DBSCAN with a time condition, then split by time.

1. **DBSCAN** (scikit-learn, distance = haversine in metres). A fix is a *core* fix when at least
   `min_points` fixes (itself included) lie within `eps_m`. With `time_eps_s` set (the default, a
   spatio-temporal DBSCAN in the spirit of ST-DBSCAN, Birant & Kut 2007) two fixes are neighbours only
   if they are also at most `time_eps_s` apart in time. Without it (`time_eps_s=None`, plain spatial
   DBSCAN) a place passed several times — a loop, an out-and-back walk — gets dense by itself and the
   moving fixes chain into one huge "stop"; the experiment shows this.
2. **Split by time.** Every cluster is cut into *visits* — runs of its fixes in time order, cut where
   more than `max_outside` other fixes lie between two members or the time gap exceeds `max_gap_s`
   (e.g. a GPS outage). A visit with at least `min_points` fixes is a stop.

`min_points` comes from a minimum stop duration and the sampling interval
(`min_points_for`: 30 s at 10 s -> 4 fixes). It is also a speed threshold: a fix of a track moving
at a steady speed v is core when `min_points` fixes fit into 2·eps, i.e. roughly when
v < 2·eps / ((min_points - 1)·dt). At dt = 10 s and min_points = 4 that is ~1.2 / 2.4 / 4.8 km/h for
eps = 5 / 10 / 20 m — so eps = 20 m already counts slow walking (sniffing) as stopping.

A `Stop` holds the centroid for local use (e.g. later maps with a privacy zone); never print it or
put it into results files that leave `local/`.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np
from sklearn.cluster import DBSCAN

from .geo import EARTH_RADIUS_M, haversine_m
from .track import Track

NOISE = -1


@dataclass
class StopParams:
    eps_m: float = 10.0
    min_points: int = 4
    time_eps_s: float | None = 60.0  # neighbours must also be this close in time; None = space only
    max_gap_s: float = 60.0  # a longer time gap inside a visit splits it
    max_outside: int = 2  # up to this many non-member fixes inside a visit (GPS outliers) are tolerated

    def as_dict(self) -> dict:
        return asdict(self)


@dataclass
class Stop:
    start_t: float
    end_t: float
    n_points: int
    cluster: int
    radius_m: float  # 95th percentile distance of the stop's fixes to its centroid
    centroid_lat: float  # private: local files only
    centroid_lon: float  # private: local files only

    @property
    def duration_s(self) -> float:
        return self.end_t - self.start_t

    def public_dict(self) -> dict:
        """Everything except the position."""
        return {"start_t": self.start_t, "end_t": self.end_t, "duration_s": self.duration_s,
                "n_points": self.n_points, "cluster": self.cluster, "radius_m": self.radius_m}


def min_points_for(min_stop_s: float, interval_s: float) -> int:
    """Fixes a stop of `min_stop_s` seconds has at sampling `interval_s` (both ends counted), at least 3."""
    return max(3, int(round(min_stop_s / interval_s)) + 1)


def dbscan_labels(track: Track, eps_m: float, min_points: int, time_eps_s: float | None = None) -> np.ndarray:
    """Cluster label per fix (`NOISE` = -1), haversine distance in metres, optional time condition."""
    if len(track) == 0:
        return np.array([], dtype=int)
    if time_eps_s is None:
        X = np.radians(np.column_stack([track.lat, track.lon]))
        db = DBSCAN(eps=eps_m / EARTH_RADIUS_M, min_samples=min_points, metric="haversine", algorithm="ball_tree")
        return db.fit_predict(X)
    # A walk has a few hundred fixes, so a dense distance matrix is cheap.
    d = haversine_m(track.lat[:, None], track.lon[:, None], track.lat[None, :], track.lon[None, :])
    d[np.abs(track.t[:, None] - track.t[None, :]) > time_eps_s] = 1e9  # "far": never within eps
    return DBSCAN(eps=eps_m, min_samples=min_points, metric="precomputed").fit_predict(d)


def split_visits(idx: np.ndarray, t: np.ndarray, max_gap_s: float, max_outside: int) -> list[np.ndarray]:
    """Cut sorted fix indices of one cluster into runs that are continuous in time."""
    if idx.size == 0:
        return []
    cut = (np.diff(idx) - 1 > max_outside) | (np.diff(t[idx]) > max_gap_s)
    return np.split(idx, np.flatnonzero(cut) + 1)


def detect_stops(track: Track, params: StopParams | None = None) -> list[Stop]:
    """Stops of a (cleaned) track, sorted by start time."""
    p = params or StopParams()
    labels = dbscan_labels(track, p.eps_m, p.min_points, p.time_eps_s)
    stops: list[Stop] = []
    for c in sorted(set(labels.tolist()) - {NOISE}):
        idx = np.flatnonzero(labels == c)
        for run in split_visits(idx, track.t, p.max_gap_s, p.max_outside):
            if run.size < p.min_points:
                continue
            lat, lon = float(np.mean(track.lat[run])), float(np.mean(track.lon[run]))
            r = haversine_m(track.lat[run], track.lon[run], lat, lon)
            stops.append(Stop(float(track.t[run[0]]), float(track.t[run[-1]]), int(run.size), int(c),
                              float(np.percentile(r, 95)), lat, lon))
    stops.sort(key=lambda s: s.start_t)
    return stops


def stop_summary(stops: list[Stop], t0: float, t1: float) -> dict:
    """Counts and time shares for one walk (no positions)."""
    walk_s = max(t1 - t0, 1e-9)
    dur = np.array([s.duration_s for s in stops])
    return {
        "walk_min": walk_s / 60,
        "stops": len(stops),
        "stops_per_10min": len(stops) / walk_s * 600,
        "stop_time_share": float(_covered_s([(s.start_t, s.end_t) for s in stops], t0, t1) / walk_s),
        "stop_duration_median_s": float(np.median(dur)) if dur.size else 0.0,
        "stop_duration_max_s": float(np.max(dur)) if dur.size else 0.0,
    }


def _covered_s(intervals: list[tuple[float, float]], t0: float, t1: float) -> float:
    """Length of the union of intervals clipped to [t0, t1]."""
    total, cur_s, cur_e = 0.0, None, None
    for s, e in sorted((max(s, t0), min(e, t1)) for s, e in intervals if e >= t0 and s <= t1):
        if cur_e is None or s > cur_e:
            if cur_e is not None:
                total += cur_e - cur_s
            cur_s, cur_e = s, e
        else:
            cur_e = max(cur_e, e)
    if cur_e is not None:
        total += cur_e - cur_s
    return total


# --- validation against «toilet» events ---------------------------------------------------------


@dataclass
class EventWindow:
    """How far around an event time a stop may lie and still count: [t - before_s, t + after_s]."""

    before_s: float = 60.0
    after_s: float = 60.0


EXACT = EventWindow(60.0, 60.0)
# "Somewhere before 21:15": the event happened up to 10 min before the noted time.
APPROX_BEFORE = EventWindow(600.0, 60.0)


def match_event(t: float, stops: list[Stop], window: EventWindow) -> dict:
    """Does any stop overlap the event window? Also: the time from the event to the nearest stop."""
    lo, hi = t - window.before_s, t + window.after_s
    hit = any(s.start_t <= hi and s.end_t >= lo for s in stops)
    if stops:
        gaps = [0.0 if s.start_t <= t <= s.end_t else min(abs(t - s.start_t), abs(t - s.end_t)) for s in stops]
        nearest = float(min(gaps))
    else:
        nearest = float("nan")
    return {"hit": hit, "nearest_stop_s": nearest}


def chance_hit_rate(stops: list[Stop], t0: float, t1: float, window: EventWindow, step_s: float = 1.0) -> float:
    """Share of moments in [t0, t1] at which an event with this window would 'hit' a stop by chance.

    The baseline for the hit rate: if stops cover most of the walk, a hit means little.
    """
    if t1 <= t0:
        return float("nan")
    grid = np.arange(t0, t1 + step_s / 2, step_s)
    hit = np.zeros(grid.size, dtype=bool)
    for s in stops:
        hit |= (grid >= s.start_t - window.after_s) & (grid <= s.end_t + window.before_s)
    return float(np.mean(hit))


def event_covered(t: float, track: Track, window: EventWindow) -> bool:
    """Is there any fix within the event window (otherwise the event cannot be evaluated)?"""
    return bool(len(track)) and track.t[0] <= t + window.after_s and track.t[-1] >= t - window.before_s
