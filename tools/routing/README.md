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
pnpm --filter @pet-care/routing-experiments generate -- --sizes 5,10,20 --days 10 --seed 2026
pnpm --filter @pet-care/routing-experiments greedy                             # → data/routing/results/greedy
```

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
