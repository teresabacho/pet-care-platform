"""Export synthetic tracks + the stops / cleaning this Python code finds, as a JSON fixture for the
TypeScript port in the API (`apps/api/src/modules/devices/analysis`). Synthetic data near Lviv only.

    .venv/bin/python -m walks_analysis.parity_fixture ../../apps/api/src/modules/devices/analysis/fixtures/stops-parity.json
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from .clean import CleanParams, clean_track
from .stops import StopParams, detect_stops, min_points_for
from .synthetic import loop_walk, straight_walk, walk_with_stops


def _track(tr) -> dict:
    return {"t": [float(x) for x in tr.t], "lat": [float(x) for x in tr.lat], "lon": [float(x) for x in tr.lon]}


def _stops(tr, params: StopParams) -> list[dict]:
    return [{"start_t": s.start_t, "end_t": s.end_t, "n_points": s.n_points, "radius_m": s.radius_m,
             "lat": s.centroid_lat, "lon": s.centroid_lon} for s in detect_stops(tr, params)]


def build() -> dict:
    p = StopParams(eps_m=10.0, min_points=min_points_for(30.0, 10.0), time_eps_s=60.0)
    cases = {
        "stops-60-120-30-out-and-back": walk_with_stops(out_and_back=True).track,
        "stops-noise-3m-seed-1": walk_with_stops(out_and_back=True, noise_m=3.0, seed=1).track,
        "stops-noise-3m-seed-7": walk_with_stops(out_and_back=True, noise_m=3.0, seed=7).track,
        "four-loops": loop_walk(laps=4.0)[0].track,
        "four-loops-noise-3m": loop_walk(laps=4.0, noise_m=3.0, seed=2)[0].track,
    }
    out = {"params": p.as_dict(), "stops": {}, "cleaning": {}}
    for name, tr in cases.items():
        out["stops"][name] = {"track": _track(tr), "expected": _stops(tr, p)}
    jumpy = straight_walk(length_m=1500, noise_m=2.0, jumps=5, seed=3).track
    res = clean_track(jumpy, CleanParams())
    out["cleaning"]["straight-with-jumps"] = {"track": _track(jumpy), "kept": [bool(k) for k in res.kept_mask]}
    return out


def main(argv=None) -> None:
    argv = argv if argv is not None else sys.argv[1:]
    path = Path(argv[0])
    path.write_text(json.dumps(build(), indent=None, separators=(",", ":")) + "\n")
    data = json.loads(path.read_text())
    for name, c in data["stops"].items():
        print(name, "fixes", len(c["track"]["t"]), "stops", [round(s["end_t"] - s["start_t"]) for s in c["expected"]])
    print("cleaning kept", sum(data["cleaning"]["straight-with-jumps"]["kept"]), "of",
          len(data["cleaning"]["straight-with-jumps"]["kept"]))


if __name__ == "__main__":
    main()
