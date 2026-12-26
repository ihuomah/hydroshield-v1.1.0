"""Tests for plant/plc.py: deadband control, override, high trip, interlock, reset."""

import pytest

from plant.physics import Reservoir
from plant.plc import (
    HIGH_TRIP, INLET_CMD, INTERLOCK_STATE, LEVEL_REPORTED, OVERRIDE_ENABLE,
    OVERRIDE_VALUE, PLC, PUMP_CMD, RESET_GRANTED, RESET_REFUSED_INCONSISTENT,
    RESET_REFUSED_LEVEL, RESET_REFUSED_OVERRIDE, RESET_REQUEST, RESET_STATUS,
    S_INTERLOCK_STATE, S_LEVEL_REPORTED, S_TRIP, S_VERIFIER_CONSISTENT,
    SP_HIGH, SP_LOW, WriteRejected, level_to_register,
)

TICKS_PER_SECOND = 10


def make_plc(level: float = 55.0, seed: int = 42) -> tuple[Reservoir, PLC]:
    tank = Reservoir(level=level, seed=seed)
    return tank, PLC(tank)


def run(tank: Reservoir, plc: PLC, seconds: float, heartbeat: int | None = None) -> None:
    """Run the plant loop in the same order as the runtime: scan, step."""
    for _ in range(round(seconds * TICKS_PER_SECOND)):
        if heartbeat is not None:
            plc.write_safety(S_VERIFIER_CONSISTENT, heartbeat)
        plc.scan()
        tank.step()


# Defaults and register conversion
def test_defaults_match_spec():
    _, plc = make_plc()
    assert plc.control[PUMP_CMD] == 1
    assert plc.control[SP_LOW] == 500
    assert plc.control[SP_HIGH] == 600
    assert plc.control[HIGH_TRIP] == 900
    assert plc.control[INTERLOCK_STATE] == 0
    assert not plc.latched


def test_level_to_register_scales_and_clamps():
    assert level_to_register(55.04) == 550
    assert level_to_register(-3.0) == 0
    assert level_to_register(120.0) == 1000


# Deadband control
def test_inlet_opens_below_low_setpoint():
    tank, plc = make_plc(level=45.0)
    plc.scan()
    assert plc.control[INLET_CMD] == 1 and tank.inlet_open


def test_inlet_closes_above_high_setpoint():
    tank, plc = make_plc(level=65.0)
    plc.control[INLET_CMD] = 1
    plc.scan()
    assert plc.control[INLET_CMD] == 0 and not tank.inlet_open


@pytest.mark.parametrize("command", [0, 1])
def test_command_held_inside_the_band(command):
    tank, plc = make_plc(level=55.0)
    plc.write_control(INLET_CMD, command)
    plc.scan()
    assert plc.control[INLET_CMD] == command


def test_normal_operation_holds_level_in_band_for_ten_minutes():
    tank, plc = make_plc()
    levels = []
    for _ in range(600 * TICKS_PER_SECOND):
        plc.scan()
        tank.step()
        levels.append(tank.actual_level)
    assert min(levels) > 49.5
    assert max(levels) < 60.5
    assert tank.spilled_litres == 0.0


def test_pump_is_never_forced_in_normal_operation():
    tank, plc = make_plc(level=10.0)
    plc.write_control(PUMP_CMD, 0)
    run(tank, plc, 5)
    assert plc.control[PUMP_CMD] == 0
    plc.write_control(PUMP_CMD, 1)
    run(tank, plc, 1)
    assert plc.control[PUMP_CMD] == 1


# Sensor override
def test_override_freezes_reported_value_and_safety_mirror():
    tank, plc = make_plc(level=55.0)
    plc.write_control(OVERRIDE_VALUE, 570)
    plc.write_control(OVERRIDE_ENABLE, 1)
    tank.actual_level = 80.0
    plc.scan()
    assert plc.control[LEVEL_REPORTED] == 570
    assert plc.safety[S_LEVEL_REPORTED] == 570
    assert plc.live_level == pytest.approx(800, abs=10)


def test_high_trip_uses_reported_level():
    tank, plc = make_plc(level=95.0)
    plc.write_control(INLET_CMD, 1)
    plc.scan()
    assert plc.control[INLET_CMD] == 0           # honest reading: trip works

    tank, plc = make_plc(level=95.0)
    plc.write_control(OVERRIDE_VALUE, 570)
    plc.write_control(OVERRIDE_ENABLE, 1)
    plc.write_control(INLET_CMD, 1)
    plc.scan()
    assert plc.control[INLET_CMD] == 1           # frozen reading: trip blinded


# Rejected writes
@pytest.mark.parametrize("address", [LEVEL_REPORTED, HIGH_TRIP, INTERLOCK_STATE, RESET_STATUS, 11, 99])
def test_read_only_registers_are_rejected(address):
    _, plc = make_plc()
    with pytest.raises(WriteRejected) as error:
        plc.write_control(address, 1)
    assert error.value.exception_code == 2


@pytest.mark.parametrize("value", [-1, 65536])
def test_out_of_range_values_are_rejected(value):
    _, plc = make_plc()
    with pytest.raises(WriteRejected) as error:
        plc.write_control(SP_LOW, value)
    assert error.value.exception_code == 3


def test_safety_interface_accepts_only_trip_and_heartbeat():
    _, plc = make_plc()
    for address in (S_LEVEL_REPORTED, S_INTERLOCK_STATE, 4):
        with pytest.raises(WriteRejected):
            plc.write_safety(address, 1)
    with pytest.raises(WriteRejected):
        plc.write_safety(S_TRIP, 2)


# Attack sequence applied directly to PLC logic
def test_attack_sequence_overflows_tank_while_screen_shows_steady_value():
    tank, plc = make_plc()
    run(tank, plc, 30)                                  # settle into normal operation
    frozen = plc.control[LEVEL_REPORTED]
    plc.write_control(OVERRIDE_VALUE, frozen)
    plc.write_control(OVERRIDE_ENABLE, 1)
    run(tank, plc, 1.5)
    plc.write_control(INLET_CMD, 1)
    run(tank, plc, 1.5)
    plc.write_control(PUMP_CMD, 0)
    seconds_to_overflow = 0.0
    while tank.spilled_litres == 0.0 and seconds_to_overflow < 30:
        run(tank, plc, 0.1)
        seconds_to_overflow += 0.1
    assert plc.control[LEVEL_REPORTED] == frozen
    assert tank.actual_level == pytest.approx(100.0)
    assert 10 < seconds_to_overflow + 3.0 < 20         # expected overflow in about 15 s
    run(tank, plc, 5)
    assert tank.spilled_litres == pytest.approx(5 * 150, rel=0.05)   # inflow spills at 150 L/s


# Latched interlock
def attacked_and_tripped(level: float = 80.0) -> tuple[Reservoir, PLC]:
    tank, plc = make_plc(level=level)
    plc.write_control(OVERRIDE_VALUE, 570)
    plc.write_control(OVERRIDE_ENABLE, 1)
    plc.write_control(INLET_CMD, 1)
    plc.write_control(PUMP_CMD, 0)
    plc.scan()
    plc.write_safety(S_TRIP, 1)
    plc.scan()
    return tank, plc


def test_trip_latches_closes_inlet_and_revokes_override():
    tank, plc = attacked_and_tripped()
    assert plc.latched
    assert plc.control[INTERLOCK_STATE] == 1 and plc.safety[S_INTERLOCK_STATE] == 1
    assert plc.control[INLET_CMD] == 0 and not tank.inlet_open
    assert plc.control[OVERRIDE_ENABLE] == 0
    assert plc.control[LEVEL_REPORTED] == pytest.approx(800, abs=10)   # live sensor reading restored


@pytest.mark.parametrize("address", [INLET_CMD, PUMP_CMD, OVERRIDE_ENABLE, OVERRIDE_VALUE])
def test_latched_interlock_rejects_control_writes(address):
    _, plc = attacked_and_tripped()
    with pytest.raises(WriteRejected) as error:
        plc.write_control(address, 1)
    assert error.value.exception_code == 1


def test_latch_holds_when_verifier_clears_trip_and_is_not_cleared_by_time():
    tank, plc = attacked_and_tripped()
    run(tank, plc, 60, heartbeat=1)
    assert plc.latched
    assert plc.safety[S_TRIP] == 1


def test_recovery_pumps_down_to_55_percent_then_stops():
    tank, plc = attacked_and_tripped(level=95.0)
    levels = []
    for _ in range(80 * TICKS_PER_SECOND):
        plc.scan()
        tank.step()
        levels.append(tank.actual_level)
    assert not tank.inlet_open and not tank.pump_on
    assert 54.0 < tank.actual_level <= 55.5
    assert min(levels) > 54.0


def test_recovery_never_runs_pump_below_dry_run_limit():
    tank, plc = attacked_and_tripped(level=15.0)
    run(tank, plc, 5)
    assert not tank.pump_on
    assert tank.actual_level == pytest.approx(15.0)


# Authorised reset
def request_reset(tank: Reservoir, plc: PLC) -> int:
    plc.write_control(RESET_REQUEST, 1)
    plc.write_safety(S_VERIFIER_CONSISTENT, plc.safety[S_VERIFIER_CONSISTENT])
    plc.scan()
    tank.step()
    return plc.control[RESET_STATUS]


def test_reset_refused_while_readings_inconsistent():
    tank, plc = attacked_and_tripped(level=60.0)
    run(tank, plc, 15, heartbeat=0)
    assert request_reset(tank, plc) == RESET_REFUSED_INCONSISTENT
    assert plc.latched


def test_reset_refused_until_consistent_for_ten_seconds():
    tank, plc = attacked_and_tripped(level=60.0)
    run(tank, plc, 8, heartbeat=1)
    assert request_reset(tank, plc) == RESET_REFUSED_INCONSISTENT
    run(tank, plc, 3, heartbeat=1)
    assert request_reset(tank, plc) == RESET_GRANTED


def test_reset_refused_when_verifier_goes_silent():
    tank, plc = attacked_and_tripped(level=60.0)
    run(tank, plc, 12, heartbeat=1)
    run(tank, plc, 2)                   # no heartbeat for 2 s
    assert plc.safety[S_VERIFIER_CONSISTENT] == 0
    assert request_reset(tank, plc) == RESET_REFUSED_INCONSISTENT


def test_reset_refused_with_level_out_of_range():
    tank, plc = attacked_and_tripped(level=30.0)
    run(tank, plc, 12, heartbeat=1)
    assert request_reset(tank, plc) == RESET_REFUSED_LEVEL
    assert plc.latched


def test_reset_refused_with_override_active():
    tank, plc = attacked_and_tripped(level=60.0)
    run(tank, plc, 12, heartbeat=1)
    plc.control[OVERRIDE_ENABLE] = 1    # cannot happen over Modbus; checks the rule itself
    assert request_reset(tank, plc) == RESET_REFUSED_OVERRIDE


def test_granted_reset_resumes_automatic_control():
    tank, plc = attacked_and_tripped(level=95.0)
    run(tank, plc, 60, heartbeat=1)
    assert request_reset(tank, plc) == RESET_GRANTED
    assert not plc.latched
    assert plc.control[INTERLOCK_STATE] == 0 and plc.safety[S_TRIP] == 0
    assert plc.control[PUMP_CMD] == 1
    plc.write_control(INLET_CMD, 1)     # operator commands work again
    run(tank, plc, 60, heartbeat=1)
    assert 49.5 < tank.actual_level < 60.5


def test_trip_after_reset_latches_again():
    tank, plc = attacked_and_tripped(level=60.0)
    run(tank, plc, 12, heartbeat=1)
    assert request_reset(tank, plc) == RESET_GRANTED
    plc.write_safety(S_TRIP, 1)
    plc.scan()
    assert plc.latched


def test_reset_readiness_reports_the_plcs_own_conditions():
    from plant.physics import Reservoir
    from plant.plc import CONSISTENT_HOLD_S, OVERRIDE_ENABLE, PLC, S_TRIP, S_VERIFIER_CONSISTENT
    tank = Reservoir()
    plc = PLC(tank)
    plc.write_control(OVERRIDE_ENABLE, 1)
    plc.write_safety(S_TRIP, 1)
    plc.scan()
    ready = plc.reset_readiness()
    assert ready["latched"] and not ready["conditions_met"]
    assert ready["override_active"] is False          # the latch revoked the forced reading
    assert ready["consistent_required_s"] == CONSISTENT_HOLD_S
    for _ in range(round(CONSISTENT_HOLD_S / 0.1) + 5):
        plc.write_safety(S_VERIFIER_CONSISTENT, 1)
        plc.scan()
        tank.step()
    ready = plc.reset_readiness()
    assert ready["consistent_s"] >= CONSISTENT_HOLD_S and ready["level_ok"] and ready["conditions_met"]


def test_display_link_carries_the_plcs_reset_readiness():
    from plant.__main__ import Plant
    state = Plant().display_state()
    assert set(state["interlock"]) >= {"latched", "consistent_s", "consistent_required_s", "override_active", "level_ok", "conditions_met"}
    assert state["interlock"]["latched"] is False
