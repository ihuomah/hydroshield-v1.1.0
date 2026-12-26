"""Virtual PLC control and safety logic.

Each scan cycle the PLC reads the level sensor, decides what the inlet
valve should do, and drives the plant. This module is pure logic: the
Modbus servers that expose it on the plant and safety networks live in
plant/__main__.py, so the logic can be tested without any networking.
"""

from plant.physics import TICK_S, Reservoir

# Control interface: holding register map
LEVEL_REPORTED = 0      # 0-1000 = 0.0-100.0%
INLET_CMD = 1           # 0 closed / 1 open
PUMP_CMD = 2            # 0 off / 1 on
SP_LOW = 3              # open the inlet below this level
SP_HIGH = 4             # close the inlet above this level
OVERRIDE_ENABLE = 5     # 1 = report OVERRIDE_VALUE instead of the sensor
OVERRIDE_VALUE = 6
HIGH_TRIP = 7           # close the inlet above this reported level
INTERLOCK_STATE = 8     # 0 normal / 1 tripped
RESET_REQUEST = 9       # operator writes 1 to request an interlock reset
RESET_STATUS = 10       # see RESET_* below
CONTROL_REGISTER_COUNT = 11

# Registers the control network may write. The PLC deliberately accepts
# override writes, as legacy controllers do; stopping them is Guard's job.
CONTROL_WRITABLE = {
    INLET_CMD, PUMP_CMD, SP_LOW, SP_HIGH,
    OVERRIDE_ENABLE, OVERRIDE_VALUE, RESET_REQUEST,
}

# --- Safety interface register map (safety network only) ---
S_LEVEL_REPORTED = 0        # mirror of what the operator sees
S_TRIP = 1                  # Verifier writes 1 to trip
S_VERIFIER_CONSISTENT = 2   # Verifier heartbeat: 1 consistent / 0 not
S_INTERLOCK_STATE = 3
SAFETY_REGISTER_COUNT = 4
SAFETY_WRITABLE = {S_TRIP, S_VERIFIER_CONSISTENT}

# RESET_STATUS values
RESET_NONE = 0
RESET_GRANTED = 1
RESET_REFUSED_OVERRIDE = 2
RESET_REFUSED_INCONSISTENT = 3
RESET_REFUSED_LEVEL = 4

# Interlock and recovery parameters in register units
RECOVERY_TARGET = 550       # pump down to 55%, then stop
DRY_RUN_STOP = 200          # never run the pump below 20%
RESET_LEVEL_MIN = 400       # reset only with the live level within 40-70%
RESET_LEVEL_MAX = 700
CONSISTENT_HOLD_S = 10.0    # Verifier must have reported consistent for 10 s
HEARTBEAT_TIMEOUT_S = 1.0   # a silent Verifier counts as "not consistent"

# Registers no control-network source may write while the interlock is latched.
LATCH_LOCKED = {INLET_CMD, PUMP_CMD, OVERRIDE_ENABLE, OVERRIDE_VALUE}

# Modbus exception codes used by the PLC.
ILLEGAL_FUNCTION = 1        # also "device in the wrong state for this request"
ILLEGAL_ADDRESS = 2
ILLEGAL_VALUE = 3


class WriteRejected(Exception):
    """A write the PLC refuses. The Modbus layer turns this into an exception response."""

    def __init__(self, message: str, exception_code: int = ILLEGAL_ADDRESS):
        super().__init__(message)
        self.exception_code = exception_code


def level_to_register(level_percent: float) -> int:
    """Convert a level in % to the register format: x10, whole number, 0-1000."""
    return max(0, min(1000, round(level_percent * 10)))


class PLC:
    def __init__(self, tank: Reservoir):
        self.tank = tank
        self.live_level = 0     # last real sensor reading (register format)

        self.control = [0] * CONTROL_REGISTER_COUNT
        self.control[PUMP_CMD] = 1          # pump runs continuously
        self.control[SP_LOW] = 500
        self.control[SP_HIGH] = 600
        self.control[HIGH_TRIP] = 900

        self.safety = [0] * SAFETY_REGISTER_COUNT

        self.clock = 0.0                # seconds of PLC run time (scan count x tick)
        self.latched = False
        self.recovery_complete = False
        self._last_heartbeat: float | None = None
        self._consistent_since: float | None = None

    def write_control(self, address: int, value: int) -> None:
        """Apply a write arriving on the control interface (via Guard)."""
        if address not in CONTROL_WRITABLE:
            raise WriteRejected(f"register {address} is read-only")
        if not 0 <= value <= 65535:
            raise WriteRejected(f"value {value} does not fit in a register", ILLEGAL_VALUE)
        if self.latched and address in LATCH_LOCKED:
            raise WriteRejected(f"register {address} is locked by the interlock", ILLEGAL_FUNCTION)
        self.control[address] = value

    def write_safety(self, address: int, value: int) -> None:
        """Apply a write arriving on the safety interface (from Verifier)."""
        if address not in SAFETY_WRITABLE:
            raise WriteRejected(f"safety register {address} is read-only")
        if value not in (0, 1):
            raise WriteRejected(f"value {value} is not 0 or 1", ILLEGAL_VALUE)
        if address == S_VERIFIER_CONSISTENT:
            self._last_heartbeat = self.clock
            if value == 1 and self._consistent_since is None:
                self._consistent_since = self.clock
            elif value == 0:
                self._consistent_since = None
        self.safety[address] = value

    def reset_readiness(self) -> dict:
        """The interlock and every reset condition, as the PLC itself judges them (for the twin's display link)."""
        consistent = self.verifier_consistent_for()
        override = self.control[OVERRIDE_ENABLE] == 1
        level_ok = RESET_LEVEL_MIN <= self.live_level <= RESET_LEVEL_MAX
        return {
            "latched": self.latched,
            "recovery_complete": self.recovery_complete,
            "override_active": override,
            "consistent_s": round(min(consistent, 3600.0), 1),
            "consistent_required_s": CONSISTENT_HOLD_S,
            "live_level": self.live_level / 10,
            "level_range": [RESET_LEVEL_MIN / 10, RESET_LEVEL_MAX / 10],
            "level_ok": level_ok,
            "conditions_met": not override and consistent >= CONSISTENT_HOLD_S and level_ok,
        }

    def verifier_consistent_for(self) -> float:
        """How long Verifier has continuously reported consistent readings, in seconds."""
        if self._consistent_since is None:
            return 0.0
        return self.clock - self._consistent_since

    def scan(self) -> None:
        """One PLC scan cycle: read input, run logic, write outputs."""
        self.clock += TICK_S
        self._expire_stale_heartbeat()

        # 1. Read input: the live level sensor.
        self.live_level = level_to_register(self.tank.read_level())

        if self.safety[S_TRIP] == 1 and not self.latched:
            self._latch()
        if self.latched:
            self._handle_reset_request()
        if self.latched:
            self._recovery_scan()
            return
        self.control[RESET_REQUEST] = 0

        # 2. Sensor override: while enabled, the forced value replaces the sensor.
        if self.control[OVERRIDE_ENABLE] == 1:
            reported = self.control[OVERRIDE_VALUE]
        else:
            reported = self.live_level
        self.control[LEVEL_REPORTED] = reported
        self.safety[S_LEVEL_REPORTED] = reported

        # 3. Automatic control with a deadband: open below SP_LOW, close above SP_HIGH.
        if reported < self.control[SP_LOW]:
            self.control[INLET_CMD] = 1
        elif reported > self.control[SP_HIGH]:
            self.control[INLET_CMD] = 0

        # 4. High-level trip. It trusts the reported value, which is what the attack exploits.
        if reported > self.control[HIGH_TRIP]:
            self.control[INLET_CMD] = 0

        self._write_outputs()

    def _write_outputs(self) -> None:
        self.tank.inlet_open = self.control[INLET_CMD] == 1
        self.tank.pump_on = self.control[PUMP_CMD] == 1

    def _expire_stale_heartbeat(self) -> None:
        if self._last_heartbeat is not None and self.clock - self._last_heartbeat > HEARTBEAT_TIMEOUT_S:
            self._last_heartbeat = None
            self._consistent_since = None
            self.safety[S_VERIFIER_CONSISTENT] = 0

    def _latch(self) -> None:
        """Trip: close the inlet, revoke overrides, start controlled recovery."""
        self.latched = True
        self.recovery_complete = False
        self.control[INTERLOCK_STATE] = 1
        self.safety[S_INTERLOCK_STATE] = 1
        self.control[RESET_STATUS] = RESET_NONE
        self.control[RESET_REQUEST] = 0

    def _recovery_scan(self) -> None:
        """While latched: act on the live sensor only and pump down to 55%, never below 20%."""
        self.control[OVERRIDE_ENABLE] = 0
        self.control[OVERRIDE_VALUE] = 0
        self.control[LEVEL_REPORTED] = self.live_level
        self.safety[S_LEVEL_REPORTED] = self.live_level
        self.control[INLET_CMD] = 0
        if self.live_level <= RECOVERY_TARGET or self.live_level < DRY_RUN_STOP:
            self.recovery_complete = True
        self.control[PUMP_CMD] = 0 if self.recovery_complete else 1
        self._write_outputs()

    def _handle_reset_request(self) -> None:
        """Grant a reset only when all safety conditions are satisfied."""
        if self.control[RESET_REQUEST] != 1:
            return
        self.control[RESET_REQUEST] = 0
        if self.control[OVERRIDE_ENABLE] == 1:
            self.control[RESET_STATUS] = RESET_REFUSED_OVERRIDE
        elif self.verifier_consistent_for() < CONSISTENT_HOLD_S:
            self.control[RESET_STATUS] = RESET_REFUSED_INCONSISTENT
        elif not RESET_LEVEL_MIN <= self.live_level <= RESET_LEVEL_MAX:
            self.control[RESET_STATUS] = RESET_REFUSED_LEVEL
        else:
            self.control[RESET_STATUS] = RESET_GRANTED
            self.latched = False
            self.recovery_complete = False
            self.control[INTERLOCK_STATE] = 0
            self.safety[S_INTERLOCK_STATE] = 0
            self.safety[S_TRIP] = 0
            self.control[PUMP_CMD] = 1      # back to normal: pump runs continuously
