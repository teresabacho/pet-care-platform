"""Reference loops (e.g. a 400 m stadium lane) and their geometry.

Real loop positions live only in the git-excluded local config (`local/loops.json`); this module
only knows how to build the shape. A loop is either an explicit polyline or a standard athletics
track given by its centre and the bearing of its straights.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .geo import from_local_xy, to_local_xy

# IAAF standard track, lane 1 measured 0.30 m from the kerb: 2 x 84.39 m + 2 x pi x 36.80 m = 400 m.
STADIUM_STRAIGHT_M = 84.39
STADIUM_RADIUS_M = 36.80


@dataclass
class Loop:
    name: str
    lat: np.ndarray  # closed polyline: last point == first point
    lon: np.ndarray
    nominal_length_m: float | None = None  # e.g. 400; None = measured polyline length

    @property
    def origin(self) -> tuple[float, float]:
        return float(np.mean(self.lat[:-1])), float(np.mean(self.lon[:-1]))

    def xy(self, origin: tuple[float, float] | None = None) -> np.ndarray:
        return to_local_xy(self.lat, self.lon, origin or self.origin)

    def polyline_length_m(self) -> float:
        xy = self.xy()
        return float(np.sum(np.linalg.norm(np.diff(xy, axis=0), axis=1)))

    @property
    def length_m(self) -> float:
        return self.nominal_length_m if self.nominal_length_m else self.polyline_length_m()


def stadium_xy(
    straight_m: float = STADIUM_STRAIGHT_M,
    radius_m: float = STADIUM_RADIUS_M,
    bearing_deg: float = 0.0,
    points_per_bend: int = 90,
) -> np.ndarray:
    """Closed stadium polyline in metres around (0, 0); straights run along `bearing_deg` (0 = north)."""
    h = straight_m / 2
    # Built with straights along the y axis, then rotated.
    a1 = np.linspace(0, np.pi, points_per_bend)  # top bend, from right to left
    top = np.column_stack([radius_m * np.cos(a1), h + radius_m * np.sin(a1)])
    a2 = np.linspace(np.pi, 2 * np.pi, points_per_bend)  # bottom bend, from left to right
    bottom = np.column_stack([radius_m * np.cos(a2), -h + radius_m * np.sin(a2)])
    xy = np.vstack([top, bottom, top[:1]])
    b = np.radians(bearing_deg)
    rot = np.array([[np.cos(b), np.sin(b)], [-np.sin(b), np.cos(b)]])  # clockwise by bearing
    return xy @ rot.T


def stadium_loop(
    name: str,
    center: tuple[float, float],
    bearing_deg: float = 0.0,
    straight_m: float = STADIUM_STRAIGHT_M,
    radius_m: float = STADIUM_RADIUS_M,
) -> Loop:
    xy = stadium_xy(straight_m, radius_m, bearing_deg)
    lat, lon = from_local_xy(xy, center)
    nominal = 2 * straight_m + 2 * np.pi * radius_m
    return Loop(name=name, lat=lat, lon=lon, nominal_length_m=float(nominal))


def loop_from_config(name: str, cfg: dict) -> Loop:
    """`{"type": "stadium", "center": [lat, lon], "bearing_deg": 15}` or
    `{"type": "polyline", "points": [[lat, lon], ...], "length_m": 400}`."""
    kind = cfg.get("type", "stadium")
    if kind == "stadium":
        return stadium_loop(
            name,
            tuple(cfg["center"]),
            float(cfg.get("bearing_deg", 0.0)),
            float(cfg.get("straight_m", STADIUM_STRAIGHT_M)),
            float(cfg.get("radius_m", STADIUM_RADIUS_M)),
        )
    if kind == "polyline":
        pts = np.asarray(cfg["points"], dtype=float)
        if not np.allclose(pts[0], pts[-1]):
            pts = np.vstack([pts, pts[:1]])
        return Loop(name=name, lat=pts[:, 0], lon=pts[:, 1], nominal_length_m=cfg.get("length_m"))
    raise ValueError(f"unknown loop type: {kind}")
