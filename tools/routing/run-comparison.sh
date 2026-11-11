#!/usr/bin/env bash
# Greedy vs OR-Tools on both scenarios (decision OI-019 «в»): generate days, solve, cross-check, compare.
#   tools/routing/run-comparison.sh            # needs OSRM car on :5100 (only for generation)
#   SKIP_GENERATE=1 tools/routing/run-comparison.sh   # reuse data/routing/instances
# Output: data/routing/results/<scenario>/{greedy,ortools-1s,ortools-10s}, data/routing/comparison/
set -euo pipefail
cd "$(dirname "$0")/../.."
PY=tools/routing/ortools/.venv/bin/python
SEED=${SEED:-2026}
DAYS=${DAYS:-10}
LIMITS=${LIMITS:-"1 10"}

if [[ ! -x $PY ]]; then
  python3 -m venv tools/routing/ortools/.venv
  $PY -m pip install -q -r tools/routing/ortools/requirements.txt
fi

for scenario in overloaded realistic; do
  inst=data/routing/instances/car/$scenario
  res=data/routing/results/$scenario
  if [[ -z ${SKIP_GENERATE:-} ]]; then
    pnpm --filter @pet-care/routing-experiments generate -- \
      --sizes 5,10,20 --days "$DAYS" --seed "$SEED" --scenario "$scenario"
  fi
  pnpm --filter @pet-care/routing-experiments greedy -- \
    --in "$inst" --out "$res/greedy" --criteria nearest,earliest --repeats 30 --batch 200
  for limit in $LIMITS; do
    (cd tools/routing/ortools && .venv/bin/python -m vrptw_ortools.cli \
      --in "$inst" --out "$res/ortools-${limit}s" --time-limit "$limit" --exact)
    pnpm --filter @pet-care/routing-experiments check -- \
      --instances "$inst" --solutions "$res/ortools-${limit}s/solutions"
  done
done

(cd tools/routing/ortools && .venv/bin/python -m vrptw_ortools.compare \
  --results data/routing/results --out data/routing/comparison)
