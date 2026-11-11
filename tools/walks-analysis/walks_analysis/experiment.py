"""Experiment [G]: speed filter (+ median variant) on real walks and on synthetic 400 m loops.

    .venv/bin/python -m walks_analysis.experiment --out out/track-speed-filter

Writes CSV / JSON / PNG into --out. CSVs hold no coordinates; maps are trimmed (see plots.py).
"""

from __future__ import annotations

import argparse
import csv
import json
import platform
import subprocess
from pathlib import Path

import matplotlib
import numpy as np

from .clean import CleanParams, clean_track, median_smooth
from .geo import haversine_m
from .load import DEFAULT_CONFIG, load_config, load_walk
from .metrics import cleaning_metrics, loop_metrics
from .plots import plot_map, plot_step_speeds, plot_sweep, plot_synthetic
from .synthetic import loop_walk

THRESHOLDS = [6.0, 8.0, 10.0, 12.0, 15.0, 20.0, 25.0, 30.0, float("inf")]
DEFAULT_V = 15.0
MEDIAN_WINDOW = 5
NOISE_LEVELS = [0.0, 3.0, 5.0, 8.0]
SEEDS = list(range(1, 11))


def _write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        return
    keys = list(dict.fromkeys(k for r in rows for k in r))
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        for r in rows:
            w.writerow({k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()})


def _variants(v: float = DEFAULT_V):
    return {
        "сирий": None,
        f"швидкість {v:g}": CleanParams(v_max_kmh=v),
        f"швидкість {v:g} + медіана {MEDIAN_WINDOW}": CleanParams(v_max_kmh=v, median_window=MEDIAN_WINDOW),
        f"лише медіана {MEDIAN_WINDOW}": CleanParams(v_max_kmh=float("inf"), median_window=MEDIAN_WINDOW),
    }


def run_real(cfg, out: Path) -> dict:
    sweep_rows, variant_rows, loop_rows, info = [], [], [], {}
    for spec in cfg.walks:
        track = load_walk(spec)
        if len(track) < 3:
            info[spec.id] = {"skipped": f"only {len(track)} fixes"}
            continue
        for v in THRESHOLDS:
            m = cleaning_metrics(clean_track(track, CleanParams(v_max_kmh=v)))
            sweep_rows.append({"walk": spec.id, "device": spec.device, "kind": spec.kind, "v_max_kmh": v, **m})
        for name, p in _variants().items():
            res = clean_track(track, p or CleanParams(v_max_kmh=float("inf"), max_accuracy_m=float("inf")))
            m = cleaning_metrics(res)
            variant_rows.append({"walk": spec.id, "variant": name, **m})
            if spec.kind == "reference" and spec.loop in cfg.loops:
                lm = loop_metrics(res.cleaned, cfg.loops[spec.loop], spec.laps)
                loop_rows.append({"walk": spec.id, "variant": name, **lm})

        res = clean_track(track, CleanParams(v_max_kmh=DEFAULT_V))
        private = [res.raw.lat[0], res.raw.lon[0]], [res.raw.lat[-1], res.raw.lon[-1]]
        private = [tuple(p) for p in private] + ([cfg.home] if cfg.home else [])
        smoothed = median_smooth(res.cleaned, MEDIAN_WINDOW)
        map_info = plot_map(res, private, cfg.home_trim_m, out / f"map-{spec.id}.png",
                            f"{spec.id}: сирий і очищений трек\n(поріг {DEFAULT_V:g} км/год, медіана {MEDIAN_WINDOW})", smoothed)
        rows = [r for r in sweep_rows if r["walk"] == spec.id]
        plot_sweep(rows, out / f"sweep-{spec.id}.png", f"Прогулянка {spec.id}: чутливість до порогу швидкості")
        d = haversine_m(track.lat[:-1], track.lon[:-1], track.lat[1:], track.lon[1:])
        dt = np.diff(track.t)
        speeds = d / np.where(dt > 0, dt, np.nan) * 3.6
        plot_step_speeds(speeds, [10, 15, 20], out / f"step-speeds-{spec.id}.png",
                         f"Прогулянка {spec.id}: швидкості між сусідніми точками")
        dev_speed = track.speed_kmh[np.isfinite(track.speed_kmh)] if track.speed_kmh is not None else np.array([])
        info[spec.id] = {
            "device": spec.device, "kind": spec.kind, "fixes": len(track),
            "interval_median_s": float(np.median(dt)), "interval_max_s": float(np.max(dt)),
            "implied_kmh_p50_p95_p99_max": [float(x) for x in np.nanpercentile(speeds, [50, 95, 99, 100])],
            "device_speed_kmh_p95_max": [float(x) for x in np.percentile(dev_speed, [95, 100])] if dev_speed.size else None,
            "accuracy_reported": bool(track.accuracy is not None and np.any(np.nan_to_num(track.accuracy) > 0)),
            "map": map_info,
        }
    _write_csv(out / "real_sweep.csv", sweep_rows)
    _write_csv(out / "real_variants.csv", variant_rows)
    _write_csv(out / "real_loops.csv", loop_rows)
    return info


def run_synthetic(out: Path) -> list[dict]:
    rows = []
    for noise in NOISE_LEVELS:
        for seed in SEEDS:
            s, loop = loop_walk(laps=3, noise_m=noise, jumps=4, jump_m=200, seed=seed)  # 4 of ~130 fixes ≈ 3 %
            for name, p in _variants().items():
                tr = s.track if p is None else clean_track(s.track, p).cleaned
                lm = loop_metrics(tr, loop, laps=3)
                removed = 0 if p is None else len(s.track) - len(tr)
                rows.append({"noise_m": noise, "seed": seed, "variant": name, "fixes": len(s.track),
                             "jumps_injected": len(s.jump_idx), "removed": removed, **lm})
    _write_csv(out / "synthetic_loops.csv", rows)
    summary = []
    for noise in NOISE_LEVELS:
        for name in _variants():
            rs = [r for r in rows if r["noise_m"] == noise and r["variant"] == name]
            summary.append({
                "noise_m": noise, "variant": name, "runs": len(rs),
                "removed_mean": float(np.mean([r["removed"] for r in rs])),
                "distance_error_m_mean": float(np.mean([r["distance_error_m"] for r in rs])),
                "distance_error_share_mean": float(np.mean([r["distance_error_share"] for r in rs])),
                "dev_mean_m_mean": float(np.mean([r["dev_mean_m"] for r in rs])),
                "dev_p95_m_mean": float(np.mean([r["dev_p95_m"] for r in rs])),
            })
    _write_csv(out / "synthetic_summary.csv", summary)
    plot_synthetic(summary, out / "synthetic-loops.png")
    return summary


def _git_sha() -> str:
    try:
        sha = subprocess.run(["git", "rev-parse", "--short", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "--", "."], capture_output=True, text=True).stdout.strip()
        return sha + ("-dirty" if dirty else "")
    except Exception:  # noqa: BLE001
        return "unknown"


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--config", default=str(DEFAULT_CONFIG))
    ap.add_argument("--out", default="out/track-speed-filter")
    ap.add_argument("--synthetic-only", action="store_true")
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    info = {"commit": _git_sha(), "python": platform.python_version(), "numpy": np.__version__,
            "matplotlib": matplotlib.__version__, "thresholds_kmh": THRESHOLDS, "default_v_kmh": DEFAULT_V,
            "median_window": MEDIAN_WINDOW, "noise_levels_m": NOISE_LEVELS, "seeds": SEEDS,
            "params": CleanParams(v_max_kmh=DEFAULT_V).as_dict()}
    if not a.synthetic_only:
        info["real"] = run_real(load_config(a.config), out)
    run_synthetic(out)
    (out / "run-info.json").write_text(json.dumps(info, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    print(f"written to {out}")


if __name__ == "__main__":
    main()
