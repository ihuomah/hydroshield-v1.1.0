"""Tests for verifier/detector.py: no false alarms in normal operation; frozen readings caught."""

import pytest

from evaluation.threshold_study import simulate
from verifier.detector import Sample, WaterBalanceDetector


def feed(detector, levels, q_in=0.0, q_out=50.0, dt=0.2):
    checks = []
    for i, level in enumerate(levels):
        checks.append(detector.update(Sample(i * dt, level, q_in, q_out)))
    return checks


def test_no_verdict_until_a_full_window_is_available():
    checks = feed(WaterBalanceDetector(), [55.0] * 12)
    assert all(not c.consistent and c.residual is None for c in checks)


def test_consistent_readings_pass():
    levels = [55.0 - 0.2 * i for i in range(20)]       # draining at -1 %/s, as 50 L/s out says
    checks = feed(WaterBalanceDetector(), levels)
    assert checks[-1].consistent and checks[-1].residual == pytest.approx(0.0, abs=1e-9)
    assert checks[-1].expected == pytest.approx(-2.0)


def test_frozen_reading_raises_alarm_after_three_checks():
    checks = feed(WaterBalanceDetector(), [55.0] * 20)   # flow says -1 %/s, reading never moves
    streaks = [c.streak for c in checks if c.residual is not None]
    assert streaks[:3] == [1, 2, 3]
    assert checks[14].alarm and not checks[13].alarm


def test_reset_clears_history():
    detector = WaterBalanceDetector()
    feed(detector, [55.0] * 20)
    detector.reset()
    assert detector.update(Sample(0, 55.0, 0, 50)).residual is None


@pytest.mark.parametrize("seed", range(5))
def test_ten_minutes_of_normal_operation_raise_no_alarm(seed):
    checks = [check for _, check in simulate(seed, 600)]
    assert not any(check.alarm for check in checks)


@pytest.mark.parametrize("seed", range(5))
def test_attack_is_detected_within_four_seconds(seed):
    attack_at = 30.0 + seed
    times = [t for t, check in simulate(seed, attack_at + 15, attack_at) if t >= attack_at and check.alarm]
    assert times and times[0] - attack_at < 4.0


def test_sample_in_flight_during_a_clear_is_discarded():
    """A demo reset (clear) while a snapshot is being read must not leave a pre-reset sample in the window."""
    import asyncio

    from verifier.__main__ import Verifier

    async def scenario():
        verifier = Verifier(armed=True)
        written = []

        async def connected():
            return None

        async def snapshot():
            verifier.clear()                # the reset arrives while this read is in flight
            return Sample(0.0, 90.0, 0.0, 50.0)

        async def write(address, value):
            written.append((address, value))

        verifier._ensure_connected, verifier._snapshot, verifier._write = connected, snapshot, write
        await verifier.cycle()
        return verifier, written

    verifier, written = asyncio.run(scenario())
    assert len(verifier.detector._samples) == 0
    assert verifier.last_sample is None and written == []
