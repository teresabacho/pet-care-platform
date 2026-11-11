"""Small geodesy helpers.

Walks are a few kilometres long, so a local equirectangular projection around a fixed origin is
accurate to well under a centimetre per 100 m — more than enough next to GPS noise of metres.
"""

from __future__ import annotations

import numpy as np

EARTH_RADIUS_M = 6_371_008.8


def haversine_m(lat1, lon1, lat2, lon2) -> np.ndarray:
    """Great-circle distance in metres (vectorised)."""
    lat1, lon1, lat2, lon2 = (np.radians(np.asarray(a, dtype=float)) for a in (lat1, lon1, lat2, lon2))
    a = np.sin((lat2 - lat1) / 2) ** 2 + np.cos(lat1) * np.cos(lat2) * np.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_M * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def to_local_xy(lat, lon, origin: tuple[float, float]) -> np.ndarray:
    """Project to metres east (x) / north (y) of `origin` = (lat, lon). Returns an (n, 2) array."""
    lat0, lon0 = origin
    lat = np.asarray(lat, dtype=float)
    lon = np.asarray(lon, dtype=float)
    x = np.radians(lon - lon0) * EARTH_RADIUS_M * np.cos(np.radians(lat0))
    y = np.radians(lat - lat0) * EARTH_RADIUS_M
    return np.column_stack([x, y])


def from_local_xy(xy: np.ndarray, origin: tuple[float, float]) -> tuple[np.ndarray, np.ndarray]:
    """Inverse of `to_local_xy`."""
    lat0, lon0 = origin
    xy = np.asarray(xy, dtype=float)
    lat = lat0 + np.degrees(xy[:, 1] / EARTH_RADIUS_M)
    lon = lon0 + np.degrees(xy[:, 0] / (EARTH_RADIUS_M * np.cos(np.radians(lat0))))
    return lat, lon


def path_length_m(lat, lon) -> float:
    """Sum of great-circle steps along the points, in metres."""
    lat = np.asarray(lat, dtype=float)
    if lat.size < 2:
        return 0.0
    return float(np.sum(haversine_m(lat[:-1], np.asarray(lon)[:-1], lat[1:], np.asarray(lon)[1:])))


def point_to_polyline_m(points_xy: np.ndarray, line_xy: np.ndarray) -> np.ndarray:
    """Shortest distance (metres) from every point to a polyline, both in the same local frame."""
    p = np.asarray(points_xy, dtype=float)[:, None, :]  # (n, 1, 2)
    a = np.asarray(line_xy[:-1], dtype=float)[None, :, :]  # (1, m, 2)
    b = np.asarray(line_xy[1:], dtype=float)[None, :, :]
    ab = b - a
    len2 = np.sum(ab * ab, axis=2)
    len2 = np.where(len2 == 0, 1e-12, len2)
    t = np.clip(np.sum((p - a) * ab, axis=2) / len2, 0.0, 1.0)
    proj = a + t[..., None] * ab
    return np.min(np.linalg.norm(p - proj, axis=2), axis=1)
