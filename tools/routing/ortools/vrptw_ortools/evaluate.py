"""
Python port of `evaluateRoute()` from `apps/api/src/modules/routing/evaluate-route.ts`.

It must give exactly the same numbers as the TypeScript version; `tools/routing/src/check-solutions.ts`
re-scores every OR-Tools solution with the TypeScript function and fails on any difference.
Rules: soft windows on the walk start, wait when early, leave home just in time for the first
client, return home at the end.
"""

from __future__ import annotations

from typing import Any


def evaluate_route(instance: dict[str, Any], order: list[int]) -> dict[str, Any]:
    _assert_permutation(instance, order)
    durations = instance["matrix"]["durations"]
    distances = instance["matrix"]["distances"]
    clients = instance["clients"]
    shift = instance["depot"]["shift"]

    departure = shift["start"]
    if order:
        first = clients[order[0] - 1]
        departure = max(shift["start"], first["timeWindow"]["start"] - durations[0][order[0]])

    stops = []
    t = departure
    prev = 0
    for index in order:
        client = clients[index - 1]
        travel = durations[prev][index]
        arrival = t + travel
        service_start = max(arrival, client["timeWindow"]["start"])
        service_end = service_start + client["serviceDuration"]
        stops.append(
            {
                "clientId": client["id"],
                "index": index,
                "arrival": arrival,
                "serviceStart": service_start,
                "serviceEnd": service_end,
                "wait": service_start - arrival,
                "lateness": max(0, service_start - client["timeWindow"]["end"]),
                "travelTimeFromPrev": travel,
                "distanceFromPrev": distances[prev][index],
            }
        )
        t = service_end
        prev = index

    total_distance = sum(s["distanceFromPrev"] for s in stops)
    total_travel = sum(s["travelTimeFromPrev"] for s in stops)
    return_arrival = None
    route_end = t
    if instance.get("returnToDepot", True) and order:
        total_distance += distances[prev][0]
        total_travel += durations[prev][0]
        return_arrival = t + durations[prev][0]
        route_end = return_arrival

    late = [s for s in stops if s["lateness"] > 0]
    return {
        "stops": stops,
        "returnArrival": return_arrival,
        "metrics": {
            "totalDistance": total_distance,
            "totalTravelTime": total_travel,
            "totalWait": sum(s["wait"] for s in stops),
            "totalService": sum(s["serviceEnd"] - s["serviceStart"] for s in stops),
            "violatedWindows": len(late),
            "totalLateness": sum(s["lateness"] for s in late),
            "maxLateness": max((s["lateness"] for s in late), default=0),
            "departure": departure,
            "routeEnd": route_end,
            "overtime": max(0, route_end - shift["end"]),
        },
    }


def _assert_permutation(instance: dict[str, Any], order: list[int]) -> None:
    n = len(instance["clients"])
    if len(order) != n or len(set(order)) != n or not all(
        isinstance(i, int) and 1 <= i <= n for i in order
    ):
        raise ValueError(f"Route must visit each of the {n} clients exactly once (indices 1..{n})")
