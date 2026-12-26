"""Redraw peak_level_chart.svg from a recorded runs.csv (no new measurements).

    python -m evaluation.redraw_chart evaluation/results
"""

import csv
import sys
from pathlib import Path

from evaluation.chart import peak_level_chart
from evaluation.run_experiments import MODE_LABELS, MODES

folder = Path(sys.argv[1] if len(sys.argv) > 1 else "evaluation/results")
rows = list(csv.DictReader((folder / "runs.csv").open()))
peaks = {MODE_LABELS[m]: [float(r["peak_level"]) for r in rows if r["mode"] == m] for m in MODES}
spills = {MODE_LABELS[m]: [float(r["spilled_litres"]) for r in rows if r["mode"] == m] for m in MODES}
(folder / "peak_level_chart.svg").write_text(peak_level_chart(peaks, spills))
