# walks-analysis

Analysis of real dog walks for the thesis: **track cleaning** (task G) and **DBSCAN stops** (task H).
Python, reads the local dev DB read-only.

## Setup

```bash
cd tools/walks-analysis
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/python -m pytest -q
```

The local stack must be running (Docker container `petcare-postgres`) and walks imported with the
devices CLI (`pnpm devices import-files …` / `import-api` / `pull-vps`). The DB is read through `docker exec … psql`, so no credentials are needed
(override with `PETCARE_PG_CONTAINER`, `PETCARE_PG_DB`, `PETCARE_PG_USER`).

## Local config (never committed)

Copy `config.example.json` to `local/config.json` (`local/` is git-ignored) and fill in:

- `walks` — one entry per walk: `device` (`devices.name`), `start` / `end` **with a UTC offset**,
  `kind` (`walk` or `reference`), and for reference walks `loop` + `laps`. Take walk times from
  your own walk log: a recording session is not automatically a walk
  (e.g. phone data recorded while walking around at home). `detect_walks()` splits a device's fixes at
  time gaps to help find candidates.
- `loops` — reference loops: `{"type": "stadium", "center": [lat, lon], "bearing_deg": …}` (a
  standard 400 m track, lane 1: 2 × 84.39 m + 2 × π × 36.80 m) or
  `{"type": "polyline", "points": [[lat, lon], …], "length_m": 400}`.
- `home` + `trim_m` — maps hide every fix closer than `trim_m` to home **and** to the first/last fix
  of each walk.

## Cleaning pipeline (`walks_analysis.clean`)

1. **Sanity:** drop fixes with `valid = false`, impossible / (0, 0) coordinates, repeated timestamps,
   and reported accuracy worse than 50 m (only when reported; the MT710 sends 0 = unknown).
2. **Speed filter:** drop a fix if reaching it from the last *accepted* fix needs more than
   `v_max_kmh`. One wild jump costs one fix. After more than 3 rejections in a row the filter
   re-anchors (the move is real, e.g. GPS re-acquired elsewhere), so a bad anchor cannot delete the
   rest of the walk. A bad first fix is checked against the next two.
3. **Median filter (optional):** centred running median of lat/lon (window 5). Removes zig-zag
   noise; does not drop fixes; cuts corners on tight bends.

### Why 20 km/h by default

A dog on a walk moves at the human's pace: walking 4–6 km/h, jogging with the dog ~8–12 km/h, and
owners who run with their dogs (canicross) can reach ~15–20 km/h. GPS noise adds apparent speed: with
σ ≈ 5 m per fix and a 10 s interval, the error of a 10 s step is typically ~9 m (~3 km/h) and ~17 m
(~6 km/h) at the 95th percentile. The platform is meant for other users too, so the default must not
throw away real running: 20 km/h drops only jumps of more than ~56 m in 10 s. (The first run used
15 km/h; the decision to raise it was taken on 2026-11-11 for that reason.) The experiment runs a sweep
(6 / 8 / 10 / 12 / 15 / 20 / 25 / 30 / ∞ km/h) to show how sensitive the result is. A product filter for
fast runners could go higher (25–30 km/h) or adapt to the reported speed — noted as future work.

## Metrics (`walks_analysis.metrics`)

- `cleaning_metrics` — fixes raw / kept / removed by reason, raw vs cleaned distance, max / median
  jump and implied speed before and after.
- `loop_metrics` — for a walk on a reference loop: distance of every fix to the loop polyline
  (mean / median / 95th percentile / max) and distance error against `loop length × laps`; laps are
  taken from the config or estimated from the track (net arc length along the loop).

Known bias: with a 10 s interval (~14 m between fixes) straight chords cut the 36.8 m bends, about
−1.4 m per 400 m lap even with perfect positions (`test_sparse_sampling_cuts_bends`).

## Stops (`walks_analysis.stops`, task H)

1. **DBSCAN** (scikit-learn) on cleaned fixes, distance = haversine in metres. By default with a time
   condition (spatio-temporal DBSCAN, as in ST-DBSCAN): two fixes are neighbours only if they are at
   most `eps_m` apart **and** at most `time_eps_s` = 60 s apart. Plain spatial DBSCAN
   (`time_eps_s=None`) is kept for comparison: on a walk that passes the same place again (a loop,
   out and back) the moving fixes become dense by themselves and chain into one long "stop".
2. Each cluster is cut into **visits** in time order (cut at a gap > 60 s or > 2 foreign fixes in
   between); a visit with at least `min_points` fixes is a stop.

`min_points` comes from a minimum stop duration: `min_points_for(30 s, 10 s) = 4`. It also acts as a
speed threshold: a steadily moving track is "dense" when v < 2·eps / ((min_points − 1)·dt), i.e. at
10 s and 4 fixes ~1.2 / 2.4 / 4.8 km/h for eps = 5 / 10 / 20 m. So eps = 20 m counts slow walking as
stopping, and eps = 5 m is smaller than the GPS scatter of a standing tracker. Default: eps = 10 m,
30 s, `time_eps_s` = 60 s.

Validation against `toilet_events`: an event counts as a hit when a stop overlaps
[t − 60 s, t + 60 s]; a journal time marked «approx» ("somewhere before 21:15") uses
[t − 10 min, t + 60 s]. Events with no fix inside the window (e.g. before the first GPS fix) are
"not evaluable". Every hit rate is shown next to the **chance rate** — the share of walk moments
at which the same window would hit a stop by accident.

```bash
.venv/bin/python -m walks_analysis.stops_experiment --out out/walk-stops
```

Writes `real_stops_summary.csv`, `real_stops.csv` (times, durations, radius — no positions),
`real_toilets.csv`, `real_toilet_hits.csv`, `synthetic_stops*.csv`, `run-info.json`. Stop centroids
go only to `local/stops/<out name>.csv` (git-ignored) for later maps with a privacy zone.

## API for other analyses

```python
from walks_analysis import load_clean_walk, CleanParams
res = load_clean_walk("2026-11-10-evening", CleanParams(v_max_kmh=20))
res.cleaned   # Track: t (unix s), lat, lon, speed_kmh, ...
res.reasons   # why each raw fix was removed ("" = kept)

from walks_analysis.stops import StopParams, detect_stops
stops = detect_stops(res.cleaned, StopParams(eps_m=10, min_points=4))  # start_t, end_t, duration_s, ...
```

## Experiment

```bash
.venv/bin/python -m walks_analysis.experiment --out out/track-speed-filter
```

Writes CSV / JSON / PNG to `out/` (git-ignored): `real_sweep.csv`, `real_variants.csv`,
`real_loops.csv` (reference walks only), `synthetic_loops.csv`, `synthetic_summary.csv`,
`run-info.json`, maps and charts. CSVs hold no coordinates. `--synthetic-only` skips the DB.
