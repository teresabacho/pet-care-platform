import random

import pytest

from vrptw_ortools.evaluate import evaluate_route
from vrptw_ortools.exact import solve_exact
from vrptw_ortools.solver import OrToolsOptions, objective, solve_ortools

H = 3600
FAST = OrToolsOptions(time_limit_s=0.5)


def make_instance(durations, windows, service=1800, shift=(8 * H, 21 * H)):
    n = len(windows)
    return {
        "schemaVersion": 1,
        "id": "tiny",
        "meta": {"size": n},
        "depot": {"id": "depot", "location": {"lat": 0, "lng": 0}, "shift": {"start": shift[0], "end": shift[1]}},
        "clients": [
            {
                "id": f"c{i + 1:02d}",
                "location": {"lat": 0, "lng": 0},
                "timeWindow": {"start": s, "end": e},
                "serviceDuration": service,
            }
            for i, (s, e) in enumerate(windows)
        ],
        "returnToDepot": True,
        "matrix": {
            "durations": durations,
            "distances": [[d * 10 for d in row] for row in durations],
            "source": "manual",
        },
    }


def line_matrix(n, step=600):
    """Depot and clients on a line, `step` seconds apart: travel = step * |i - j|."""
    return [[step * abs(i - j) for j in range(n + 1)] for i in range(n + 1)]


def test_windows_force_order_against_geography():
    # c03 is farthest but must be served first, c01 (nearest) last.
    windows = [(14 * H, 15 * H), (11 * H, 12 * H), (8 * H, 9 * H)]
    solution = solve_ortools(make_instance(line_matrix(3), windows), FAST)
    assert solution["order"] == ["c03", "c02", "c01"]
    assert solution["metrics"]["violatedWindows"] == 0
    assert solution["metrics"]["totalLateness"] == 0
    stops = solution["stops"]
    assert stops[0]["serviceStart"] == 8 * H + 1800  # leaves at 08:00, 30 min drive
    assert all(s["serviceStart"] >= w[0] for s, w in zip(stops, [windows[2], windows[1], windows[0]]))


def test_wide_windows_give_shortest_tour():
    windows = [(8 * H, 20 * H)] * 4
    solution = solve_ortools(make_instance(line_matrix(4), windows), FAST)
    # Out and back along the line: 2 * 4 * 600 s.
    assert solution["metrics"]["totalTravelTime"] == 4800
    assert solution["order"] in (["c01", "c02", "c03", "c04"], ["c04", "c03", "c02", "c01"])


def test_overloaded_day_still_returns_a_route_with_counted_lateness():
    # Three 3-hour walks, all with the same 1-hour window: at most one can be on time.
    windows = [(9 * H, 10 * H)] * 3
    solution = solve_ortools(make_instance(line_matrix(3), windows, service=3 * H), FAST)
    assert sorted(solution["order"]) == ["c01", "c02", "c03"]
    assert solution["metrics"]["violatedWindows"] == 2
    assert solution["metrics"]["totalLateness"] > 0
    assert solution["ortools"]["status"] in ("ROUTING_SUCCESS", "ROUTING_OPTIMAL")


@pytest.mark.parametrize("seed", range(5))
def test_matches_exact_optimum_on_random_tiny_days(seed):
    rng = random.Random(seed)
    n = 6
    points = [(rng.uniform(0, 10), rng.uniform(0, 10)) for _ in range(n + 1)]
    durations = [[int(300 * (abs(a[0] - b[0]) + abs(a[1] - b[1]))) for b in points] for a in points]
    windows = []
    for _ in range(n):
        start = 8 * H + rng.randrange(0, 20) * 1800
        windows.append((start, start + rng.choice([1, 2, 3]) * H))
    instance = make_instance(durations, windows, service=rng.choice([1800, 2700]))
    solution = solve_ortools(instance, OrToolsOptions(time_limit_s=1))
    _, exact_cost = solve_exact(instance)
    assert solution["ortools"]["objective"] == solution["ortools"]["objectiveCheck"]
    assert solution["ortools"]["objective"] == exact_cost


def test_evaluate_route_matches_typescript_rules():
    # Same numbers as apps/api/src/modules/routing/evaluate-route.spec.ts would give:
    # leave just in time, wait when early, lateness after the window end, return home.
    windows = [(9 * H, 9 * H + 1800), (9 * H, 9 * H + 600)]
    instance = make_instance(line_matrix(2), windows)
    result = evaluate_route(instance, [1, 2])
    m = result["metrics"]
    assert m["departure"] == 9 * H - 600
    assert result["stops"][0]["serviceStart"] == 9 * H
    assert result["stops"][1]["arrival"] == 9 * H + 1800 + 600
    assert result["stops"][1]["lateness"] == 1800 + 600 - 600
    assert m["violatedWindows"] == 1
    assert m["totalTravelTime"] == 600 + 600 + 1200
    assert m["routeEnd"] == 9 * H + 1800 + 600 + 1800 + 1200
    assert objective(instance, [1, 2], OrToolsOptions()) == 2400 + 100 * 1800


def test_rejects_invalid_order():
    instance = make_instance(line_matrix(2), [(8 * H, 9 * H)] * 2)
    with pytest.raises(ValueError):
        evaluate_route(instance, [1, 1])


VP30 = 30 * 60 * 100  # fixed cost of one late client = 30 minutes of lateness


def random_tight_day(seed, n=5):
    rng = random.Random(seed)
    points = [(rng.uniform(0, 10), rng.uniform(0, 10)) for _ in range(n + 1)]
    durations = [[int(300 * (abs(a[0] - b[0]) + abs(a[1] - b[1]))) for b in points] for a in points]
    windows = []
    for _ in range(n):
        start = 9 * H + rng.randrange(0, 6) * 1800
        windows.append((start, start + H))
    return make_instance(durations, windows, service=rng.choice([2700, 3600]))


@pytest.mark.parametrize("seed", range(5))
def test_violation_penalty_matches_exact_optimum(seed):
    instance = random_tight_day(seed)
    options = OrToolsOptions(time_limit_s=1, violation_penalty=VP30)
    solution = solve_ortools(instance, options)
    _, exact_cost = solve_exact(instance, violation_penalty=VP30)
    assert solution["ortools"]["objectiveCheck"] == exact_cost
    assert solution["ortools"]["objective"] == exact_cost


def test_violation_penalty_trades_late_minutes_for_fewer_late_clients():
    # Find a tight day where the two objectives disagree; then OR-Tools must follow each objective.
    for seed in range(200):
        instance = random_tight_day(seed)
        minutes_order, _ = solve_exact(instance)
        count_order, _ = solve_exact(instance, violation_penalty=VP30)
        by_minutes = evaluate_route(instance, minutes_order)["metrics"]
        by_count = evaluate_route(instance, count_order)["metrics"]
        if by_count["violatedWindows"] < by_minutes["violatedWindows"]:
            break
    else:
        pytest.fail("no day with a trade-off among 200 seeds")
    assert by_count["totalLateness"] > by_minutes["totalLateness"]
    plain = solve_ortools(instance, OrToolsOptions(time_limit_s=1))["metrics"]
    counted = solve_ortools(instance, OrToolsOptions(time_limit_s=1, violation_penalty=VP30))["metrics"]
    assert plain["violatedWindows"] == by_minutes["violatedWindows"]
    assert counted["violatedWindows"] == by_count["violatedWindows"]
    assert counted["totalLateness"] > plain["totalLateness"]
