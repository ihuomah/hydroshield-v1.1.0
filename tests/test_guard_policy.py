"""Tests for Guard's five policy rules."""

import struct

import pytest

from guard.modbus_frames import parse_request
from guard.policy import Policy, StateRequired

HMI = "127.0.0.20"          # loopback default for HMI_SOURCE
ATTACKER = "127.0.0.66"
NORMAL_STATE = [550, 0, 1, 500, 600]      # level 55%, inlet closed, pump on, setpoints 50/60


@pytest.fixture(scope="module")
def policy():
    return Policy()


def request(function: int, address: int, *values: int):
    if function == 3:
        pdu = struct.pack(">BHH", 3, address, values[0] if values else 1)
    elif function == 6:
        pdu = struct.pack(">BHH", 6, address, values[0])
    elif function == 16:
        pdu = struct.pack(f">BHHB{len(values)}H", 16, address, len(values), 2 * len(values), *values)
    else:
        pdu = struct.pack(">BHH", function, address, values[0] if values else 0)
    return parse_request(struct.pack(">HHHB", 1, 0, len(pdu) + 1, 1) + pdu)


def decide(policy, req, source=HMI, state=NORMAL_STATE):
    return policy.evaluate(req, source, state)


# Guard policy test cases
def test_operator_changes_setpoint_within_range(policy):
    assert decide(policy, request(6, 3, 450)).allowed


def test_operator_opens_inlet_at_55_percent(policy):
    assert decide(policy, request(6, 1, 1)).allowed


@pytest.mark.parametrize("req", [request(16, 5, 1, 570), request(6, 1, 1), request(6, 2, 0), request(6, 3, 500),
                                 request(5, 1, 0xFF00)])
def test_any_write_from_attacker_is_denied_with_01(policy, req):
    decision = decide(policy, req, source=ATTACKER)
    assert not decision.allowed and decision.rule == 1 and decision.exception_code == 1


@pytest.mark.parametrize("address", [5, 6])
def test_override_write_even_from_hmi_is_denied_with_02(policy, address):
    decision = decide(policy, request(6, address, 1))
    assert (decision.allowed, decision.rule, decision.exception_code) == (False, 3, 2)
    assert "T0835" in decision.technique


@pytest.mark.parametrize("address, value", [(3, 200), (3, 750), (4, 300), (4, 900)])
def test_setpoint_outside_safe_range_is_denied_with_03(policy, address, value):
    decision = decide(policy, request(6, address, value))
    assert (decision.allowed, decision.rule, decision.exception_code) == (False, 4, 3)
    assert decision.technique.startswith("T0836")


def test_setpoints_too_close_together_are_denied(policy):
    assert decide(policy, request(16, 3, 600, 620)).rule == 4
    assert decide(policy, request(16, 3, 550, 600)).allowed


def test_open_inlet_at_88_percent_is_denied_with_03(policy):
    decision = decide(policy, request(6, 1, 1), state=[880, 0, 1, 500, 600])
    assert (decision.allowed, decision.rule, decision.exception_code) == (False, 5, 3)


def test_pump_start_below_20_percent_is_denied(policy):
    assert decide(policy, request(6, 2, 1), state=[150, 0, 0, 500, 600]).rule == 5
    assert decide(policy, request(6, 2, 1), state=[250, 0, 0, 500, 600]).allowed


def test_closing_inlet_and_stopping_pump_are_always_allowed_for_hmi(policy):
    assert decide(policy, request(6, 1, 0), state=[950, 1, 1, 500, 600]).allowed
    assert decide(policy, request(6, 2, 0), state=[150, 0, 1, 500, 600]).allowed


# Other rules
def test_disallowed_function_code_is_denied_by_rule_2(policy):
    decision = decide(policy, request(43, 0), source=HMI)
    assert (decision.allowed, decision.rule, decision.exception_code) == (False, 2, 1)


@pytest.mark.parametrize("address", [0, 7, 8, 10])
def test_writes_to_read_only_registers_are_denied_by_rule_3(policy, address):
    assert decide(policy, request(6, address, 1)).rule == 3


def test_reset_request_from_hmi_is_allowed_without_plant_state(policy):
    assert policy.evaluate(request(6, 9, 1), HMI).allowed


def test_reads_are_allowed_from_anyone_but_noted_from_others(policy):
    assert policy.evaluate(request(3, 0, 11), HMI).technique is None
    attacker_read = policy.evaluate(request(3, 0, 1), ATTACKER)
    assert attacker_read.allowed and attacker_read.technique.startswith("T0801")


def test_state_is_requested_only_when_rules_4_and_5_need_it(policy):
    with pytest.raises(StateRequired):
        policy.evaluate(request(6, 1, 1), HMI)
    assert policy.evaluate(request(6, 1, 1), ATTACKER).rule == 1      # rule 1 needs no plant read
