"""Analysis of real dog walks: track cleaning (task G) and, later, stops (task H).

Public API for other analyses:

    from walks_analysis import load_config, load_clean_walk, CleanParams
    res = load_clean_walk("2026-11-10-evening")   # walk id from local/config.json
    res.cleaned  # Track with cleaned fixes (t, lat, lon, ...)
"""

from .clean import CleanParams, CleanResult, clean_track, median_smooth, speed_filter
from .load import Config, WalkSpec, detect_walks, load_clean_walk, load_config, load_positions, load_walk
from .loops import Loop, loop_from_config, stadium_loop
from .metrics import cleaning_metrics, estimate_laps, loop_metrics
from .track import Track

__all__ = [
    "CleanParams", "CleanResult", "Config", "Loop", "Track", "WalkSpec",
    "clean_track", "cleaning_metrics", "detect_walks", "estimate_laps", "load_clean_walk",
    "load_config", "load_positions", "load_walk", "loop_from_config", "loop_metrics",
    "median_smooth", "speed_filter", "stadium_loop",
]
