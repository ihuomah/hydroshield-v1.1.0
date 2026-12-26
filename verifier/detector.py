"""Windowed water-balance anomaly detection.

Over a sliding window, the level change the flow meters say *must* have
happened is compared with the level change the PLC *reports*:

    expected = integral of (Q_in - Q_out) over the window / 50 L per %
    observed = mean of the last 3 reported levels - mean of 3 levels one window earlier
    residual = |observed - expected|

Comparing totals over the same window, rather than instantaneous rates,
tolerates sensor noise and valve switching. Each window starts afresh, so
no trusted starting level is needed. This module is pure logic: it only
ever sees what Verifier reads on the safety network.
"""

from collections import deque
from dataclasses import dataclass

from plant.physics import LITRES_PER_PERCENT

SAMPLE_HZ = 5
WINDOW_S = 2.0
AVERAGE_OF = 3
THRESHOLD_PP = 1.0          # percentage points
CONSECUTIVE = 3

WINDOW_SAMPLES = round(WINDOW_S * SAMPLE_HZ)


@dataclass(frozen=True)
class Sample:
    time: float             # seconds
    level: float            # reported level, %
    q_in: float             # metered inflow, L/s
    q_out: float            # metered outflow, L/s


@dataclass(frozen=True)
class Check:
    expected: float | None  # expected level change over the window, pp
    observed: float | None  # observed (reported) level change, pp
    residual: float | None
    consistent: bool        # False until a full window is available
    streak: int             # consecutive checks above the threshold
    alarm: bool             # streak has reached CONSECUTIVE


class WaterBalanceDetector:
    def __init__(self, threshold: float = THRESHOLD_PP, consecutive: int = CONSECUTIVE):
        self.threshold = threshold
        self.consecutive = consecutive
        self._samples: deque[Sample] = deque(maxlen=WINDOW_SAMPLES + AVERAGE_OF)
        self._streak = 0

    def reset(self) -> None:
        self._samples.clear()
        self._streak = 0

    def update(self, sample: Sample) -> Check:
        self._samples.append(sample)
        if len(self._samples) < self._samples.maxlen:
            return Check(None, None, None, consistent=False, streak=0, alarm=False)

        samples = list(self._samples)
        old, new = samples[:AVERAGE_OF], samples[-AVERAGE_OF:]
        observed = mean(s.level for s in new) - mean(s.level for s in old)

        # Integrate metered net flow between the centres of the two averages.
        centre = AVERAGE_OF // 2
        span = samples[centre: len(samples) - centre]
        litres = sum(
            (a.q_in - a.q_out + b.q_in - b.q_out) / 2 * (b.time - a.time)
            for a, b in zip(span, span[1:])
        )
        expected = litres / LITRES_PER_PERCENT
        residual = abs(observed - expected)

        self._streak = self._streak + 1 if residual > self.threshold else 0
        return Check(expected, observed, residual, consistent=residual <= self.threshold,
                     streak=self._streak, alarm=self._streak >= self.consecutive)


def mean(values) -> float:
    values = list(values)
    return sum(values) / len(values)
