"""Experiment [H]: DBSCAN stops on real walks, validated on «toilet» events, plus synthetic stops.

    .venv/bin/python -m walks_analysis.stops_experiment --out out/walk-stops

Files in --out hold no coordinates. Stop centroids go only to `local/stops/<out name>.csv`
(git-ignored), for later maps with a privacy zone.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import sklearn

from .clean import CleanParams, clean_track
from .experiment import _git_sha, _write_csv
from .load import DEFAULT_CONFIG, TOOL_DIR, load_config, load_toilet_events, load_walk
from .stops import (APPROX_BEFORE, EXACT, StopParams, chance_hit_rate, detect_stops, event_covered, match_event,
                    min_points_for, stop_summary)
from .synthetic import walk_with_stops

EPS_M = [5.0, 10.0, 20.0]
MIN_STOP_S = [20.0, 30.0, 50.0]  # -> min_points 3 / 4 / 6 at 10 s sampling
TIME_EPS_S = 60.0
METHODS = {"DBSCAN": None, "ST-DBSCAN": TIME_EPS_S}  # space only vs space + time
V_MAX = 20.0
MEDIAN_WINDOW = 5
CLEANING = {
    "швидкість 20": CleanParams(v_max_kmh=V_MAX),
    "швидкість 20 + медіана 5": CleanParams(v_max_kmh=V_MAX, median_window=MEDIAN_WINDOW),
}
# Times in the files are local wall-clock times, like the journal (zone from EXPORT_TIME_ZONE).
TZ = ZoneInfo(os.environ.get("EXPORT_TIME_ZONE", "Europe/Kyiv"))
NOISE_LEVELS = [0.0, 3.0, 5.0, 8.0]
SEEDS = list(range(1, 11))


def _hhmmss(t: float) -> str:
    return datetime.fromtimestamp(t, TZ).strftime("%H:%M:%S")


def _grid(interval_s: float = 10.0):
    for variant, cp in CLEANING.items():
        for method, teps in METHODS.items():
            for eps in EPS_M:
                for ms in MIN_STOP_S:
                    yield variant, method, ms, StopParams(eps_m=eps, min_points=min_points_for(ms, interval_s), time_eps_s=teps)


def run_real(cfg, out: Path, private_csv: Path) -> dict:
    summary, stop_rows, event_rows, private_rows, info = [], [], [], [], {}
    for spec in cfg.walks:
        raw = load_walk(spec)
        if len(raw) < 3:
            info[spec.id] = {"skipped": f"only {len(raw)} fixes"}
            continue
        events = load_toilet_events(spec.device, spec.start, spec.end) if spec.kind == "walk" else []
        info[spec.id] = {"device": spec.device, "kind": spec.kind, "fixes": len(raw),
                         "first_fix": _hhmmss(raw.t[0]), "last_fix": _hhmmss(raw.t[-1]),
                         "interval_median_s": float(np.median(np.diff(raw.t))),
                         "toilet_events": len(events)}
        cleaned = {v: clean_track(raw, cp).cleaned for v, cp in CLEANING.items()}
        for variant, method, min_stop_s, sp in _grid(float(np.median(np.diff(raw.t)))):
            tr = cleaned[variant]
            t0, t1 = float(tr.t[0]), float(tr.t[-1])
            stops = detect_stops(tr, sp)
            key = {"walk": spec.id, "kind": spec.kind, "device": spec.device, "variant": variant, "method": method,
                   "eps_m": sp.eps_m, "min_stop_s": min_stop_s, "min_points": sp.min_points}
            summary.append({**key, "fixes": len(tr), **stop_summary(stops, t0, t1)})
            for i, s in enumerate(stops):
                pub = s.public_dict()
                stop_rows.append({**key, "stop": i + 1, "start": _hhmmss(s.start_t), "end": _hhmmss(s.end_t),
                                  **{k: v for k, v in pub.items() if k not in ("start_t", "end_t")}})
                private_rows.append({**key, "stop": i + 1, "start": _hhmmss(s.start_t), "end": _hhmmss(s.end_t),
                                     "duration_s": s.duration_s, "n_points": s.n_points,
                                     "centroid_lat": s.centroid_lat, "centroid_lon": s.centroid_lon})
            for ev in events:
                win = APPROX_BEFORE if ev.approximate else EXACT
                covered = event_covered(ev.t, tr, win)
                m = match_event(ev.t, stops, win) if covered else {"hit": None, "nearest_stop_s": float("nan")}
                event_rows.append({**key, "event": _hhmmss(ev.t), "approximate": ev.approximate,
                                   "window_before_s": win.before_s, "window_after_s": win.after_s,
                                   "covered": covered, **m,
                                   "chance_hit_rate": chance_hit_rate(stops, t0, t1, win),
                                   # the same event judged with the strict ±60 s window, for comparison
                                   "hit_exact_window": match_event(ev.t, stops, EXACT)["hit"] if covered else None,
                                   "chance_exact_window": chance_hit_rate(stops, t0, t1, EXACT),
                                   "first_fix_after_event_s": float(tr.t[0] - ev.t)})
    _write_csv(out / "real_stops_summary.csv", summary)
    _write_csv(out / "real_stops.csv", stop_rows)
    _write_csv(out / "real_toilets.csv", event_rows)
    _write_csv(out / "real_toilet_hits.csv", _hit_table(event_rows))
    private_csv.parent.mkdir(parents=True, exist_ok=True)
    _write_csv(private_csv, private_rows)
    return info


def _hit_table(event_rows: list[dict]) -> list[dict]:
    """Per parameter set: hits among evaluable exact events and among approximate ones."""
    rows = []
    for variant, method, min_stop_s, sp in _grid():
        rs = [r for r in event_rows if r["variant"] == variant and r["method"] == method
              and r["eps_m"] == sp.eps_m and r["min_stop_s"] == min_stop_s]
        row = {"variant": variant, "method": method, "eps_m": sp.eps_m, "min_stop_s": min_stop_s}
        for label, approx in (("exact", False), ("approx", True)):
            sel = [r for r in rs if r["approximate"] == approx]
            ev = [r for r in sel if r["covered"]]
            row[f"{label}_events"] = len(sel)
            row[f"{label}_evaluable"] = len(ev)
            row[f"{label}_hits"] = sum(1 for r in ev if r["hit"])
            row[f"{label}_chance_mean"] = float(np.mean([r["chance_hit_rate"] for r in ev])) if ev else float("nan")
        rows.append(row)
    return rows


def _overlap(a: tuple[float, float], b: tuple[float, float]) -> bool:
    return a[0] <= b[1] and a[1] >= b[0]


def run_synthetic(out: Path) -> list[dict]:
    """Known stops (60 / 120 / 30 s) on a 1.5 km out-and-back walk at 5 km/h, 10 s sampling.

    The way back passes the stop places again without stopping (a revisit)."""
    rows = []
    for noise in NOISE_LEVELS:
        for seed in SEEDS:
            s = walk_with_stops(noise_m=noise, out_and_back=True, seed=seed)
            for method, teps in METHODS.items():
                for eps in EPS_M:
                    for ms in MIN_STOP_S:
                        found = detect_stops(s.track, StopParams(eps_m=eps, min_points=min_points_for(ms, 10.0), time_eps_s=teps))
                        spans = [(f.start_t, f.end_t) for f in found]
                        tp_true = sum(any(_overlap(ts, fs) for fs in spans) for ts in s.stops)
                        tp_found = sum(any(_overlap(fs, ts) for ts in s.stops) for fs in spans)
                        rows.append({"noise_m": noise, "seed": seed, "method": method, "eps_m": eps, "min_stop_s": ms,
                                     "true_stops": len(s.stops), "found_stops": len(found),
                                     "true_found": tp_true, "false_stops": len(found) - tp_found,
                                     "found_30s": int(any(_overlap(s.stops[2], fs) for fs in spans)),
                                     "max_stop_s": max((f.duration_s for f in found), default=0.0)})
    _write_csv(out / "synthetic_stops.csv", rows)
    summary = []
    for noise in NOISE_LEVELS:
        for method in METHODS:
            for eps in EPS_M:
                for ms in MIN_STOP_S:
                    rs = [r for r in rows if r["noise_m"] == noise and r["method"] == method
                          and r["eps_m"] == eps and r["min_stop_s"] == ms]
                    summary.append({
                        "noise_m": noise, "method": method, "eps_m": eps, "min_stop_s": ms, "runs": len(rs),
                        "recall": sum(r["true_found"] for r in rs) / sum(r["true_stops"] for r in rs),
                        "recall_30s": float(np.mean([r["found_30s"] for r in rs])),
                        "false_stops_mean": float(np.mean([r["false_stops"] for r in rs])),
                        "found_stops_mean": float(np.mean([r["found_stops"] for r in rs])),
                        "max_stop_s_mean": float(np.mean([r["max_stop_s"] for r in rs])),
                    })
    _write_csv(out / "synthetic_stops_summary.csv", summary)
    return summary


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--config", default=str(DEFAULT_CONFIG))
    ap.add_argument("--out", default="out/walk-stops")
    ap.add_argument("--synthetic-only", action="store_true")
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    info = {"commit": _git_sha(), "python": platform.python_version(), "numpy": np.__version__,
            "scikit_learn": sklearn.__version__, "eps_m": EPS_M, "min_stop_s": MIN_STOP_S, "methods_time_eps_s": METHODS,
            "cleaning": {k: v.as_dict() for k, v in CLEANING.items()},
            "stop_params_other": {k: v for k, v in StopParams().as_dict().items() if k not in ("eps_m", "min_points", "time_eps_s")},
            "windows_s": {"exact": [EXACT.before_s, EXACT.after_s], "approximate": [APPROX_BEFORE.before_s, APPROX_BEFORE.after_s]},
            "synthetic": {"noise_levels_m": NOISE_LEVELS, "seeds": SEEDS}, "timezone": str(TZ)}
    if not a.synthetic_only:
        info["real"] = run_real(load_config(a.config), out, TOOL_DIR / "local" / "stops" / f"{out.name}.csv")
    run_synthetic(out)
    (out / "run-info.json").write_text(json.dumps(info, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    print(f"written to {out}")


if __name__ == "__main__":
    main()
