"""The in-memory track: parallel numpy arrays, one entry per GPS fix, sorted by time."""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

KNOTS_TO_KMH = 1.852


@dataclass
class Track:
    """A sequence of fixes of one device. `t` is Unix time in seconds (UTC)."""

    t: np.ndarray
    lat: np.ndarray
    lon: np.ndarray
    valid: np.ndarray | None = None  # bool; None = all valid
    accuracy: np.ndarray | None = None  # metres; NaN or 0 = not reported
    speed_kmh: np.ndarray | None = None  # speed reported by the device, km/h
    meta: dict = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.t = np.asarray(self.t, dtype=float)
        self.lat = np.asarray(self.lat, dtype=float)
        self.lon = np.asarray(self.lon, dtype=float)
        n = self.t.size
        if self.lat.size != n or self.lon.size != n:
            raise ValueError("t, lat and lon must have the same length")
        for name in ("valid", "accuracy", "speed_kmh"):
            arr = getattr(self, name)
            if arr is not None:
                arr = np.asarray(arr, dtype=bool if name == "valid" else float)
                if arr.size != n:
                    raise ValueError(f"{name} must have the same length as t")
                setattr(self, name, arr)

    def __len__(self) -> int:
        return int(self.t.size)

    def subset(self, mask_or_idx) -> "Track":
        """A new Track with only the selected fixes (boolean mask or index array)."""
        sel = np.asarray(mask_or_idx)

        def pick(a):
            return None if a is None else a[sel]

        return Track(
            t=self.t[sel],
            lat=self.lat[sel],
            lon=self.lon[sel],
            valid=pick(self.valid),
            accuracy=pick(self.accuracy),
            speed_kmh=pick(self.speed_kmh),
            meta=dict(self.meta),
        )

    def with_coords(self, lat: np.ndarray, lon: np.ndarray) -> "Track":
        """Same fixes and times, new coordinates (used by smoothing filters)."""
        out = self.subset(np.arange(len(self)))
        out.lat = np.asarray(lat, dtype=float)
        out.lon = np.asarray(lon, dtype=float)
        return out
