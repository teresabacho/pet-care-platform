"""
Solve one instance file or every instance in a folder with OR-Tools.

    tools/routing/ortools/.venv/bin/python -m vrptw_ortools.cli \\
        --in data/routing/instances/car/realistic --out data/routing/results/realistic/ortools-10s \\
        --time-limit 10

Writes `solutions/<instance>.ortools.json` (RoutingSolution shape + an `ortools` block),
`ortools-runs.csv` (same columns as `greedy-runs.csv` plus OR-Tools search columns) and `run-info.json`.
With a single file and no --out, prints the solution JSON to stdout.
"""

from __future__ import annotations

import argparse
import csv
import json
import platform
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import ortools

from .exact import MAX_EXACT_SIZE, solve_exact
from .solver import FIRST_SOLUTION, METAHEURISTIC, OrToolsOptions, solve_ortools

REPO_ROOT = Path(__file__).resolve().parents[4]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="OR-Tools VRPTW solver for a sitter's day")
    parser.add_argument("--in", dest="inp", required=True, help="instance JSON file or folder")
    parser.add_argument("--out", help="output folder (omit with a single file → stdout)")
    parser.add_argument("--time-limit", type=float, default=10.0, help="seconds per instance")
    parser.add_argument("--first-solution", choices=sorted(FIRST_SOLUTION), default="path_cheapest_arc")
    parser.add_argument("--metaheuristic", choices=sorted(METAHEURISTIC), default="guided_local_search")
    parser.add_argument("--lateness-weight", type=int, default=100)
    parser.add_argument("--overtime-weight", type=int, default=100)
    parser.add_argument(
        "--violation-penalty-min",
        type=float,
        default=0,
        help="fixed cost per late client, in minutes of lateness (0 = off); cost = min * 60 * lateness weight",
    )
    parser.add_argument("--solution-limit", type=int, default=0, help="0 = only the time limit")
    parser.add_argument("--label", default=None, help="solver name in CSV (default ortools-<limit>s)")
    parser.add_argument(
        "--exact", action="store_true", help=f"also enumerate all orders for n <= {MAX_EXACT_SIZE}"
    )
    args = parser.parse_args(argv)

    options = OrToolsOptions(
        time_limit_s=args.time_limit,
        first_solution=args.first_solution,
        metaheuristic=args.metaheuristic,
        lateness_weight=args.lateness_weight,
        overtime_weight=args.overtime_weight,
        violation_penalty=int(round(args.violation_penalty_min * 60 * args.lateness_weight)),
        solution_limit=args.solution_limit,
    )
    label = args.label or f"ortools-{args.time_limit:g}s"
    inp = _resolve(args.inp)
    files = sorted(inp.glob("*.json")) if inp.is_dir() else [inp]
    if not files:
        print(f"no instances in {inp}", file=sys.stderr)
        return 1

    if args.out is None:
        if len(files) != 1:
            print("--out is required for a folder", file=sys.stderr)
            return 1
        solution = solve_ortools(_load(files[0]), options)
        solution["solver"]["name"] = label
        print(json.dumps(solution, indent=2))
        return 0

    out = _resolve(args.out)
    (out / "solutions").mkdir(parents=True, exist_ok=True)
    rows = []
    for file in files:
        instance = _load(file)
        solution = solve_ortools(instance, options)
        solution["solver"]["name"] = label
        if args.exact and len(instance["clients"]) <= MAX_EXACT_SIZE:
            _, exact_cost = solve_exact(
                instance, options.lateness_weight, options.overtime_weight, options.violation_penalty
            )
            solution["ortools"]["exactObjective"] = exact_cost
        (out / "solutions" / f"{instance['id']}.{label}.json").write_text(
            json.dumps(solution, indent=2) + "\n"
        )
        row = _row(instance, solution)
        rows.append(row)
        print(
            f"{instance['id']}: {row['violated_windows']} late, {row['lateness_min']} min late, "
            f"{row['distance_km']} km, best at {row['best_found_ms']} ms ({row['status']})",
            file=sys.stderr,
        )

    with (out / "ortools-runs.csv").open("w", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    (out / "run-info.json").write_text(
        json.dumps(
            {
                "inDir": str(inp),
                "label": label,
                "options": options.__dict__,
                "python": sys.version.split()[0],
                "ortools": ortools.__version__,
                "machine": f"{platform.system()} {platform.machine()}",
                "gitCommit": _git_commit(),
                "finishedAt": datetime.now(timezone.utc).isoformat(),
            },
            indent=2,
        )
        + "\n"
    )
    print(f"{len(rows)} runs → {out}", file=sys.stderr)
    return 0


def _row(instance: dict[str, Any], solution: dict[str, Any]) -> dict[str, Any]:
    """Same first columns as tools/routing/src/run-greedy.ts → the CSVs can be concatenated."""
    m = solution["metrics"]
    o = solution["ortools"]
    first = o["firstSolution"]["metrics"] if o["firstSolution"] else None
    return {
        "instance": instance["id"],
        "size": len(instance["clients"]),
        "seed": instance["meta"].get("seed", -1),
        "solver": solution["solver"]["name"],
        "distance_km": round(m["totalDistance"] / 1000, 2),
        "travel_min": round(m["totalTravelTime"] / 60, 1),
        "wait_min": round(m["totalWait"] / 60, 1),
        "violated_windows": m["violatedWindows"],
        "lateness_min": round(m["totalLateness"] / 60, 1),
        "max_lateness_min": round(m["maxLateness"] / 60, 1),
        "route_end": _hhmm(m["routeEnd"]),
        "overtime_min": round(m["overtime"] / 60, 1),
        "compute_ms": round(solution["computeTimeMs"], 3),
        "status": o["status"],
        "objective": o["objective"],
        "objective_check": o["objectiveCheck"],
        "exact_objective": o.get("exactObjective", ""),
        "solutions": o["solutions"],
        "best_found_ms": round(o["bestFoundAtMs"], 3),
        "first_violated_windows": first["violatedWindows"] if first else "",
        "first_lateness_min": round(first["totalLateness"] / 60, 1) if first else "",
        "first_distance_km": round(first["totalDistance"] / 1000, 2) if first else "",
    }


def _hhmm(seconds: int) -> str:
    """Same rounding as hhmm() in tools/routing/src/cli.ts (JS Math.round: half up)."""
    h = seconds // 3600
    m = int((seconds % 3600) / 60 + 0.5)
    return f"{h:02d}:{m:02d}"


def _load(file: Path) -> dict[str, Any]:
    return json.loads(file.read_text())


def _resolve(path: str) -> Path:
    p = Path(path)
    return p if p.is_absolute() else (REPO_ROOT / p)


def _git_commit() -> str:
    try:
        sha = subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=REPO_ROOT, text=True)
        dirty = subprocess.check_output(["git", "status", "--porcelain"], cwd=REPO_ROOT, text=True)
        return sha.strip() + ("-dirty" if dirty.strip() else "")
    except (OSError, subprocess.CalledProcessError):
        return "unknown"


if __name__ == "__main__":
    sys.exit(main())
