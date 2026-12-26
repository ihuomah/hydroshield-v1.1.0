"""End-to-end test: every service as its own process, real Modbus TCP over loopback.

Runs the identical attack in all three modes through the twin's API and
checks the expected outcome for each configuration. Takes about two minutes.
Skip it with:  python -m pytest -m "not integration"
"""

import json
import time
import urllib.request

import pytest

import run_local

pytestmark = pytest.mark.integration

PORT_OFFSET = 300           # keep clear of a Docker lab or a demo on the default ports
ENV = {
    "HS_GUARD_FRONT": f"127.0.0.10:{1502 + PORT_OFFSET}",
    "HS_GUARD_OPS": f"127.0.0.10:{7001 + PORT_OFFSET}",
    "HS_HMI_WEB": f"127.0.0.1:{8000 + PORT_OFFSET}",
    "HS_PLC_CONTROL": f"127.0.0.30:{1502 + PORT_OFFSET}",
    "HS_PLC_SAFETY": f"127.0.0.32:{1502 + PORT_OFFSET}",
    "HS_FLOW_METERS": f"127.0.0.32:{1503 + PORT_OFFSET}",
    "HS_SIM_DISPLAY": f"127.0.0.30:{7000 + PORT_OFFSET}",
    "HS_VERIFIER_OPS": f"127.0.0.40:{7002 + PORT_OFFSET}",
    "HS_ATTACKER_TRIGGER": f"127.0.0.66:{7066 + PORT_OFFSET}",
}
URL = f"http://127.0.0.1:{8000 + PORT_OFFSET}"


def call(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(URL + path, data=data, headers={"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.load(response)


def wait_for(condition, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        state = call("/api/state")
        if condition(state):
            return state
        time.sleep(0.1)
    return None


@pytest.fixture(scope="module")
def lab(tmp_path_factory):
    env = {**ENV, "HS_GUARD_AUDIT": str(tmp_path_factory.mktemp("audit") / "audit.db")}
    processes = run_local.start_all(env)
    try:
        ready = None
        for _ in range(60):
            try:
                ready = wait_for(lambda s: s["operator"].get("connected") and s["sim"].get("age") is not None
                                 and s["attack"]["available"] and s["guard"]["connected"], 1)
            except OSError:
                time.sleep(0.5)
            if ready:
                break
        assert ready, "the lab did not come up"
        yield
    finally:
        run_local.stop_all(processes)


def attack_in(mode):
    reset = call("/api/reset", {"mode": mode})
    assert reset["ok"], reset
    assert reset["duration_s"] < 5
    time.sleep(4)
    assert call("/api/attack", {})["ok"]
    return wait_for(lambda s: s["attack"]["started"] and not s["attack"]["running"], 10)


def test_unprotected_attack_overflows_while_operator_sees_steady_level(lab):
    finished = attack_in("unprotected")
    assert [s["accepted"] for s in finished["attack"]["steps"]] == [True, True, True]
    state = wait_for(lambda s: s["sim"]["spilled_litres"] > 0, 30)
    assert state, "tank did not overflow"
    assert state["operator"]["override_enable"] == 1
    assert state["operator"]["level_reported"] < 650          # the operator still sees a normal level
    assert state["guard"]["counts"].get("would_deny") == 3     # Guard off: logged, not blocked
    assert state["verifier"]["incidents"] == 0
    assert not state["sim"]["supply"]["in_service"]
    assert any(e["kind"] == "supply_lost" for e in state["events"])


def test_verifier_detects_contains_recovers_and_reset_rules_hold(lab):
    attack_in("verifier")
    latched = wait_for(lambda s: s["operator"].get("interlock_state") == 1, 10)
    assert latched, "interlock did not latch"
    assert any("contradicts physics" in e["text"] for e in latched["events"])
    assert call("/api/interlock-reset", {})["reset_status"] == 3              # refused: not yet consistent
    recovered = wait_for(lambda s: not s["sim"]["pump_on"] and not s["sim"]["inlet_open"], 60)
    assert recovered and recovered["sim"]["spilled_litres"] == 0
    assert recovered["sim"]["actual_level"] <= 56.0                           # pumped down to 55%, then stopped
    assert not recovered["sim"]["supply"]["in_service"]
    time.sleep(11)
    assert call("/api/interlock-reset", {})["reset_status"] == 1              # granted
    resumed = wait_for(lambda s: s["operator"].get("interlock_state") == 0 and s["operator"].get("pump_cmd") == 1, 5)
    assert resumed, "automatic control did not resume"
    resumed = wait_for(lambda s: any(e["kind"] == "supply_restored" for e in s["events"]), 5)
    assert resumed and resumed["sim"]["supply"]["in_service"], "downstream supply did not resume"
    kinds = [event["kind"] for event in resumed["events"]]
    for expected in ("anomaly", "trip", "recovery", "supply_lost", "reset_refused", "reset_granted", "release",
                     "supply_restored"):
        assert expected in kinds, f"no {expected} event in {kinds}"
    assert kinds.index("anomaly") < kinds.index("trip") < kinds.index("recovery") < kinds.index("reset_granted")


def test_full_protection_blocks_every_step_and_allows_operator(lab):
    finished = attack_in("full")
    steps = finished["attack"]["steps"]
    assert [s["accepted"] for s in steps] == [False, False, False]
    assert all("exception 01" in s["detail"] for s in steps)
    time.sleep(1)
    state = call("/api/state")
    assert state["guard"]["counts"].get("deny") == 3
    rejected = [e for e in state["events"] if e["kind"] == "command" and e["decision"]["decision"] == "deny"]
    assert len(rejected) == 3 and all(e["decision"]["exception_code"] == 1 for e in rejected)
    assert not any(e["kind"] in ("anomaly", "trip", "supply_lost") for e in state["events"])
    assert state["sim"]["supply"]["in_service"] and state["sim"]["supply"]["interruptions"] == 0
    assert state["operator"]["override_enable"] == 0 and state["operator"]["interlock_state"] == 0
    assert call("/api/operator", {"register": 1, "value": 1})["ok"]          # legitimate command still works
    assert call("/api/operator", {"register": 5, "value": 1})["exception_code"] == 2
    replay = call("/api/replay")                    # the recording of this run, for the twin's replay
    assert replay["run"] == state["run"] and len(replay["frames"]) > 50
    assert all(frame["run"] == state["run"] for frame in replay["frames"])
    assert [e["kind"] for e in replay["events"]].count("attack_step") == 3
    assert replay["frames"][-1]["guard"]["counts"]["deny"] == 4     # 3 attacker writes + the forbidden operator write above
    assert call("/api/attack", {})["ok"] and not call("/api/attack", {})["ok"]  # no second, concurrent attack


def test_operator_view_and_simulation_agree_without_an_attack(lab):
    call("/api/reset", {"mode": "full"})
    time.sleep(3)
    state = call("/api/state")
    assert abs(state["operator"]["level_reported"] / 10 - state["sim"]["actual_level"]) < 1.5
    assert state["sim"]["age"] < 0.5 and state["operator"]["age"] < 0.5
