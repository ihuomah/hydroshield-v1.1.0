"""Guard policy rules loaded from policy.yaml.

The policy is pure: given a parsed request, its source address and, when a
rule needs it, the PLC's current HR0-HR4, it returns a decision. The proxy
decides what to do with that decision (block, or log "would have denied").
"""

from dataclasses import dataclass
from pathlib import Path

import yaml

from common import config
from guard.modbus_frames import ILLEGAL_ADDRESS, ILLEGAL_FUNCTION, ILLEGAL_VALUE, Request
from plant.plc import INLET_CMD, LEVEL_REPORTED, OVERRIDE_ENABLE, OVERRIDE_VALUE, PUMP_CMD, SP_HIGH, SP_LOW

POLICY_FILE = Path(__file__).with_name("policy.yaml")

# MITRE ATT&CK for ICS techniques recorded against each decision.
MANIPULATE_IO_IMAGE = "T0835 Manipulate I/O Image"
MANIPULATION_OF_VIEW = "T0832 Manipulation of View"
UNAUTHORISED_COMMAND = "T1692.001 Unauthorized Message: Command Message"  # replaced T0855 (revoked 2026)
MODIFY_PARAMETER = "T0836 Modify Parameter"
MANIPULATION_OF_CONTROL = "T0831 Manipulation of Control"
MONITOR_PROCESS_STATE = "T0801 Monitor Process State"

STATE_REGISTERS = 5     # HR0-HR4: level, inlet, pump, SP_LOW, SP_HIGH


class StateRequired(Exception):
    """Rules 4-5 need the PLC's current HR0-HR4 to judge this request."""


@dataclass(frozen=True)
class Decision:
    allowed: bool
    rule: int | None = None
    exception_code: int | None = None
    reason: str = "allowed"
    technique: str | None = None


class Policy:
    def __init__(self, path: Path = POLICY_FILE):
        rules = yaml.safe_load(path.read_text())
        self.authorised_writers = {config.host(name) for name in rules["authorised_writers"]}
        self.allowed_function_codes = set(rules["allowed_function_codes"])
        self.writable_registers = set(rules["writable_registers"])
        self.sp_low = rules["setpoints"]["sp_low"]
        self.sp_high = rules["setpoints"]["sp_high"]
        self.min_gap = rules["setpoints"]["min_gap"]
        self.inlet_open_max = rules["process_limits"]["inlet_open_max_level"]
        self.pump_start_min = rules["process_limits"]["pump_start_min_level"]

    def evaluate(self, request: Request, source: str, state: list[int] | None = None) -> Decision:
        technique = technique_for(request)

        # Rule 1: authorisation by network address (not authentication; see docs/threat_model.md).
        if request.is_write and source not in self.authorised_writers:
            return Decision(False, 1, ILLEGAL_FUNCTION, f"write from unauthorised address {source}", technique)

        # Rule 2: function-code allow-list.
        if request.function_code not in self.allowed_function_codes:
            return Decision(False, 2, ILLEGAL_FUNCTION,
                            f"function code {request.function_code} is not permitted", technique)

        if not request.is_write:
            note = None if source in self.authorised_writers else MONITOR_PROCESS_STATE
            return Decision(True, technique=note)

        # Rule 3: register allow-list.
        blocked = [r for r in request.registers if r not in self.writable_registers]
        if blocked:
            return Decision(False, 3, ILLEGAL_ADDRESS, f"register {blocked[0]} may not be written", technique)

        if not any(r in request.registers for r in (INLET_CMD, PUMP_CMD, SP_LOW, SP_HIGH)):
            return Decision(True)
        if state is None or len(state) < STATE_REGISTERS:
            raise StateRequired
        new = dict(enumerate(state))
        new.update({r: v for r, v in zip(request.registers, request.values)})

        # Rule 4: safe setpoints.
        if SP_LOW in request.registers or SP_HIGH in request.registers:
            low, high = new[SP_LOW], new[SP_HIGH]
            if not self.sp_low["min"] <= low <= self.sp_low["max"]:
                return Decision(False, 4, ILLEGAL_VALUE, f"SP_LOW {low / 10:g}% is outside the safe range", technique)
            if not self.sp_high["min"] <= high <= self.sp_high["max"]:
                return Decision(False, 4, ILLEGAL_VALUE, f"SP_HIGH {high / 10:g}% is outside the safe range", technique)
            if low > high - self.min_gap:
                return Decision(False, 4, ILLEGAL_VALUE, "SP_LOW must be at least 5 points below SP_HIGH", technique)

        # Rule 5: process state.
        level = state[LEVEL_REPORTED]
        if INLET_CMD in request.registers and new[INLET_CMD] == 1 and level > self.inlet_open_max:
            return Decision(False, 5, ILLEGAL_VALUE, f"inlet may not open at {level / 10:g}%", MANIPULATION_OF_CONTROL)
        if PUMP_CMD in request.registers and new[PUMP_CMD] == 1 and level < self.pump_start_min:
            return Decision(False, 5, ILLEGAL_VALUE, f"pump may not start at {level / 10:g}%", MANIPULATION_OF_CONTROL)

        return Decision(True)


def technique_for(request: Request) -> str | None:
    """The ATT&CK for ICS technique a request would represent if it were malicious."""
    registers = request.registers
    if OVERRIDE_ENABLE in registers or OVERRIDE_VALUE in registers:
        return f"{MANIPULATE_IO_IMAGE}; {MANIPULATION_OF_VIEW}"
    if SP_LOW in registers or SP_HIGH in registers:
        return MODIFY_PARAMETER
    if request.is_write or request.function_code not in (3, 4):
        return UNAUTHORISED_COMMAND
    return None
