"""
Greedy vs OR-Tools: summary tables (CSV + markdown) and charts (PNG) from the per-run CSVs.

    tools/routing/ortools/.venv/bin/python -m vrptw_ortools.compare \\
        --results data/routing/results --out data/routing/comparison

Expects `<results>/<scenario>/<solver-run>/{greedy,ortools}-runs.csv`.
"""

from __future__ import annotations

import argparse
import csv
import statistics
from collections import defaultdict
from pathlib import Path
from typing import Any

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

from .cli import _resolve  # noqa: E402

SCENARIOS = ["realistic", "overloaded"]
SCENARIO_TITLES = {
    "realistic": "Реалістичний (прогулянки 20–30 хв)",
    "overloaded": "Перевантажений (30–60 хв, стрес-тест)",
}
# Every variant in the summary table; ortools-vp<N>-1s = fixed penalty per late client worth N minutes.
SOLVERS = [
    "greedy-nearest", "greedy-earliest", "ortools-1s", "ortools-10s",
    "ortools-vp30-10s", "ortools-vp10-1s", "ortools-vp30-1s", "ortools-vp60-1s",
]
# Bar charts: the plain model gives the same routes at 1 s and 10 s, so only 1 s; the penalty variant
# at its main weight and 10 s (it does not converge in 1 s for 20 clients).
CHART_SOLVERS = ["greedy-nearest", "greedy-earliest", "ortools-1s", "ortools-vp30-10s"]
# Fixed categorical order (validated reference palette, light mode), never cycled.
COLORS = {
    "greedy-nearest": "#2a78d6",
    "greedy-earliest": "#eb6834",
    "ortools-1s": "#1baf7a",
    "ortools-10s": "#eda100",
    "ortools-vp30-10s": "#6250d6",
    "ortools-vp30-1s": "#6250d6",
}
# (baseline, challenger) pairs compared day by day.
PAIRS = [
    ("greedy-earliest", "ortools-10s"),
    ("greedy-earliest", "ortools-vp30-10s"),
    ("ortools-10s", "ortools-vp30-10s"),
]
TEXT = "#0b0b0b"
MUTED = "#52514e"
GRID = "#e4e3df"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--results", default="data/routing/results")
    parser.add_argument("--out", default="data/routing/comparison")
    args = parser.parse_args(argv)
    results = _resolve(args.results)
    out = _resolve(args.out)
    out.mkdir(parents=True, exist_ok=True)

    runs = load_runs(results)
    _write_csv(out / "all-runs.csv", runs)
    summary = summarize(runs)
    _write_csv(out / "summary.csv", summary)
    text = "## Середні за днями\n\n" + markdown(summary)
    paired_tables = []
    for base, challenger in PAIRS:
        paired = paired_comparison(runs, base, challenger)
        paired_tables.append(paired)
        _write_csv(out / f"paired-{challenger}-vs-{base}.csv", paired)
        text += f"\n\n## Попарно: {challenger} проти {base} (ті самі дні)\n\n" + markdown(paired)
    (out / "summary.md").write_text(text + "\n")
    plot_metric(runs, out / "violated-share.png", "violated_windows", "Частка клієнтів із порушеним вікном, %", share=True)
    plot_metric(runs, out / "lateness.png", "lateness_min", "Сумарне запізнення за день, хв (середнє)")
    plot_metric(runs, out / "distance.png", "distance_km", "Довжина маршруту, км (середнє)")
    plot_compute(runs, out / "compute-time.png")
    plot_tradeoff(runs, out / "tradeoff-n20.png", size=20)
    print(markdown(summary))
    print()
    for paired in paired_tables:
        print(markdown(paired))
        print()
    print(f"\n→ {out}")
    return 0


def load_runs(results: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for scenario in SCENARIOS:
        for file in sorted((results / scenario).glob("*/*-runs.csv")):
            with file.open() as fh:
                for row in csv.DictReader(fh):
                    row["scenario"] = scenario
                    rows.append(row)
    numeric = {
        "size", "seed", "distance_km", "travel_min", "wait_min", "violated_windows", "lateness_min",
        "max_lateness_min", "overtime_min", "compute_ms", "objective", "objective_check",
        "exact_objective", "solutions", "best_found_ms",
    }
    for row in rows:
        for key in numeric:
            if row.get(key) not in (None, ""):
                row[key] = float(row[key])
    return [_ordered(r) for r in rows]


def _ordered(row: dict[str, Any]) -> dict[str, Any]:
    first = ["scenario", "instance", "size", "seed", "solver"]
    return {k: row.get(k, "") for k in first} | {k: v for k, v in row.items() if k not in first}


def _groups(runs: list[dict[str, Any]]) -> dict[tuple[str, int, str], list[dict[str, Any]]]:
    groups: dict[tuple[str, int, str], list[dict[str, Any]]] = defaultdict(list)
    for r in runs:
        groups[(r["scenario"], int(r["size"]), r["solver"])].append(r)
    return groups


def summarize(runs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    groups = _groups(runs)
    rows = []
    for scenario in SCENARIOS:
        for size in sorted({k[1] for k in groups if k[0] == scenario}):
            for solver in SOLVERS:
                g = groups.get((scenario, size, solver))
                if not g:
                    continue
                is_ortools = solver.startswith("ortools")
                exact = [r for r in g if r.get("exact_objective") not in ("", None)]
                rows.append(
                    {
                        "scenario": scenario,
                        "size": size,
                        "solver": solver,
                        "days": len(g),
                        "distance_km_mean": _r(_mean(g, "distance_km"), 2),
                        "travel_min_mean": _r(_mean(g, "travel_min"), 1),
                        "wait_min_mean": _r(_mean(g, "wait_min"), 1),
                        "violated_windows_mean": _r(_mean(g, "violated_windows"), 2),
                        "violated_share_pct": _r(100 * sum(r["violated_windows"] for r in g) / sum(r["size"] for r in g), 1),
                        "days_without_violations": sum(1 for r in g if r["violated_windows"] == 0),
                        "lateness_min_mean": _r(_mean(g, "lateness_min"), 1),
                        "overtime_min_mean": _r(_mean(g, "overtime_min"), 1),
                        "compute_ms_median": _r(statistics.median(r["compute_ms"] for r in g), 4),
                        "best_found_ms_median": _r(statistics.median(r["best_found_ms"] for r in g), 1) if is_ortools else "",
                        "best_found_ms_max": _r(max(r["best_found_ms"] for r in g), 1) if is_ortools else "",
                        "exact_optimum_hit": f"{sum(1 for r in exact if r['objective'] == r['exact_objective'])}/{len(exact)}" if exact else "",
                    }
                )
    return rows


def paired_comparison(runs: list[dict[str, Any]], base: str, challenger: str) -> list[dict[str, Any]]:
    by_key = {(r["scenario"], r["instance"], r["solver"]): r for r in runs}
    rows = []
    for scenario in SCENARIOS:
        instances = sorted(
            {(int(r["size"]), r["instance"]) for r in runs if r["scenario"] == scenario}
        )
        for size in sorted({s for s, _ in instances}):
            pairs = [
                (by_key[(scenario, i, base)], by_key[(scenario, i, challenger)])
                for s, i in instances
                if s == size and (scenario, i, base) in by_key and (scenario, i, challenger) in by_key
            ]
            if not pairs:
                continue
            base_late = sum(b["lateness_min"] for b, _ in pairs)
            ch_late = sum(c["lateness_min"] for _, c in pairs)
            rows.append(
                {
                    "scenario": scenario,
                    "size": size,
                    "days": len(pairs),
                    "base": base,
                    "challenger": challenger,
                    "challenger_less_late": sum(1 for b, c in pairs if c["lateness_min"] < b["lateness_min"]),
                    "same_lateness": sum(1 for b, c in pairs if c["lateness_min"] == b["lateness_min"]),
                    "challenger_more_late": sum(1 for b, c in pairs if c["lateness_min"] > b["lateness_min"]),
                    "lateness_change_pct": _r(100 * (ch_late - base_late) / base_late, 1) if base_late else "",
                    "violated_base": int(sum(b["violated_windows"] for b, _ in pairs)),
                    "violated_challenger": int(sum(c["violated_windows"] for _, c in pairs)),
                    "challenger_fewer_violations": sum(1 for b, c in pairs if c["violated_windows"] < b["violated_windows"]),
                    "challenger_more_violations": sum(1 for b, c in pairs if c["violated_windows"] > b["violated_windows"]),
                    "max_lateness_base_mean": _r(statistics.mean(b["max_lateness_min"] for b, _ in pairs), 1),
                    "max_lateness_challenger_mean": _r(statistics.mean(c["max_lateness_min"] for _, c in pairs), 1),
                    "distance_change_pct_mean": _r(
                        statistics.mean(100 * (c["distance_km"] - b["distance_km"]) / b["distance_km"] for b, c in pairs), 1
                    ),
                    "travel_change_pct_mean": _r(
                        statistics.mean(100 * (c["travel_min"] - b["travel_min"]) / b["travel_min"] for b, c in pairs), 1
                    ),
                }
            )
    return rows


def _style(ax: plt.Axes) -> None:
    for side in ("top", "right", "left"):
        ax.spines[side].set_visible(False)
    ax.spines["bottom"].set_color(MUTED)
    ax.tick_params(colors=MUTED, length=0)
    ax.yaxis.grid(True, color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def plot_metric(runs: list[dict[str, Any]], file: Path, key: str, title: str, share: bool = False) -> None:
    groups = _groups(runs)
    fig, axes = plt.subplots(1, 2, figsize=(11, 4.2), sharey=True)
    for ax, scenario in zip(axes, SCENARIOS):
        sizes = sorted({k[1] for k in groups if k[0] == scenario})
        width = 0.8 / len(CHART_SOLVERS)
        for s_i, solver in enumerate(CHART_SOLVERS):
            values = []
            for size in sizes:
                g = groups.get((scenario, size, solver), [])
                if not g:
                    values.append(0.0)
                elif share:
                    values.append(100 * sum(r[key] for r in g) / sum(r["size"] for r in g))
                else:
                    values.append(_mean(g, key))
            xs = [i + (s_i - (len(CHART_SOLVERS) - 1) / 2) * width for i in range(len(sizes))]
            bars = ax.bar(xs, values, width * 0.9, color=COLORS[solver], label=solver, edgecolor="white", linewidth=1)
            for bar, v in zip(bars, values):
                ax.annotate(_fmt(v), (bar.get_x() + bar.get_width() / 2, bar.get_height()),
                            xytext=(0, 2), textcoords="offset points", ha="center", va="bottom",
                            fontsize=7, color=MUTED)
        ax.set_xticks(range(len(sizes)), [f"{s} клієнтів" for s in sizes], color=TEXT)
        ax.set_title(SCENARIO_TITLES[scenario], fontsize=10, color=TEXT, loc="left")
        _style(ax)
    fig.suptitle(title, fontsize=12, color=TEXT, x=0.01, ha="left")
    axes[0].legend(frameon=False, fontsize=8, loc="upper left")
    fig.tight_layout()
    fig.savefig(file, dpi=160)
    plt.close(fig)


def plot_compute(runs: list[dict[str, Any]], file: Path) -> None:
    """Greedy compute time vs OR-Tools time to the best solution (log scale), both scenarios pooled."""
    groups = _groups(runs)
    sizes = sorted({k[1] for k in groups})
    series = {
        "greedy-earliest (час обчислення)": ("greedy-earliest", "compute_ms", COLORS["greedy-earliest"]),
        "ortools-10s (коли знайдено найкращий)": ("ortools-10s", "best_found_ms", COLORS["ortools-10s"]),
    }
    fig, ax = plt.subplots(figsize=(7, 4.2))
    for label, (solver, key, color) in series.items():
        med = []
        for size in sizes:
            vals = [r[key] for sc in SCENARIOS for r in groups.get((sc, size, solver), [])]
            med.append(statistics.median(vals))
            ax.scatter([size] * len(vals), vals, s=14, color=color, alpha=0.35, linewidths=0)
        ax.plot(sizes, med, marker="o", markersize=7, linewidth=2, color=color, label=label)
        for x, y in zip(sizes, med):
            ax.annotate(_fmt_ms(y), (x, y), xytext=(6, 0), textcoords="offset points", fontsize=8, color=MUTED, va="center")
    ax.axhline(10_000, color=MUTED, linewidth=1, linestyle="--")
    ax.annotate("ліміт OR-Tools 10 с", (sizes[0], 10_000), xytext=(0, 4), textcoords="offset points", fontsize=8, color=MUTED)
    ax.set_yscale("log")
    ax.set_xticks(sizes, [str(s) for s in sizes])
    ax.set_xlabel("Клієнтів за день", color=TEXT)
    ax.set_ylabel("мс (логарифмічна шкала)", color=TEXT)
    ax.set_title("Час обчислення: медіана (лінія) і окремі дні (точки)", fontsize=11, color=TEXT, loc="left")
    _style(ax)
    ax.legend(frameon=False, fontsize=8, loc="upper left", bbox_to_anchor=(0, 0.9))
    fig.tight_layout()
    fig.savefig(file, dpi=160)
    plt.close(fig)


def plot_tradeoff(runs: list[dict[str, Any]], file: Path, size: int) -> None:
    """Share of late clients vs total late minutes: OR-Tools penalty sweep (0 / 10 / 30 / 60 min) and greedy."""
    groups = _groups(runs)
    sweep = [("ortools-1s", "0"), ("ortools-vp10-1s", "10"), ("ortools-vp30-1s", "30"), ("ortools-vp60-1s", "60")]

    def point(scenario: str, solver: str) -> tuple[float, float] | None:
        g = groups.get((scenario, size, solver))
        if not g:
            return None
        share = 100 * sum(r["violated_windows"] for r in g) / sum(r["size"] for r in g)
        return share, _mean(g, "lateness_min")

    fig, axes = plt.subplots(1, 2, figsize=(11, 4.2))
    for ax, scenario in zip(axes, SCENARIOS):
        pts = [(point(scenario, solver), label) for solver, label in sweep]
        pts = [(p, label) for p, label in pts if p]
        if pts:
            ax.plot([p[0] for p, _ in pts], [p[1] for p, _ in pts], color=COLORS["ortools-vp30-1s"],
                    linewidth=2, marker="o", markersize=8, label="OR-Tools 1 с, штраф за запізнення клієнта")
            # The 10 / 30 / 60 points sit close together: spread their labels around the marker.
            offsets = {"0": (8, 4, "left"), "10": (8, -14, "left"), "30": (0, 10, "center"), "60": (-8, -14, "right")}
            for (x, y), label in pts:
                dx, dy, ha = offsets[label]
                ax.annotate(f"{label} хв", (x, y), xytext=(dx, dy), textcoords="offset points",
                            fontsize=8, color=MUTED, ha=ha)
        p10 = point(scenario, "ortools-vp30-10s")
        if p10:
            ax.plot([p10[0]], [p10[1]], linestyle="none", marker="D", markersize=8, markerfacecolor="white",
                    markeredgewidth=2, color=COLORS["ortools-vp30-10s"], label="OR-Tools 10 с, штраф 30 хв")
            ax.annotate("30 хв, 10 с", p10, xytext=(0, -30), textcoords="offset points",
                        fontsize=8, color=MUTED, ha="center")
        g = point(scenario, "greedy-earliest")
        if g:
            ax.plot([g[0]], [g[1]], linestyle="none", marker="s", markersize=9, color=COLORS["greedy-earliest"],
                    label="greedy-earliest")
            ax.annotate("greedy-earliest", g, xytext=(7, 4), textcoords="offset points", fontsize=8, color=MUTED)
        ax.set_xlabel("Частка клієнтів із порушеним вікном, %", color=TEXT)
        ax.set_title(SCENARIO_TITLES[scenario], fontsize=10, color=TEXT, loc="left")
        tops = [p[1] for p, _ in pts] + ([g[1]] if g else []) + ([p10[1]] if p10 else [])
        ax.set_xlim(left=0)
        ax.set_ylim(0, max(tops) * 1.15)
        _style(ax)
    axes[0].set_ylabel("Сумарне запізнення за день, хв", color=TEXT)
    handles, labels = axes[0].get_legend_handles_labels()
    fig.legend(handles, labels, frameon=False, fontsize=8, loc="lower center", ncol=3)
    fig.suptitle(f"{size} клієнтів: менше запізнених клієнтів чи менше хвилин запізнення (середні за 10 днів)",
                 fontsize=12, color=TEXT, x=0.01, ha="left")
    fig.tight_layout(rect=(0, 0.06, 1, 1))
    fig.savefig(file, dpi=160)
    plt.close(fig)


def markdown(rows: list[dict[str, Any]]) -> str:
    keys = list(rows[0])
    lines = ["| " + " | ".join(keys) + " |", "| " + " | ".join("---" for _ in keys) + " |"]
    lines += ["| " + " | ".join(_cell(r[k]) for k in keys) + " |" for r in rows]
    return "\n".join(lines)


def _cell(v: Any) -> str:
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def _write_csv(file: Path, rows: list[dict[str, Any]]) -> None:
    keys: list[str] = []
    for r in rows:
        keys += [k for k in r if k not in keys]
    with file.open("w", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=keys)
        writer.writeheader()
        writer.writerows({k: _cell(v) for k, v in r.items()} for r in rows)


def _mean(rows: list[dict[str, Any]], key: str) -> float:
    return statistics.mean(r[key] for r in rows)


def _r(x: float, digits: int) -> float:
    return round(x, digits)


def _fmt(v: float) -> str:
    return f"{v:.0f}" if abs(v) >= 10 else f"{v:.1f}"


def _fmt_ms(v: float) -> str:
    return f"{v * 1000:.1f} мкс" if v < 1 else (f"{v:.0f} мс" if v < 1000 else f"{v / 1000:.1f} с")


if __name__ == "__main__":
    raise SystemExit(main())
