"""Reservoir physics model.

This module holds the *actual* state of the plant: the true water level.
Only the display and the evaluation may read `actual_level` directly.
The PLC, Guard and Verifier only ever see noisy sensor readings.
"""

import random

# Plant parameters
CAPACITY_L = 5000
INFLOW_LPS = 150.0            # inlet valve open
OUTFLOW_LPS = 50.0            # outlet pump running
LITRES_PER_PERCENT = CAPACITY_L / 100   # 50 L = 1% of level
TICK_S = 0.1                  # 10 updates per second
START_LEVEL = 55.0            # middle of the normal 50-60% band

# Sensor noise
LEVEL_NOISE_SD = 0.2          # level sensor: sigma of 0.2 percentage points
FLOW_NOISE_FRACTION = 0.02    # flow meters: sigma of 2% of the true flow
DEFAULT_SEED = 42             # fixed seed for reproducibility


def level_rate(inlet_open: bool, pump_on: bool) -> float:
    """Water balance: change in level, in % per second."""
    q_in = INFLOW_LPS if inlet_open else 0.0
    q_out = OUTFLOW_LPS if pump_on else 0.0
    return (q_in - q_out) / LITRES_PER_PERCENT


class Reservoir:
    """One tank, one inlet valve, one outlet pump, one level sensor, two flow meters."""

    def __init__(self, level: float = START_LEVEL, seed: int = DEFAULT_SEED):
        self.actual_level = level
        self.inlet_open = False
        self.pump_on = True
        self.spilled_litres = 0.0
        # Separate random streams, so reading one sensor never shifts another's noise.
        self._level_rng = random.Random(seed)
        self._flow_rng = random.Random(seed + 1)

    @property
    def q_in(self) -> float:
        """True inflow in L/s."""
        return INFLOW_LPS if self.inlet_open else 0.0

    @property
    def q_out(self) -> float:
        """True outflow in L/s."""
        return OUTFLOW_LPS if self.pump_on else 0.0

    def step(self, dt: float = TICK_S) -> None:
        """Advance the physics by dt seconds."""
        new_level = self.actual_level + level_rate(self.inlet_open, self.pump_on) * dt
        if new_level > 100.0:
            self.spilled_litres += (new_level - 100.0) * LITRES_PER_PERCENT
            new_level = 100.0
        self.actual_level = max(0.0, new_level)

    def read_level(self) -> float:
        """What the level sensor reports: actual level plus noise, within 0-100%."""
        noisy = self.actual_level + self._level_rng.gauss(0, LEVEL_NOISE_SD)
        return min(100.0, max(0.0, noisy))

    def read_flows(self) -> tuple[float, float]:
        """What the two flow meters report, in L/s: (q_in, q_out) with noise."""
        q_in = self.q_in * (1 + self._flow_rng.gauss(0, FLOW_NOISE_FRACTION))
        q_out = self.q_out * (1 + self._flow_rng.gauss(0, FLOW_NOISE_FRACTION))
        return max(0.0, q_in), max(0.0, q_out)
