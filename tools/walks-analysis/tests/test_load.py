import json

import numpy as np
import pytest

from walks_analysis.load import detect_walks, load_config
from walks_analysis.track import Track


def test_detect_walks_by_gaps():
    t = np.concatenate([np.arange(0, 1800, 10), 5000 + np.arange(0, 600, 10), 9000 + np.arange(0, 50, 10)])
    tr = Track(t, np.full(t.size, 49.8), np.full(t.size, 24.0))
    segs = detect_walks(tr, gap_s=600, min_points=30, min_duration_s=300)
    assert segs == [(0.0, 1790.0), (5000.0, 5590.0)]  # the last 5-fix piece is too short


def test_load_example_config(tmp_path):
    from pathlib import Path

    cfg = load_config(Path(__file__).resolve().parent.parent / "config.example.json")
    assert cfg.walk("ref-1").laps == 3
    assert cfg.loops["stadium-a"].length_m == pytest.approx(400, abs=0.01)
    assert cfg.home == (49.8, 24.0)


def test_times_need_offset(tmp_path):
    p = tmp_path / "c.json"
    p.write_text(json.dumps({"walks": [{"id": "w", "device": "d", "start": "2026-11-10T21:00:00", "end": "2026-11-10T22:00:00"}]}))
    with pytest.raises(ValueError):
        load_config(p)
