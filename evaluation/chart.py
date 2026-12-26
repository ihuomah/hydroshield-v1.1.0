"""The evaluation chart, "Peak water level under an identical attack", as a static SVG.

No plotting dependency is required. Each bar shows the mean peak level; dots show individual runs.
"""

from statistics import mean
from xml.sax.saxutils import escape

WIDTH, HEIGHT = 760, 470
LEFT, RIGHT, TOP, BOTTOM = 76, 24, 100, 70
SURFACE, INK, MUTED, GRID = "#ffffff", "#0f172a", "#475569", "#e2e8f0"
BAR, DOT, LIMIT = "#0e7490", "#0f172a", "#b91c1c"


def peak_level_chart(peaks: dict[str, list[float]], spills: dict[str, list[float]]) -> str:
    plot_w, plot_h = WIDTH - LEFT - RIGHT, HEIGHT - TOP - BOTTOM
    y = lambda level: TOP + plot_h * (1 - level / 100)
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {WIDTH} {HEIGHT}" width="{WIDTH}" height="{HEIGHT}"'
        f' font-family="Segoe UI, Helvetica, Arial, sans-serif" role="img"'
        f' aria-label="Peak water level under an identical attack, by protection mode">',
        f'<rect width="{WIDTH}" height="{HEIGHT}" fill="{SURFACE}"/>',
        f'<text x="{LEFT}" y="30" font-size="20" font-weight="700" fill="{INK}">Peak water level under an identical attack</text>',
        f'<text x="{LEFT}" y="52" font-size="14" fill="{MUTED}">Measured actual level, {len(next(iter(peaks.values())))}'
        f' runs per mode; bar = mean, dots = individual runs</text>',
    ]
    for level in range(0, 101, 20):
        parts.append(f'<line x1="{LEFT}" x2="{WIDTH - RIGHT}" y1="{y(level)}" y2="{y(level)}" stroke="{GRID}"/>')
        parts.append(f'<text x="{LEFT - 10}" y="{y(level) + 5}" font-size="13" fill="{MUTED}" text-anchor="end">{level}%</text>')
    parts.append(f'<line x1="{LEFT}" x2="{WIDTH - RIGHT}" y1="{y(100)}" y2="{y(100)}" stroke="{LIMIT}" stroke-width="2" stroke-dasharray="6 4"/>')
    parts.append(f'<text x="{WIDTH - RIGHT}" y="{y(100) - 6}" font-size="13" fill="{LIMIT}" text-anchor="end">Overflow (tank rim)</text>')

    slot = plot_w / len(peaks)
    bar_w = min(120, slot * 0.45)
    for i, (mode, values) in enumerate(peaks.items()):
        centre = LEFT + slot * (i + 0.5)
        average = mean(values)
        top = y(average)
        parts.append(f'<path d="M{centre - bar_w / 2},{y(0)} V{top + 4} q0,-4 4,-4 H{centre + bar_w / 2 - 4}'
                     f' q4,0 4,4 V{y(0)} Z" fill="{BAR}"><title>{escape(mode)}: mean peak {average:.1f}%</title></path>')
        for j, value in enumerate(values):
            offset = (j - (len(values) - 1) / 2) * min(8, (bar_w - 16) / max(1, len(values) - 1))
            parts.append(f'<circle cx="{centre + offset:.1f}" cy="{y(value):.1f}" r="4" fill="{DOT}" stroke="{SURFACE}"'
                         f' stroke-width="2"><title>{value:.1f}%</title></circle>')
        spilled = mean(spills[mode])
        detail = f"{spilled:,.0f} L spilled on average" if spilled else "no spill"
        label_y = min(top, y(max(values))) - 14
        parts.append(f'<text x="{centre}" y="{label_y:.1f}" font-size="15" font-weight="700" fill="{INK}" text-anchor="middle">mean {average:.1f}%</text>')
        parts.append(f'<text x="{centre}" y="{HEIGHT - BOTTOM + 24}" font-size="15" font-weight="600" fill="{INK}" text-anchor="middle">{escape(mode)}</text>')
        parts.append(f'<text x="{centre}" y="{HEIGHT - BOTTOM + 44}" font-size="13" fill="{MUTED}" text-anchor="middle">{detail}</text>')
    parts.append(f'<line x1="{LEFT}" x2="{WIDTH - RIGHT}" y1="{y(0)}" y2="{y(0)}" stroke="{MUTED}"/>')
    parts.append("</svg>")
    return "\n".join(parts) + "\n"
