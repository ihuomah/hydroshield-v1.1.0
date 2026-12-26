"""Tests for the twin backend's event record (hmi/server.py): each event has a kind, so the
interface can tell a rejected command, a detected anomaly, a safety trip, a completed
recovery and a reset apart."""

import pytest

from hmi.server import MODES, Twin, explain_write


@pytest.fixture
def twin():
    return Twin()


def kinds(twin):
    return [event["kind"] for event in twin.events]


def test_trip_recovery_and_release_are_separate_events(twin):
    twin.track_plc(interlock=0, pump_cmd=1)
    twin.track_plc(interlock=1, pump_cmd=1)        # latched, pump draining
    twin.track_plc(interlock=1, pump_cmd=1)
    twin.track_plc(interlock=1, pump_cmd=0)        # pumped down to 55%
    twin.track_plc(interlock=1, pump_cmd=0)
    twin.track_plc(interlock=0, pump_cmd=1)        # authorised reset
    assert kinds(twin) == ["trip", "recovery", "release"]


def test_recovery_reported_at_once_when_already_at_a_safe_level(twin):
    twin.track_plc(interlock=1, pump_cmd=0)
    assert kinds(twin) == ["trip", "recovery"]


def test_second_incident_reports_recovery_again(twin):
    for state in [(1, 0), (0, 1), (1, 1), (1, 0)]:
        twin.track_plc(*state)
    assert kinds(twin) == ["trip", "recovery", "release", "trip", "recovery"]


def test_guard_decisions_become_command_events_but_routine_polling_does_not(twin):
    base = {"type": "guard", "function_code": 6, "address": 1, "rule": 1, "exception_code": 1,
            "reason": "write from unauthorised address", "technique": "T1692.001"}
    twin.on_guard({**base, "decision": "deny", "source": "127.0.0.66"})
    twin.on_guard({**base, "decision": "allow", "source": "127.0.0.20", "function_code": 3, "rule": None,
                   "exception_code": None})
    assert kinds(twin) == ["command"]
    assert twin.events[0]["decision"]["source"] == "127.0.0.66"
    assert twin.guard["counts"] == {"deny": 1, "allow": 1}


def test_anomaly_and_attack_steps_are_typed(twin):
    twin.on_verifier({"type": "event", "kind": "alarm", "text": "Reported level contradicts physics",
                      "residual": 2.3, "expected": 4.0, "observed": 1.7})
    twin.on_attacker({"type": "attack_started", "time": 1.0})
    twin.on_attacker({"type": "attack_step", "step": 1, "title": "Freeze", "accepted": False,
                      "detail": "Rejected", "time": 1.1})
    assert kinds(twin) == ["anomaly", "attack", "attack_step"]
    assert twin.events[0]["residual"] == 2.3


def test_overflow_reported_once(twin):
    for litres in (0.0, 15.0, 30.0):
        twin.on_sim({"type": "sim", "spilled_litres": litres})
    assert kinds(twin) == ["overflow"]


def supply(in_service, outage=0.0, unserved=0.0):
    return {"in_service": in_service, "longest_outage_s": outage, "unserved_litres": unserved}


def test_supply_interruption_and_restoration_reported_once_each(twin):
    for state in [supply(True), supply(False), supply(False, 0.2, 10), supply(True, 12.0, 600), supply(True, 12.0, 600)]:
        twin.on_sim({"type": "sim", "spilled_litres": 0.0, "supply": state})
    assert kinds(twin) == ["supply_lost", "supply_restored"]
    assert "12 s" in twin.events[1]["text"] and "600 litres" in twin.events[1]["text"]


def test_sim_messages_without_supply_are_ignored_for_service(twin):
    twin.on_sim({"type": "sim", "spilled_litres": 0.0})
    assert kinds(twin) == []


def test_event_ids_increase(twin):
    twin.track_plc(1, 0)
    ids = [event["id"] for event in twin.events]
    assert ids == sorted(ids) and len(set(ids)) == len(ids)


@pytest.mark.parametrize("result, latched, expected", [
    ({"ok": True}, False, "accepted"),
    ({"ok": False, "exception_code": 1}, True, "refused by the PLC: the safety interlock is engaged"),
    ({"ok": False, "exception_code": 3}, False, "rejected by the command filter: unsafe at the current level or setting"),
    ({"ok": False, "exception_code": 2}, False, "rejected by the command filter: not permitted"),
    ({"ok": False, "error": "timeout"}, False, "no answer from the control network"),
])
def test_operator_outcomes_are_explained(result, latched, expected):
    assert explain_write(result, latched) == expected


def test_protected_facility_is_the_default_and_lab_modes_are_marked():
    assert MODES[0]["id"] == "full" and not MODES[0]["lab"]
    assert all(mode["lab"] for mode in MODES[1:])
    assert Twin().mode["id"] == "full"


def test_events_carry_the_run_and_replay_returns_only_this_run(twin):
    twin.add_event("demo", "Demo reset", kind="demo")
    twin.run_id += 1
    twin.add_event("plc", "Safety interlock LATCHED", kind="trip")
    replay = twin.replay()
    assert [event["run"] for event in twin.events] == [1, 2]
    assert replay["run"] == 2 and [event["kind"] for event in replay["events"]] == ["trip"]


def test_recording_keeps_frames_without_the_guard_decision_list(twin):
    twin.sim, twin.sim_received = {"type": "sim", "actual_level": 55.0}, 0.0
    twin.guard.update(recent=[{"decision": "deny"}], counts={"deny": 1}, mode="enforce")
    twin.record(twin.snapshot())
    frame = twin.replay()["frames"][0]
    assert frame["sim"]["actual_level"] == 55.0 and frame["run"] == twin.run_id
    assert frame["guard"] == {"mode": "enforce", "counts": {"deny": 1}, "connected": False}


def test_recording_skips_frames_before_the_simulation_is_known(twin):
    twin.record(twin.snapshot())
    assert twin.replay()["frames"] == []


def test_recording_is_bounded(twin):
    twin.sim = {"type": "sim", "actual_level": 55.0}
    for _ in range(twin.recording.maxlen + 50):
        twin.record(twin.snapshot())
    assert len(twin.recording) == twin.recording.maxlen


def test_a_second_launch_while_an_attack_runs_is_refused(twin):
    import asyncio
    twin.attack["running"] = True
    result = asyncio.run(twin.launch_attack())
    assert result == {"ok": False, "error": "an attack is already running"}


def test_attack_steps_after_a_reset_are_not_recorded(twin):
    twin.on_attacker({"type": "attack_step", "step": 2, "title": "Open", "accepted": True, "detail": "", "time": 1.0})
    assert twin.attack["steps"] == [] and kinds(twin) == []
