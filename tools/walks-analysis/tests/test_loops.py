import numpy as np
import pytest

from walks_analysis.clean import CleanParams, clean_track
from walks_analysis.loops import loop_from_config, stadium_loop
from walks_analysis.metrics import estimate_laps, loop_metrics
from walks_analysis.synthetic import LVIV, loop_walk


def test_stadium_is_400m():
    loop = stadium_loop("s", LVIV, bearing_deg=40)
    assert loop.length_m == pytest.approx(400.0, abs=0.01)
    assert loop.polyline_length_m() == pytest.approx(400.0, abs=0.1)


def test_perfect_walk_on_loop_has_zero_error():
    # Dense sampling (1 s): the polyline through the fixes is the loop itself.
    s, loop = loop_walk(laps=3, noise_m=0, interval_s=1)
    m = loop_metrics(s.track, loop, laps=3)
    assert m["dev_max_m"] < 0.05
    assert m["distance_error_m"] == pytest.approx(0, abs=0.2)
    assert m["reference_distance_m"] == pytest.approx(1200, abs=0.1)


def test_sparse_sampling_cuts_bends():
    # At 10 s (~14 m between fixes) chords cut the 36.8 m bends: ~L^3/(24 R^2) per chord,
    # ~1.4 m per lap. A known, small, negative bias of the distance metric.
    s, loop = loop_walk(laps=3, noise_m=0, interval_s=10)
    err = loop_metrics(s.track, loop, laps=3)["distance_error_m"]
    assert -6 < err < -2


@pytest.mark.parametrize("laps", [1, 2, 3, 5])
def test_laps_are_estimated(laps):
    s, loop = loop_walk(laps=laps, noise_m=3, seed=laps)
    assert estimate_laps(s.track, loop) == pytest.approx(laps, abs=0.1)
    assert loop_metrics(s.track, loop)["laps"] == laps


def test_outer_lane_offset_shows_as_deviation():
    s, loop = loop_walk(laps=2, offset_m=5.0, interval_s=1)
    m = loop_metrics(s.track, loop, laps=2)
    assert m["dev_median_m"] == pytest.approx(5.0, abs=0.05)
    # Outer lane is longer: 2 laps x 2*pi*5 m extra.
    assert m["distance_error_m"] == pytest.approx(2 * 2 * np.pi * 5, abs=0.5)


def test_noise_and_jumps_on_loop_cleaning_reduces_error():
    s, loop = loop_walk(laps=3, noise_m=3, jumps=6, jump_m=200, seed=11)
    raw = loop_metrics(s.track, loop, laps=3)
    res = clean_track(s.track, CleanParams(v_max_kmh=15))
    clean = loop_metrics(res.cleaned, loop, laps=3)
    assert set(np.flatnonzero(~res.kept_mask)) == set(s.jump_idx)
    assert raw["dev_p95_m"] > 50
    assert clean["dev_p95_m"] < 8
    assert abs(clean["distance_error_m"]) < abs(raw["distance_error_m"]) / 5


def test_polyline_loop_config_closes_ring():
    loop = loop_from_config("sq", {"type": "polyline", "points": [[49.8, 24.0], [49.801, 24.0], [49.801, 24.001]]})
    assert loop.lat[0] == loop.lat[-1] and loop.lon[0] == loop.lon[-1]
