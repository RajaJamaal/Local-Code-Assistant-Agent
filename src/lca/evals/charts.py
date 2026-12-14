"""Horizontal bar charts as SVG, in a light and a dark variant, for the report.

One series per chart, so one hue (the reference palette's blue, validated
against both surfaces): the labels on the axis say which bar is which, and
no legend is needed. Bars are at most 20 px thick, square at the baseline and
rounded at the data end. An optional interval is drawn as a thin whisker in
the secondary ink, and each bar carries its value label at the tip. GitHub
shows the variant that matches the reader's theme through ``<picture>``.
"""

from __future__ import annotations

from dataclasses import dataclass
from html import escape
from typing import Literal

Mode = Literal["light", "dark"]

THEMES: dict[Mode, dict[str, str]] = {
    "light": {
        "surface": "#ffffff",
        "ink": "#191919",
        "ink2": "#666666",
        "grid": "#e7e7e7",
        "axis": "#c2c2c2",
        "bar": "#257de0",
    },
    "dark": {
        "surface": "#191919",
        "ink": "#efefef",
        "ink2": "#9c9c9c",
        "grid": "#303030",
        "axis": "#474747",
        "bar": "#338ced",
    },
}

WIDTH = 720
#: Room for a character of a 12 px label, generous for system-ui, so labels never clip.
CHAR_WIDTH = 7
VALUE_ROOM = 120
ROW = 38
BAR = 20
RADIUS = 4
TOP = 64
BOTTOM = 36
FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif"


@dataclass(frozen=True)
class Bar:
    """One bar: its axis label, value, optional interval and the text at its tip."""

    label: str
    value: float
    text: str
    low: float | None = None
    high: float | None = None


def _bar_path(x0: float, y: float, length: float) -> str:
    """A bar from ``x0``, square at the baseline and rounded at the data end."""
    r = min(RADIUS, length / 2, BAR / 2)
    x1 = x0 + length
    if length <= 0:
        return ""
    return (
        f"M{x0:.1f},{y:.1f} H{x1 - r:.1f} Q{x1:.1f},{y:.1f} {x1:.1f},{y + r:.1f} "
        f"V{y + BAR - r:.1f} Q{x1:.1f},{y + BAR:.1f} {x1 - r:.1f},{y + BAR:.1f} "
        f"H{x0:.1f} Z"
    )


def bar_chart(
    bars: list[Bar],
    *,
    title: str,
    subtitle: str,
    ticks: list[float],
    tick_format: str,
    mode: Mode,
) -> str:
    """The chart as an SVG document. ``ticks`` set the scale: the last is its maximum."""
    theme = THEMES[mode]
    scale_max = ticks[-1]
    longest = max((len(bar.label) for bar in bars), default=0)
    plot_x = min(WIDTH // 2, max(120, 26 + CHAR_WIDTH * longest))
    plot_w = WIDTH - plot_x - VALUE_ROOM
    height = TOP + ROW * len(bars) + BOTTOM

    def x(value: float) -> float:
        return plot_x + plot_w * max(0.0, min(value, scale_max)) / scale_max

    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{height}" '
        f'viewBox="0 0 {WIDTH} {height}" role="img" aria-labelledby="t d" '
        f'font-family="{FONT}">',
        f'<title id="t">{escape(title)}</title>',
        '<desc id="d">' + escape("; ".join(f"{b.label}: {b.text}" for b in bars)) + "</desc>",
        f'<rect width="{WIDTH}" height="{height}" rx="8" fill="{theme["surface"]}"/>',
        f'<text x="16" y="26" font-size="15" font-weight="600" fill="{theme["ink"]}">'
        f"{escape(title)}</text>",
        f'<text x="16" y="46" font-size="12" fill="{theme["ink2"]}">{escape(subtitle)}</text>',
    ]
    plot_top = TOP - 6
    plot_bottom = TOP + ROW * len(bars)
    for tick in ticks:
        tx = x(tick)
        color = theme["axis"] if tick == ticks[0] else theme["grid"]
        width = 1 if tick == ticks[0] else 0.75
        parts.append(
            f'<line x1="{tx:.1f}" y1="{plot_top}" x2="{tx:.1f}" y2="{plot_bottom}" '
            f'stroke="{color}" stroke-width="{width}"/>'
        )
        parts.append(
            f'<text x="{tx:.1f}" y="{plot_bottom + 18}" font-size="11" text-anchor="middle" '
            f'fill="{theme["ink2"]}" style="font-variant-numeric: tabular-nums">'
            f"{escape(tick_format.format(tick))}</text>"
        )
    for index, bar in enumerate(bars):
        y = TOP + ROW * index + (ROW - BAR) / 2
        middle = y + BAR / 2
        parts.append(
            f'<text x="{plot_x - 10}" y="{middle + 4:.1f}" font-size="12" text-anchor="end" '
            f'fill="{theme["ink"]}">{escape(bar.label)}</text>'
        )
        path = _bar_path(x(0) + 1, y, x(bar.value) - x(0) - 1)
        if path:
            parts.append(f'<path d="{path}" fill="{theme["bar"]}"/>')
        tip = x(bar.value)
        if bar.low is not None and bar.high is not None:
            lo, hi = x(bar.low), x(bar.high)
            parts.append(
                f'<g stroke="{theme["ink2"]}" stroke-width="1.5">'
                f'<line x1="{lo:.1f}" y1="{middle:.1f}" x2="{hi:.1f}" y2="{middle:.1f}"/>'
                f'<line x1="{lo:.1f}" y1="{middle - 5:.1f}" x2="{lo:.1f}" y2="{middle + 5:.1f}"/>'
                f'<line x1="{hi:.1f}" y1="{middle - 5:.1f}" x2="{hi:.1f}" y2="{middle + 5:.1f}"/>'
                "</g>"
            )
            tip = max(tip, hi)
        parts.append(
            f'<text x="{tip + 8:.1f}" y="{middle + 4:.1f}" font-size="12" '
            f'fill="{theme["ink"]}" style="font-variant-numeric: tabular-nums">'
            f"{escape(bar.text)}</text>"
        )
    parts.append("</svg>")
    return "\n".join(parts) + "\n"
