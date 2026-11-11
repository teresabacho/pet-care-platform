"""
Google OR-Tools VRPTW solver for one pet sitter's day.

Reads the same `RoutingInstance` JSON as the TypeScript greedy solver
(`apps/api/src/modules/routing/routing.types.ts`) and returns a `RoutingSolution`-shaped dict.

Model (soft time windows, the same rules as `evaluateRoute()`):
- one vehicle, start and end at the depot (index 0);
- "Time" dimension: transit(i -> j) = service(i) + travel(i, j); the cumul of a client is the
  START of its walk; waiting is the slack;
- a client's walk cannot start before `timeWindow.start` (hard lower bound);
- starting after `timeWindow.end` is allowed, each second costs `lateness_weight`
  (soft upper bound, so overloaded days still have a solution);
- returning home after the shift end costs `overtime_weight` per second;
- arc cost = travel time in seconds.

Objective = travel time + lateness_weight * total lateness + overtime_weight * overtime
(+ violation_penalty * number of late clients, see below).
With the default weights (100) one second of lateness costs as much as 100 seconds of driving,
so the solver first removes lateness and only then shortens the route.

Optional fixed penalty per violated window (`violation_penalty` > 0). OR-Tools routing has no
step cost on a cumul, so every client gets two alternative nodes at the same place
(a mandatory disjunction: exactly one is visited):
- the on-time copy, whose window end is hard;
- the late copy, with the soft window end as above; every arc INTO it costs `violation_penalty`.
So a late visit costs penalty + lateness_weight * seconds late. With `violation_penalty` = 0 the
plain model (one node per client) is built.

The search is single-threaded and deterministic for a fixed iteration count; OR-Tools routing has
no random seed. With a time limit the number of iterations depends on machine speed, so results on
a slower machine can differ slightly (see `solution_limit` for a fully reproducible stop rule).
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Callable

from ortools.constraint_solver import pywrapcp, routing_enums_pb2

from .evaluate import evaluate_route

SOLVER_VERSION = "1.1.0"
SCHEMA_VERSION = 1
# Long enough for overloaded days whose lateness runs far past midnight.
HORIZON = 48 * 3600

FIRST_SOLUTION = {
    "path_cheapest_arc": routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC,
    "parallel_cheapest_insertion": routing_enums_pb2.FirstSolutionStrategy.PARALLEL_CHEAPEST_INSERTION,
    "local_cheapest_insertion": routing_enums_pb2.FirstSolutionStrategy.LOCAL_CHEAPEST_INSERTION,
    "global_cheapest_arc": routing_enums_pb2.FirstSolutionStrategy.GLOBAL_CHEAPEST_ARC,
}
METAHEURISTIC = {
    "guided_local_search": routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH,
    "simulated_annealing": routing_enums_pb2.LocalSearchMetaheuristic.SIMULATED_ANNEALING,
    "tabu_search": routing_enums_pb2.LocalSearchMetaheuristic.TABU_SEARCH,
    "greedy_descent": routing_enums_pb2.LocalSearchMetaheuristic.GREEDY_DESCENT,
}
STATUS_NAMES = {
    0: "ROUTING_NOT_SOLVED",
    1: "ROUTING_SUCCESS",
    2: "ROUTING_PARTIAL_SUCCESS_LOCAL_OPTIMUM_NOT_REACHED",
    3: "ROUTING_FAIL",
    4: "ROUTING_FAIL_TIMEOUT",
    5: "ROUTING_INVALID",
    6: "ROUTING_INFEASIBLE",
    7: "ROUTING_OPTIMAL",
}


@dataclass
class OrToolsOptions:
    time_limit_s: float = 10.0
    first_solution: str = "path_cheapest_arc"
    metaheuristic: str = "guided_local_search"
    lateness_weight: int = 100
    overtime_weight: int = 100
    # Fixed cost per late client, in objective units (0 = only per-second lateness).
    violation_penalty: int = 0
    # Stop after this many solutions (0 = no limit). Makes a run independent of machine speed.
    solution_limit: int = 0


@dataclass
class _Progress:
    """Improving solutions seen by the search: (seconds since solve start, objective)."""

    started: float
    history: list[tuple[float, int]] = field(default_factory=list)
    first_order: list[int] | None = None


def objective(instance: dict[str, Any], order: list[int], options: OrToolsOptions) -> int:
    """The model's objective for a fixed order, computed from `evaluate_route` (for checks)."""
    m = evaluate_route(instance, order)["metrics"]
    return (
        m["totalTravelTime"]
        + options.lateness_weight * m["totalLateness"]
        + options.overtime_weight * m["overtime"]
        + options.violation_penalty * m["violatedWindows"]
    )


def solve_ortools(instance: dict[str, Any], options: OrToolsOptions | None = None) -> dict[str, Any]:
    options = options or OrToolsOptions()
    clients = instance["clients"]
    durations = instance["matrix"]["durations"]
    n = len(clients)
    shift = instance["depot"]["shift"]
    service = [0] + [c["serviceDuration"] for c in clients]

    if not instance.get("returnToDepot", True):
        # The experiments always return home; an open route needs a free return arc in the model.
        raise NotImplementedError("returnToDepot=false is not supported")

    penalty = options.violation_penalty
    # Nodes 0..n: depot and clients; with a violation penalty, n+1..2n are the clients' late copies.
    copies = n if penalty > 0 else 0

    def client_of(node: int) -> int:
        return node - n if node > n else node

    started = time.perf_counter()
    manager = pywrapcp.RoutingIndexManager(n + 1 + copies, 1, 0)
    routing = pywrapcp.RoutingModel(manager)

    def travel_cb(from_index: int, to_index: int) -> int:
        to_node = manager.IndexToNode(to_index)
        cost = durations[client_of(manager.IndexToNode(from_index))][client_of(to_node)]
        return cost + penalty if to_node > n else cost

    def time_cb(from_index: int, to_index: int) -> int:
        i = client_of(manager.IndexToNode(from_index))
        return service[i] + durations[i][client_of(manager.IndexToNode(to_index))]

    travel = routing.RegisterTransitCallback(travel_cb)
    transit = routing.RegisterTransitCallback(time_cb)
    routing.SetArcCostEvaluatorOfAllVehicles(travel)
    routing.AddDimension(transit, HORIZON, HORIZON, False, "Time")
    time_dim = routing.GetDimensionOrDie("Time")

    for node, client in enumerate(clients, start=1):
        window = client["timeWindow"]
        if copies:
            on_time = manager.NodeToIndex(node)
            late = manager.NodeToIndex(node + n)
            time_dim.CumulVar(on_time).SetRange(window["start"], window["end"])
            time_dim.CumulVar(late).SetMin(window["start"])
            time_dim.SetCumulVarSoftUpperBound(late, window["end"], options.lateness_weight)
            # Negative penalty = mandatory: exactly one of the two copies is visited.
            routing.AddDisjunction([on_time, late], -1, 1)
        else:
            index = manager.NodeToIndex(node)
            time_dim.CumulVar(index).SetMin(window["start"])
            time_dim.SetCumulVarSoftUpperBound(index, window["end"], options.lateness_weight)

    start = routing.Start(0)
    end = routing.End(0)
    time_dim.CumulVar(start).SetRange(shift["start"], HORIZON)
    time_dim.SetCumulVarSoftUpperBound(end, shift["end"], options.overtime_weight)
    # Prefer leaving home late / not idling: does not change the objective's main terms.
    routing.AddVariableMinimizedByFinalizer(time_dim.CumulVar(end))
    routing.AddVariableMaximizedByFinalizer(time_dim.CumulVar(start))

    progress = _Progress(started=started)

    def on_solution() -> None:
        cost = routing.CostVar().Value()
        if not progress.history or cost < progress.history[-1][1]:
            progress.history.append((time.perf_counter() - started, cost))
        if progress.first_order is None:
            progress.first_order = _current_order(routing, manager, client_of)

    routing.AddAtSolutionCallback(on_solution)

    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = FIRST_SOLUTION[options.first_solution]
    params.local_search_metaheuristic = METAHEURISTIC[options.metaheuristic]
    params.time_limit.FromMilliseconds(int(options.time_limit_s * 1000))
    if options.solution_limit > 0:
        params.solution_limit = options.solution_limit

    assignment = routing.SolveWithParameters(params)
    compute_ms = (time.perf_counter() - started) * 1000
    status = STATUS_NAMES.get(routing.status(), str(routing.status()))
    if assignment is None:
        raise RuntimeError(f"OR-Tools found no solution for {instance['id']}: {status}")

    order = []
    index = routing.Start(0)
    while not routing.IsEnd(index):
        node = client_of(manager.IndexToNode(index))
        if node != 0:
            order.append(node)
        index = assignment.Value(routing.NextVar(index))

    evaluation = evaluate_route(instance, order)
    best_cost = assignment.ObjectiveValue()
    best_found_s = next(t for t, c in progress.history if c == min(c for _, c in progress.history))
    return {
        "schemaVersion": SCHEMA_VERSION,
        "instanceId": instance["id"],
        "solver": {
            "name": "ortools",
            "version": SOLVER_VERSION,
            "params": {
                "timeLimitS": options.time_limit_s,
                "firstSolution": options.first_solution,
                "metaheuristic": options.metaheuristic,
                "latenessWeight": options.lateness_weight,
                "overtimeWeight": options.overtime_weight,
                "violationPenalty": options.violation_penalty,
                "solutionLimit": options.solution_limit,
            },
        },
        "order": [clients[i - 1]["id"] for i in order],
        "stops": evaluation["stops"],
        "returnArrival": evaluation["returnArrival"],
        "metrics": evaluation["metrics"],
        "computeTimeMs": compute_ms,
        "ortools": {
            "status": status,
            "objective": best_cost,
            "objectiveCheck": objective(instance, order, options),
            "solutions": len(progress.history),
            "bestFoundAtMs": best_found_s * 1000,
            "firstSolution": _first_solution_summary(instance, progress, options),
            "history": [{"atMs": t * 1000, "objective": c} for t, c in progress.history],
        },
    }


def _current_order(
    routing: pywrapcp.RoutingModel, manager: pywrapcp.RoutingIndexManager, client_of: Callable[[int], int]
) -> list[int]:
    order = []
    index = routing.Start(0)
    while not routing.IsEnd(index):
        node = client_of(manager.IndexToNode(index))
        if node != 0:
            order.append(node)
        index = routing.NextVar(index).Value()
    return order


def _first_solution_summary(
    instance: dict[str, Any], progress: _Progress, options: OrToolsOptions
) -> dict[str, Any] | None:
    if progress.first_order is None:
        return None
    clients = instance["clients"]
    return {
        "order": [clients[i - 1]["id"] for i in progress.first_order],
        "metrics": evaluate_route(instance, progress.first_order)["metrics"],
        "objective": objective(instance, progress.first_order, options),
        "atMs": progress.history[0][0] * 1000 if progress.history else None,
    }
