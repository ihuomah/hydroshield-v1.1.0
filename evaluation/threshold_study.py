"""Offline study of Verifier's threshold: residuals in normal operation vs under attack.

Runs the real plant, PLC and detector code in simulated time (no network),
so hours of operation take seconds. Verifier's network behaviour is
approximated: it samples at 5 Hz with timing jitter. With --skew > 0, a
fraction of samples pair a level reading with meter readings from the next
plant tick, which is what Verifier's snapshot check (meters, level, meters)
prevents in the real runtime. Results feed docs/test_results.md.

    python -m evaluation.threshold_study
    python -m evaluation.threshold_study --skew 0.5
"""

import argparse
import random

from plant.flow_meters import FlowMeters
from plant.physics import Reservoir
from plant.plc import INLET_CMD, LEVEL_REPORTED, OVERRIDE_ENABLE, OVERRIDE_VALUE, PLC, PUMP_CMD
from verifier.detector import Sample, WaterBalanceDetector

TICK_S = 0.1
TICKS_PER_SAMPLE = 2        # 5 Hz


def simulate(seed: int, seconds: float, attack_at: float | None = None, skew: float = 0.0):
    """Yield (time, check) for every Verifier check; optionally run the attack."""
    tank = Reservoir(seed=seed)
    plc = PLC(tank)
    meters = FlowMeters(tank)
    detector = WaterBalanceDetector()
    jitter = random.Random(seed + 1000)
    attack_steps = {}
    if attack_at is not None:
        attack_steps = {round(attack_at / TICK_S): "override",
                        round((attack_at + 1.5) / TICK_S): "inlet",
                        round((attack_at + 3.0) / TICK_S): "pump"}
    pending_level = None
    for tick in range(round(seconds / TICK_S)):
        step = attack_steps.get(tick)
        if step == "override":
            plc.write_control(OVERRIDE_VALUE, plc.control[LEVEL_REPORTED])
            plc.write_control(OVERRIDE_ENABLE, 1)
        elif step == "inlet":
            plc.write_control(INLET_CMD, 1)
        elif step == "pump":
            plc.write_control(PUMP_CMD, 0)
        plc.scan()
        tank.step()
        meters.update()
        if tick % TICKS_PER_SAMPLE == 0:
            level = plc.control[LEVEL_REPORTED] / 10
            if jitter.random() < skew:          # meter read lands after the next tick
                pending_level = level
                continue
            yield from _check(detector, tick, level, meters, jitter)
        elif pending_level is not None:
            yield from _check(detector, tick - 1, pending_level, meters, jitter)
            pending_level = None


def _check(detector, tick, level, meters, jitter):
    t = tick * TICK_S + jitter.gauss(0, 0.01)
    q_in, q_out = (r / 10 for r in meters.registers)
    yield t, detector.update(Sample(t, level, q_in, q_out))


def normal_study(seeds: int, minutes: float, skew: float) -> None:
    worst, alarms, checks = 0.0, 0, 0
    above = 0
    for seed in range(seeds):
        for _, check in simulate(seed, minutes * 60, skew=skew):
            if check.residual is None:
                continue
            checks += 1
            worst = max(worst, check.residual)
            above += check.residual > 1.0
            alarms += check.alarm and check.streak == 3
    print(f"Normal operation: {seeds} runs x {minutes:g} min, read skew {skew:g}, {checks} checks")
    print(f"  largest residual {worst:.3f} pp; checks above 1.0 pp: {above}; alarms: {alarms}")


def attack_study(seeds: int, skew: float) -> None:
    delays = []
    for seed in range(seeds):
        attack_at = 30.0 + seed % 10        # vary where in the fill/drain cycle the attack lands
        for t, check in simulate(seed, attack_at + 20, attack_at, skew):
            if t >= attack_at and check.alarm:
                delays.append(t - attack_at)
                break
    print(f"Attack: {seeds} runs, detected {len(delays)}/{seeds}")
    if delays:
        print(f"  detection delay min {min(delays):.2f} s, mean {sum(delays)/len(delays):.2f} s, max {max(delays):.2f} s")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--seeds", type=int, default=20)
    parser.add_argument("--minutes", type=float, default=10)
    parser.add_argument("--skew", type=float, default=0.0, help="fraction of skewed samples (0-1)")
    args = parser.parse_args()
    normal_study(args.seeds, args.minutes, args.skew)
    attack_study(args.seeds, args.skew)
