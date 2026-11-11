import numpy as np
import pytest

from walks_analysis.clean import (
    ACCURACY, DUPLICATE, INVALID, SPEED, CleanParams, clean_track, median_smooth, speed_filter,
)
from walks_analysis.geo import haversine_m, path_length_m
from walks_analysis.metrics import cleaning_metrics
from walks_analysis.synthetic import straight_walk
from walks_analysis.track import Track


def test_haversine_one_degree_latitude():
    assert haversine_m(49.8, 24.0, 50.8, 24.0) == pytest.approx(111_195, rel=1e-3)


def test_clean_straight_walk_keeps_everything_and_distance_is_exact():
    s = straight_walk(length_m=1000, speed_kmh=5, interval_s=10)
    res = clean_track(s.track, CleanParams(v_max_kmh=15))
    assert res.removed_count() == 0
    assert path_length_m(res.cleaned.lat, res.cleaned.lon) == pytest.approx(1000, abs=1.0)


def test_injected_jumps_are_removed_and_distance_recovered():
    s = straight_walk(length_m=2000, speed_kmh=5, interval_s=10, jumps=5, jump_m=300, seed=7)
    raw_d = path_length_m(s.track.lat, s.track.lon)
    assert raw_d > 4000  # each jump adds ~600 m (there and back)
    res = clean_track(s.track, CleanParams(v_max_kmh=15))
    removed = np.flatnonzero(res.reasons == SPEED)
    assert set(removed) == set(s.jump_idx)  # exactly the jumps, nothing else
    m = cleaning_metrics(res)
    assert m["clean_distance_m"] == pytest.approx(2000, rel=0.01)
    assert m["raw_max_jump_m"] > 290
    assert m["clean_max_jump_m"] < 30  # one skipped fix = a double step (~28 m)


def test_one_jump_costs_one_point_not_two():
    s = straight_walk(length_m=300, interval_s=10)
    lat = s.track.lat.copy()
    lat[10] += 0.003  # ~330 m north
    keep = speed_filter(Track(s.track.t, lat, s.track.lon), v_max_kmh=15)
    assert np.flatnonzero(~keep).tolist() == [10]


def test_bad_first_fix_is_dropped():
    s = straight_walk(length_m=300, interval_s=10)
    lat = s.track.lat.copy()
    lat[0] += 0.005
    keep = speed_filter(Track(s.track.t, lat, s.track.lon), v_max_kmh=15)
    assert np.flatnonzero(~keep).tolist() == [0]


def test_real_relocation_reanchors_instead_of_deleting_rest():
    # After fix 10 the whole track is 1 km away (e.g. GPS reacquired): only a few fixes are lost.
    s = straight_walk(length_m=1000, interval_s=10)
    lat = s.track.lat.copy()
    lat[10:] += 0.009
    keep = speed_filter(Track(s.track.t, lat, s.track.lon), v_max_kmh=15, max_consecutive_drops=3)
    assert np.sum(~keep) == 3
    assert keep[-20:].all()


def test_threshold_matters():
    # 20 km/h running segment: removed at 15 km/h, kept at 25 km/h.
    s = straight_walk(length_m=1000, speed_kmh=20, interval_s=10)
    assert speed_filter(s.track, 25).all()
    assert not speed_filter(s.track, 15).all()


def test_sanity_invalid_duplicate_accuracy():
    s = straight_walk(length_m=300, interval_s=10)
    tr = s.track
    t = tr.t.copy()
    t[5] = t[4]  # duplicate timestamp
    valid = np.ones(len(tr), bool)
    valid[2] = False
    acc = np.zeros(len(tr))  # 0 = not reported -> kept
    acc[8] = 120.0
    acc[9] = 10.0
    res = clean_track(Track(t, tr.lat, tr.lon, valid=valid, accuracy=acc), CleanParams(max_accuracy_m=50))
    assert res.reasons[2] == INVALID
    assert res.reasons[5] == DUPLICATE
    assert res.reasons[8] == ACCURACY
    assert res.reasons[9] == ""
    assert res.removed_count() == 3


def test_unsorted_input_is_sorted():
    s = straight_walk(length_m=300, interval_s=10)
    idx = np.random.default_rng(0).permutation(len(s.track))
    res = clean_track(s.track.subset(idx))
    assert np.all(np.diff(res.cleaned.t) > 0)
    assert res.removed_count() == 0


def test_median_filter_reduces_noise_distance():
    s = straight_walk(length_m=1000, interval_s=10, noise_m=5, seed=3)
    raw_d = path_length_m(s.track.lat, s.track.lon)
    sm = median_smooth(s.track, 5)
    sm_d = path_length_m(sm.lat, sm.lon)
    assert raw_d > 1100  # noise inflates distance
    assert abs(sm_d - 1000) < abs(raw_d - 1000)
    assert len(sm) == len(s.track)


def test_median_window_must_be_odd():
    s = straight_walk(length_m=100)
    with pytest.raises(ValueError):
        median_smooth(s.track, 4)
