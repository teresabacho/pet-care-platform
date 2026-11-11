"""Exact optimum by enumerating all visit orders — only for tiny days (n <= 8), as a reference."""

from __future__ import annotations

from itertools import permutations
from typing import Any

from .evaluate import evaluate_route

MAX_EXACT_SIZE = 8


def solve_exact(
    instance: dict[str, Any],
    lateness_weight: int = 100,
    overtime_weight: int = 100,
    violation_penalty: int = 0,
) -> tuple[list[int], int]:
    """Order (matrix indices) with the smallest objective; ties → lexicographically first order."""
    n = len(instance["clients"])
    if n > MAX_EXACT_SIZE:
        raise ValueError(f"exact enumeration is limited to {MAX_EXACT_SIZE} clients, got {n}")
    best_order: list[int] = []
    best_cost: int | None = None
    for perm in permutations(range(1, n + 1)):
        m = evaluate_route(instance, list(perm))["metrics"]
        cost = (
            m["totalTravelTime"]
            + lateness_weight * m["totalLateness"]
            + overtime_weight * m["overtime"]
            + violation_penalty * m["violatedWindows"]
        )
        if best_cost is None or cost < best_cost:
            best_cost, best_order = cost, list(perm)
    return best_order, int(best_cost or 0)
