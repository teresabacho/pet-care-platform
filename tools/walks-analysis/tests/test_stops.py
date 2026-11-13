import csv

import numpy as np
import pytest

from walks_analysis.stops import (
    APPROX_BEFORE,
    EXACT,
    EventWindow,
    Stop,
    StopParams,
    chance_hit_rate,
    detect_stops,
    event_covered,
    match_event,
    min_points_for,
    split_visits,
    stop_summary,
)
from walks_analysis.stops_experiment import run_synthetic
from walks_analysis.synthetic import straight_walk, walk_with_stops


def _overlaps(stop, true):
    return stop.start_t <= true[1] and stop.end_t >= true[0]


def test_noise_free_stops_are_found_with_right_times():
    s = walk_with_stops()  # stops of 60, 120, 30 s at 10 s sampling
    found = detect_stops(s.track, StopParams(eps_m=5, min_points=4))
    assert len(found) == 3
    for f, true in zip(found, s.stops):
        assert _overlaps(f, true)
        assert abs(f.duration_s - (true[1] - true[0])) <= 10  # within one sampling interval


def test_steady_walking_gives_no_stops_even_with_big_eps():
    # 5 km/h, 10 s -> ~14 m between fixes: within 20 m only the two neighbours (3 fixes).
    tr = straight_walk(length_m=1500, noise_m=0).track
    assert detect_stops(tr, StopParams(eps_m=20, min_points=4)) == []
    # min_points = 3 is too small: every walking fix becomes a core fix.
    assert len(detect_stops(tr, StopParams(eps_m=20, min_points=3))) >= 1


def test_passing_a_stop_again_later_is_not_merged_into_it():
    s = walk_with_stops(stops=[(500.0, 120.0)], length_m=1000, out_and_back=True)
    found = detect_stops(s.track, StopParams(eps_m=10, min_points=4))
    assert len(found) == 1
    assert _overlaps(found[0], s.stops[0])
    assert found[0].duration_s <= 130  # the second pass ~10 min later does not stretch the stop


def test_space_only_dbscan_chains_a_walk_that_revisits_places():
    # Out and back along one line: every place is passed twice, so with eps = 20 m every walking fix
    # has ~4-5 neighbours in space. Plain DBSCAN turns the walk into one long "stop"; the time
    # condition keeps only the real stop.
    s = walk_with_stops(stops=[(500.0, 120.0)], length_m=1000, out_and_back=True)
    plain = detect_stops(s.track, StopParams(eps_m=20, min_points=4, time_eps_s=None))
    assert max(f.duration_s for f in plain) > 600
    st = detect_stops(s.track, StopParams(eps_m=20, min_points=4, time_eps_s=60))
    assert any(_overlaps(f, s.stops[0]) for f in st)
    # Nothing long any more; at eps = 20 m the U-turn at the far end also looks like a short stop.
    assert len(st) <= 2 and max(f.duration_s for f in st) <= 200


def test_min_points_for_duration_and_sampling():
    assert [min_points_for(d, 10) for d in (20, 30, 50)] == [3, 4, 6]
    assert min_points_for(30, 4) == 9  # a phone at 4 s needs more fixes for the same 30 s
    assert min_points_for(5, 10) == 3


def test_stops_survive_moderate_noise():
    hits = 0
    for seed in range(1, 11):
        s = walk_with_stops(noise_m=3.0, seed=seed)
        found = detect_stops(s.track, StopParams(eps_m=10, min_points=4))
        hits += sum(any(_overlaps(f, t) for f in found) for t in s.stops[:2])  # the 60 and 120 s stops
    assert hits >= 18


def test_split_visits_by_index_and_time():
    t = np.arange(20) * 10.0
    idx = np.array([0, 1, 2, 5, 6, 12, 13])
    runs = split_visits(idx, t, max_gap_s=60, max_outside=2)
    assert [r.tolist() for r in runs] == [[0, 1, 2, 5, 6], [12, 13]]
    t2 = t.copy()
    t2[5:] += 100  # a time gap without missing indices
    assert [r.tolist() for r in split_visits(np.array([3, 4, 5, 6]), t2, 60, 2)] == [[3, 4], [5, 6]]


def _stop(a, b):
    return Stop(a, b, 5, 0, 1.0, 0.0, 0.0)


def test_match_event_with_tolerance():
    stops = [_stop(100, 200)]
    assert match_event(150, stops, EXACT)["hit"]
    assert match_event(250, stops, EXACT)["hit"]  # 50 s after the stop ends
    r = match_event(300, stops, EXACT)
    assert not r["hit"] and r["nearest_stop_s"] == 100
    # "somewhere before 900": a stop up to 600 s earlier counts
    assert match_event(790, stops, APPROX_BEFORE)["hit"]
    assert not match_event(900, stops, APPROX_BEFORE)["hit"]
    assert not match_event(150, [], EXACT)["hit"]


def test_chance_hit_rate_and_summary():
    stops = [_stop(100, 200)]
    rate = chance_hit_rate(stops, 0, 1000, EventWindow(0, 0), step_s=1)
    assert rate == pytest.approx(101 / 1001)
    rate = chance_hit_rate(stops, 0, 1000, EventWindow(50, 50), step_s=1)
    assert rate == pytest.approx(201 / 1001)
    s = stop_summary([_stop(100, 200), _stop(150, 300)], 0, 1000)
    assert s["stops"] == 2 and s["stop_time_share"] == pytest.approx(0.2)


def test_event_before_first_fix_is_not_evaluable():
    tr = straight_walk().track
    assert not event_covered(tr.t[0] - 95, tr, EXACT)  # like a toilet noted before the GPS fix
    assert event_covered(tr.t[0] - 30, tr, EXACT)


def test_public_dict_has_no_position():
    d = _stop(0, 10).public_dict()
    assert not any("lat" in k or "lon" in k or "centroid" in k for k in d)


def test_synthetic_stops_experiment_smoke(tmp_path):
    summary = run_synthetic(tmp_path)
    rows = list(csv.DictReader((tmp_path / "synthetic_stops.csv").open()))
    assert rows and not any("lat" in k or "lon" in k for k in rows[0])
    by = {(r["noise_m"], r["method"], r["eps_m"], r["min_stop_s"]): r for r in summary}
    assert by[(0.0, "ST-DBSCAN", 10.0, 30.0)]["recall"] == 1.0
    assert by[(0.0, "ST-DBSCAN", 10.0, 30.0)]["false_stops_mean"] == 0.0
