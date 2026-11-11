import csv

import numpy as np

from walks_analysis.experiment import run_synthetic
from walks_analysis.plots import privacy_mask


def test_privacy_mask_hides_points_near_private_points():
    lat = np.array([49.8, 49.8009, 49.802, 49.81])  # 0, ~100, ~222, ~1112 m north
    lon = np.full(4, 24.0)
    assert privacy_mask(lat, lon, [(49.8, 24.0)], 200).tolist() == [False, False, True, True]


def test_synthetic_experiment_smoke(tmp_path):
    summary = run_synthetic(tmp_path)
    assert (tmp_path / "synthetic-loops.png").exists()
    rows = list(csv.DictReader((tmp_path / "synthetic_loops.csv").open()))
    assert rows and "lat" not in rows[0] and "lon" not in rows[0]
    by = {(r["noise_m"], r["variant"]): r for r in summary}
    # Without noise the speed filter removes exactly the 4 jumps and the loop error is ~0.
    assert by[(0.0, "швидкість 20")]["removed_mean"] == 4
    assert abs(by[(0.0, "швидкість 20")]["distance_error_share_mean"]) < 0.01
    assert by[(0.0, "сирий")]["distance_error_share_mean"] > 1.0
