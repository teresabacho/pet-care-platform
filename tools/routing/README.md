# Routing experiments (sitter day route, VRPTW)

Scripts for the route-optimisation research. The algorithms live in
`apps/api/src/modules/routing/` (pure TypeScript, no Nest / DB), so the API can reuse them;
this package only holds the command-line experiment drivers.

## 1. Road data (OSRM, Lviv)

```bash
tools/routing/prepare-osrm.sh                              # Geofabrik Ukraine → Lviv bbox → OSRM car + foot
docker compose --profile routing up -d osrm osrm-foot      # car :5100, foot :5101
```

Data goes to `data/osrm/` (gitignored); `data/osrm/MANIFEST.txt` records the source file,
checksums, bbox and the OSRM image. Ports avoid 5000 (used by macOS AirPlay).
Override with `OSRM_DATA_DIR`, `OSRM_CAR_PORT`, `OSRM_FOOT_PORT`, `OSRM_CAR_URL`, `OSRM_FOOT_URL`.

The default profile is **car**: a sitter with 5–20 clients a day spread over several districts
drives between them; on foot, crossing the city takes over an hour per leg. The foot graph is
prepared too, for a "neighbourhood sitter" scenario.

## 2. Commands

```bash
pnpm --filter @pet-care/routing-experiments matrix -- --n 5 --seed 1          # N×N time/distance matrix
pnpm --filter @pet-care/routing-experiments generate -- --sizes 5,10,20 --days 10 --seed 2026 --scenario realistic
pnpm --filter @pet-care/routing-experiments greedy -- --in data/routing/instances/car/realistic --out data/routing/results/realistic/greedy
pnpm --filter @pet-care/routing-experiments check -- --instances <dir> --solutions <dir>/solutions   # re-score with evaluateRoute()
tools/routing/run-comparison.sh                # everything below: both scenarios, greedy + OR-Tools 1 s / 10 s, tables, charts
```

Scenarios (`--scenario`, decision OI-019 «в»): `overloaded` — generator defaults (walks 30/45/60 min,
20 clients do not fit into the shift; same ids as the 2026-11-10 greedy baseline); `realistic` —
the same points and windows with walks 20/25/30 min (ids end in `-r`). Instances go to
`data/routing/instances/<profile>/<scenario>/`.

## 2a. OR-Tools solver (Python)

```bash
python3 -m venv tools/routing/ortools/.venv
tools/routing/ortools/.venv/bin/pip install -r tools/routing/ortools/requirements.txt
cd tools/routing/ortools
.venv/bin/python -m vrptw_ortools.cli --in data/routing/instances/car/realistic/lviv-n20-s22026-r.json   # → stdout
.venv/bin/python -m vrptw_ortools.cli --in data/routing/instances/car/realistic \
    --out data/routing/results/realistic/ortools-10s --time-limit 10 --exact
.venv/bin/python -m pytest                       # unit tests
.venv/bin/python -m vrptw_ortools.compare        # tables + PNG charts → data/routing/comparison
```

Paths are relative to the repo root. Model: one vehicle, "Time" dimension (cumul = start of the walk),
hard window start, soft window end (`--lateness-weight`, default 100 per second), soft shift end
(`--overtime-weight`, 100), arc cost = travel time; first solution `PATH_CHEAPEST_ARC`, then
`GUIDED_LOCAL_SEARCH` until `--time-limit`. OR-Tools routing has no random seed: the search is
deterministic, only the number of iterations within the time limit depends on machine speed
(`--solution-limit` gives a speed-independent stop). `--exact` enumerates all orders for n ≤ 8 as a
reference optimum. `--violation-penalty-min N` adds a fixed cost per late client worth N minutes of
lateness (each client becomes an on-time node with a hard window end and a late node, exactly one
visited; arcs into the late node cost the penalty); this model has twice the nodes and needs ~10 s for
20 clients. The solution JSON has the `RoutingSolution` shape plus an `ortools` block
(status, objective, number of improving solutions, time to the best one, first-solution metrics).

## 3. JSON format (solver-agnostic)

- **Instance** (`data/routing/instances/<profile>/<id>.json`): `RoutingInstance` from
  `apps/api/src/modules/routing/routing.types.ts`. Times are integer seconds since 00:00,
  distances integer metres. The travel matrix is embedded (index 0 = depot), so any solver —
  including the Python OR-Tools service — works from the file alone, without OSRM.
- **Solution**: `RoutingSolution` — visit order (client ids), per-stop timeline and metrics.
  Metrics should be recomputed with `evaluateRoute()` for every solver, so the comparison
  uses identical rules.

Time-window rules: the window bounds the start of the walk; early → wait; late → the walk still
happens and the lateness is counted (soft windows). The sitter leaves home just in time for the
first client and returns home at the end.
