"""Tests for plant/physics.py: water balance, overflow, noise."""

import statistics

import pytest

from plant.flow_meters import FlowMeters, to_register
from plant.physics import Reservoir, level_rate


# Water-balance rates
@pytest.mark.parametrize(
    "inlet_open, pump_on, expected",
    [
        (True, True, 2.0),     # normal filling
        (False, True, -1.0),   # normal draining
        (True, False, 3.0),    # the attack's end state
        (False, False, 0.0),   # nothing in, nothing out
    ],
)
def test_level_rate(inlet_open, pump_on, expected):
    assert level_rate(inlet_open, pump_on) == pytest.approx(expected)


# Time stepping
def test_one_second_of_filling_adds_two_percent():
    tank = Reservoir(level=55.0)
    tank.inlet_open, tank.pump_on = True, True
    for _ in range(10):          # 10 ticks of 0.1 s = 1 s
        tank.step()
    assert tank.actual_level == pytest.approx(57.0)


# Overflow and spill accounting
def test_overflow_caps_level_and_counts_spill():
    tank = Reservoir(level=99.0)
    tank.inlet_open, tank.pump_on = True, False   # +3 %/s
    for _ in range(10):          # would reach 102%
        tank.step()
    assert tank.actual_level == pytest.approx(100.0)
    assert tank.spilled_litres == pytest.approx(100.0)   # 2% x 50 L


def test_level_never_goes_below_zero():
    tank = Reservoir(level=0.5)
    tank.inlet_open, tank.pump_on = False, True   # -1 %/s
    for _ in range(10):
        tank.step()
    assert tank.actual_level == 0.0


# Sensor noise
def test_same_seed_gives_identical_readings():
    a, b = Reservoir(seed=7), Reservoir(seed=7)
    assert [a.read_level() for _ in range(50)] == [b.read_level() for _ in range(50)]
    assert [a.read_flows() for _ in range(50)] == [b.read_flows() for _ in range(50)]


def test_level_noise_has_spec_spread():
    tank = Reservoir(level=55.0)
    readings = [tank.read_level() for _ in range(10_000)]
    assert statistics.mean(readings) == pytest.approx(55.0, abs=0.02)
    assert statistics.stdev(readings) == pytest.approx(0.2, abs=0.01)


def test_flow_noise_has_spec_spread():
    tank = Reservoir()
    tank.inlet_open = True
    q_ins = [tank.read_flows()[0] for _ in range(10_000)]
    assert statistics.mean(q_ins) == pytest.approx(150.0, abs=0.2)
    assert statistics.stdev(q_ins) == pytest.approx(3.0, abs=0.15)   # 2% of 150


def test_no_flow_reads_zero():
    tank = Reservoir()
    tank.inlet_open, tank.pump_on = False, False
    assert tank.read_flows() == (0.0, 0.0)


# Flow meters
def test_to_register_scales_and_clamps():
    assert to_register(150.0) == 1500
    assert to_register(49.96) == 500
    assert to_register(-1.0) == 0          # never negative
    assert to_register(10_000.0) == 65535  # never above a 16-bit register


def test_flow_meters_report_scaled_flows():
    tank = Reservoir()
    tank.inlet_open, tank.pump_on = True, True
    meters = FlowMeters(tank)
    meters.update()
    q_in, q_out = meters.registers
    assert 1350 < q_in < 1650     # 150 L/s x 10, within noise
    assert 450 < q_out < 550      # 50 L/s x 10, within noise


def test_flow_meters_read_zero_when_idle():
    tank = Reservoir()
    tank.inlet_open, tank.pump_on = False, False
    meters = FlowMeters(tank)
    meters.update()
    assert meters.registers == [0, 0]
