"""Static charts (PNG) for the experiment record.

Privacy: maps never use a basemap, show metres relative to an arbitrary point (no lat/lon), and
drop every fix within `trim_m` of a private point (home, start and end of the walk).
"""

from __future__ import annotations

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from .clean import KEPT, CleanResult  # noqa: E402
from .geo import haversine_m, to_local_xy  # noqa: E402

SURFACE = "#fcfcfb"
INK = "#0b0b0b"
INK_2 = "#52514e"
GRID = "#e4e3df"
SERIES = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"]
RAW_GRAY = "#a3a29c"


def _style(ax, title: str, xlabel: str, ylabel: str) -> None:
    ax.set_facecolor(SURFACE)
    ax.set_title(title, color=INK, fontsize=11, loc="left")
    ax.set_xlabel(xlabel, color=INK_2, fontsize=9)
    ax.set_ylabel(ylabel, color=INK_2, fontsize=9)
    ax.tick_params(colors=INK_2, labelsize=8)
    ax.grid(color=GRID, linewidth=0.6)
    for s in ax.spines.values():
        s.set_visible(False)


def privacy_mask(lat, lon, private_points: list[tuple[float, float]], trim_m: float) -> np.ndarray:
    """True for fixes that may be drawn (farther than `trim_m` from every private point)."""
    ok = np.ones(np.asarray(lat).size, dtype=bool)
    for p in private_points:
        ok &= haversine_m(lat, lon, p[0], p[1]) > trim_m
    return ok


def _segments(xy: np.ndarray, show: np.ndarray):
    """Split a polyline where hidden fixes are, so the line never bridges a trimmed zone."""
    out, cur = [], []
    for p, s in zip(xy, show):
        if s:
            cur.append(p)
        elif cur:
            out.append(np.array(cur))
            cur = []
    if cur:
        out.append(np.array(cur))
    return out


def plot_map(res: CleanResult, private_points, trim_m: float, path: Path, title: str, smoothed=None) -> dict:
    raw = res.raw
    origin = (float(np.mean(raw.lat)), float(np.mean(raw.lon)))
    show_raw = privacy_mask(raw.lat, raw.lon, private_points, trim_m)
    base = to_local_xy(raw.lat, raw.lon, origin)
    shift = base[show_raw].min(axis=0) if show_raw.any() else np.zeros(2)  # axes start at 0
    xy_raw = base - shift
    cl = res.cleaned
    show_cl = privacy_mask(cl.lat, cl.lon, private_points, trim_m)
    xy_cl = to_local_xy(cl.lat, cl.lon, origin) - shift

    fig, ax = plt.subplots(figsize=(7, 8), facecolor=SURFACE)
    for i, seg in enumerate(_segments(xy_raw, show_raw)):
        ax.plot(seg[:, 0], seg[:, 1], color=RAW_GRAY, lw=4, solid_capstyle="round", label="сирий трек" if i == 0 else None)
    for i, seg in enumerate(_segments(xy_cl, show_cl)):
        ax.plot(seg[:, 0], seg[:, 1], color=SERIES[0], lw=1.6, label="після фільтра швидкості" if i == 0 else None)
    if smoothed is not None:
        show_sm = privacy_mask(smoothed.lat, smoothed.lon, private_points, trim_m)
        xy_sm = to_local_xy(smoothed.lat, smoothed.lon, origin) - shift
        for i, seg in enumerate(_segments(xy_sm, show_sm)):
            ax.plot(seg[:, 0], seg[:, 1], color=SERIES[2], lw=1.4, ls=(0, (3, 2)), label="+ медіанний фільтр" if i == 0 else None)
    removed = (res.reasons != KEPT) & show_raw
    if removed.any():
        ax.scatter(xy_raw[removed, 0], xy_raw[removed, 1], s=60, facecolor=SERIES[1], edgecolor=SURFACE, lw=2,
                   zorder=5, label=f"видалені точки ({int(removed.sum())})")
    ax.set_aspect("equal")
    _style(ax, title, "метри (схід)", "метри (північ)")
    ax.legend(frameon=False, fontsize=8, labelcolor=INK_2, loc="best")
    fig.text(0.01, 0.005, f"Без підкладки; точки ближче {trim_m:.0f} м до дому, старту й фінішу приховано.",
             fontsize=7, color=INK_2)
    fig.tight_layout()
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)
    return {"shown_raw": int(show_raw.sum()), "hidden_raw": int((~show_raw).sum())}


def plot_sweep(rows: list[dict], path: Path, title: str) -> None:
    """Two panels (one measure each, no dual axis): removed share and distance vs threshold."""
    th = [r["v_max_kmh"] for r in rows]
    labels = [("∞" if not np.isfinite(t) else f"{t:g}") for t in th]
    x = np.arange(len(th))
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(10, 3.8), facecolor=SURFACE)
    a1.bar(x, [100 * r["removed_share"] for r in rows], color=SERIES[0], width=0.6)
    for xi, r in zip(x, rows):
        a1.text(xi, 100 * r["removed_share"], f"{r['removed_speed']}", ha="center", va="bottom", fontsize=7, color=INK_2)
    a1.set_xticks(x, labels)
    _style(a1, "Частка видалених точок, %", "поріг швидкості, км/год", "%")
    a2.plot(x, [r["clean_distance_m"] for r in rows], color=SERIES[0], lw=2, marker="o", ms=5)
    a2.axhline(rows[-1]["raw_distance_m"], color=RAW_GRAY, lw=1, ls="--")
    a2.text(x[0], rows[-1]["raw_distance_m"], " сира дистанція", fontsize=7, color=INK_2, va="bottom")
    a2.set_xticks(x, labels)
    _style(a2, "Дистанція після очищення, м", "поріг швидкості, км/год", "м")
    fig.suptitle(title, fontsize=11, color=INK, x=0.01, ha="left")
    fig.tight_layout()
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def plot_step_speeds(speeds_kmh: np.ndarray, thresholds: list[float], path: Path, title: str) -> None:
    fig, ax = plt.subplots(figsize=(7, 3.6), facecolor=SURFACE)
    ax.hist(speeds_kmh, bins=np.arange(0, max(32, np.nanmax(speeds_kmh) + 2), 1), color=SERIES[0],
            edgecolor=SURFACE, linewidth=1)
    for t in thresholds:
        ax.axvline(t, color=SERIES[1], lw=1.2, ls="--")
        ax.text(t, ax.get_ylim()[1] * 0.95, f" {t:g}", color=INK_2, fontsize=7, va="top")
    _style(ax, title, "швидкість між сусідніми точками, км/год", "кроків")
    fig.tight_layout()
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)


def plot_synthetic(summary: list[dict], path: Path) -> None:
    """Loop distance error and p95 deviation vs noise, one line per cleaning variant."""
    variants = list(dict.fromkeys(r["variant"] for r in summary))
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(10, 3.8), facecolor=SURFACE)
    for k, v in enumerate(variants):
        rs = sorted((r for r in summary if r["variant"] == v), key=lambda r: r["noise_m"])
        nx = [r["noise_m"] for r in rs]
        if v != "сирий":
            a1.plot(nx, [100 * r["distance_error_share_mean"] for r in rs], color=SERIES[k], lw=2, marker="o", ms=5, label=v)
        else:
            lo, hi = (100 * min(r["distance_error_share_mean"] for r in rs), 100 * max(r["distance_error_share_mean"] for r in rs))
            raw_note = f"сирий: від +{lo:.0f} до +{hi:.0f} % (поза шкалою)"
        a2.plot(nx, [r["dev_p95_m_mean"] for r in rs], color=SERIES[k], lw=2, marker="o", ms=5, label=v)
    a1.axhline(0, color=INK_2, lw=0.8)
    a1.text(0.02, 0.97, raw_note, transform=a1.transAxes, fontsize=8, color=INK_2, va="top")
    _style(a1, "Похибка дистанції проти 400 м × кола, %", "шум GPS σ, м", "%")
    _style(a2, "95-й перцентиль відхилення від кола, м", "шум GPS σ, м", "м")
    a2.legend(frameon=False, fontsize=8, labelcolor=INK_2, loc="upper left")
    fig.suptitle("Синтетичне коло 400 м: 3 кола, крок 10 с, 4 стрибки по 200 м, 10 запусків на точку", fontsize=11, color=INK, x=0.01, ha="left")
    fig.tight_layout()
    fig.savefig(path, dpi=150, facecolor=SURFACE)
    plt.close(fig)
