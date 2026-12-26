"""HydroShield digital twin backend: FastAPI + WebSockets.

Where each part of the picture comes from:
  operator view   Modbus reads of the PLC, sent from the HMI's address through Guard
  simulation view the plant's display link (actual state; real operators don't have it)
  Guard panel     Guard's audit stream (ops link)
  Verifier panel  Verifier's status stream (ops link)
  attacker panel  the attacker process's own report of each step (demo harness)

Nothing here feeds back into Guard's or Verifier's decisions. The buttons
only do what a lab operator could: choose a mode (Guard enforce/monitor,
Verifier armed/disarmed), reset the simulation, ask the attacker process to
run its script, and send operator commands through Guard.
"""

import asyncio
import contextlib
import itertools
import logging
import time
from collections import deque
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from pymodbus.client import AsyncModbusTcpClient
from pymodbus.exceptions import ModbusException

from common import config
from common.jsonlines import JsonLineClient
from plant.plc import (
    CONTROL_REGISTER_COUNT, RESET_REQUEST, RESET_STATUS,
)

log = logging.getLogger("hmi")
STATIC = Path(__file__).with_name("static")

# Security configurations. "full" is how the facility normally runs; the other two
# deliberately switch defences off to reproduce a legacy plant, for comparison.
MODES = [
    {"id": "full", "label": "Protected Facility", "lab": False, "guard": "enforce", "verifier": True,
     "summary": "Command security and process monitoring on"},
    {"id": "verifier", "label": "Detection Only", "lab": True, "guard": "monitor", "verifier": True,
     "summary": "Lab experiment: command security bypassed"},
    {"id": "unprotected", "label": "No Defences", "lab": True, "guard": "monitor", "verifier": False,
     "summary": "Lab experiment: legacy plant, both defences off"},
]
MODE_BY_ID = {mode["id"]: mode for mode in MODES}
REGISTER_NAMES = ["level_reported", "inlet_cmd", "pump_cmd", "sp_low", "sp_high", "override_enable",
                  "override_value", "high_trip", "interlock_state", "reset_request", "reset_status"]
RESET_REASONS = {1: "Reset granted: automatic control resumed", 2: "Reset refused: a sensor override is active",
                 3: "Reset refused: Verifier has not reported consistent readings for 10 s",
                 4: "Reset refused: live level is outside 40-70%"}
ADDRESSES = {           # shown on the network panel
    "hmi": config.host("HMI_SOURCE"),
    "attacker": config.host("ATTACKER_SOURCE"),
    "guard": config.address("GUARD_FRONT")[0],
    "plc": config.address("PLC_CONTROL")[0],
    "verifier": config.host("VERIFIER_SOURCE"),
}
POLL_HZ = 5
BROADCAST_HZ = 10
EVENT_LIMIT = 200
RECORD_SECONDS = 240        # replay recording per run: 10 frames a second, the most recent 4 minutes


class Twin:
    def __init__(self) -> None:
        self.mode = MODE_BY_ID["full"]
        self.operator: dict = {"connected": False, "received": None}
        self.sim: dict = {}
        self.sim_received: float | None = None
        self.guard: dict = {"mode": None, "counts": {}, "recent": []}
        self.guard_received: float | None = None
        self.verifier: dict = {}
        self.verifier_received: float | None = None
        self.attack: dict = {"running": False, "steps": [], "started": None}
        self.events: deque[dict] = deque(maxlen=EVENT_LIMIT)
        self.run_id = 1                    # increases at every demo reset; every event and frame carries it
        self.recording: deque[dict] = deque(maxlen=RECORD_SECONDS * BROADCAST_HZ)
        self.sockets: set[WebSocket] = set()
        self.stop = asyncio.Event()
        self.write_lock = asyncio.Lock()
        self._last_interlock = 0
        self._recovery_reported = False
        self._event_ids = itertools.count(1)
        self._last_spill = 0.0
        self._last_in_service = True

        self.sim_link = JsonLineClient("simulator", *config.address("SIM_DISPLAY"), self.on_sim)
        self.guard_link = JsonLineClient("guard", *config.address("GUARD_OPS"), self.on_guard,
                                         lambda up: up and asyncio.create_task(self.apply_mode()))
        self.verifier_link = JsonLineClient("verifier", *config.address("VERIFIER_OPS"), self.on_verifier,
                                            lambda up: up and asyncio.create_task(self.apply_mode()))
        self.attacker_link = JsonLineClient("attacker", *config.address("ATTACKER_TRIGGER"), self.on_attacker)
        self.modbus: AsyncModbusTcpClient | None = None     # created inside the event loop by run()

    # --- incoming telemetry -------------------------------------------------------
    def add_event(self, source: str, text: str, level: str = "info", kind: str = "info", **extra) -> None:
        """Record an event. `kind` lets the twin tell apart rejection, detection, trip, recovery and reset."""
        event = {"type": "event", "id": next(self._event_ids), "run": self.run_id, "time": time.time(), "source": source,
                 "kind": kind, "text": text, "level": level, **extra}
        self.events.append(event)
        for socket in list(self.sockets):
            asyncio.create_task(self._send(socket, event))

    def on_sim(self, message: dict) -> None:
        if message.get("type") != "sim":
            return
        self.sim, self.sim_received = message, time.time()
        spill = message["spilled_litres"]
        if spill > 0 and self._last_spill == 0:
            self.add_event("simulation", "Tank overflowing: water is spilling (simulation view)", "alarm", "overflow")
        self._last_spill = spill
        self.track_supply(message.get("supply"))

    def track_supply(self, supply: dict | None) -> None:
        """Downstream service, from the simulation: report each interruption and each restoration once."""
        if not supply:
            return
        in_service = supply["in_service"]
        if self._last_in_service and not in_service:
            self.add_event("simulation", "Downstream supply interrupted: the outlet pump has stopped",
                           "alarm", "supply_lost")
        elif in_service and not self._last_in_service:
            self.add_event("simulation", f"Downstream supply restored after {supply['longest_outage_s']:.0f} s "
                                         f"({supply['unserved_litres']:,.0f} litres not delivered)", "ok",
                           "supply_restored")
        self._last_in_service = in_service

    def on_guard(self, message: dict) -> None:
        self.guard_received = time.time()
        if message.get("type") == "guard_status":
            self.guard.update(mode=message["mode"], counts=message["counts"], session=message["session"])
            return
        if message.get("type") != "guard":
            return
        counts = self.guard.setdefault("counts", {})
        counts[message["decision"]] = counts.get(message["decision"], 0) + 1
        is_routine = message["decision"] == "allow" and message["source"] == config.host("HMI_SOURCE") \
            and message["function_code"] == 3
        if is_routine:
            return
        recent = self.guard.setdefault("recent", [])
        recent.insert(0, message)
        del recent[8:]
        self.add_event("guard", guard_summary(message),
                       "alarm" if message["decision"] == "deny" else
                       "warning" if message["decision"] == "would_deny" else "info", "command", decision=message)

    def on_verifier(self, message: dict) -> None:
        self.verifier_received = time.time()
        if message.get("type") == "verifier":
            self.verifier = message
        elif message.get("type") == "event":
            alarm = message["kind"] == "alarm"
            self.add_event("verifier", message["text"], "alarm" if alarm else "ok",
                           "anomaly" if alarm else "consistent", residual=message.get("residual"),
                           expected=message.get("expected"), observed=message.get("observed"))

    def on_attacker(self, message: dict) -> None:
        kind = message.get("type")
        if kind == "attack_started":
            self.attack = {"running": True, "steps": [], "started": message["time"]}
            self.add_event("attacker", f"Attack script launched on the attacker machine "
                                       f"({config.host('ATTACKER_SOURCE')})", "warning", "attack")
        elif kind == "attack_step":
            if self.attack["started"] is None:
                return          # a step from an attack aborted by a demo reset: it belongs to the previous run
            self.attack["steps"].append(message)
            outcome = "accepted by the target" if message["accepted"] else message["detail"]
            self.add_event("attacker", f"Step {message['step']} - {message['title']}: {outcome}",
                           "warning" if message["accepted"] else "ok", "attack_step", step=message)
        elif kind == "attack_finished":
            self.attack["running"] = False

    # --- background tasks ---------------------------------------------------------
    async def poll_operator_view(self) -> None:
        """The operator's view: real Modbus reads through Guard, from the HMI's address."""
        while not self.stop.is_set():
            try:
                if not self.modbus.connected:
                    await self.modbus.connect()
                async with self.write_lock:
                    response = await self.modbus.read_holding_registers(0, count=CONTROL_REGISTER_COUNT)
                if response.isError():
                    raise ModbusException(str(response))
                registers = dict(zip(REGISTER_NAMES, response.registers))
                self.operator = {"connected": True, "received": time.time(), **registers}
                self.track_plc(registers["interlock_state"], registers["pump_cmd"])
            except (ModbusException, ConnectionError, OSError):
                self.operator["connected"] = False
            await asyncio.sleep(1 / POLL_HZ)

    def track_plc(self, interlock: int, pump_cmd: int) -> None:
        """Turn the PLC's own registers (read through Guard) into trip, recovery and release events."""
        if interlock == 1 and self._last_interlock == 0:
            self.add_event("plc", "Safety interlock LATCHED: inlet closed, overrides revoked, recovery started",
                           "alarm", "trip")
        elif interlock == 0 and self._last_interlock == 1:
            self.add_event("plc", "Interlock released by authorised reset", "ok", "release")
            self._recovery_reported = False
        if interlock == 1 and pump_cmd == 0 and not self._recovery_reported:
            self.add_event("plc", "Recovery complete: pump stopped at a safe level, plant held until reset",
                           "ok", "recovery")
            self._recovery_reported = True
        self._last_interlock = interlock

    async def broadcast(self) -> None:
        while not self.stop.is_set():
            snapshot = self.snapshot()
            self.record(snapshot)
            for socket in list(self.sockets):
                await self._send(socket, snapshot)
            await asyncio.sleep(1 / BROADCAST_HZ)

    async def _send(self, socket: WebSocket, message: dict) -> None:
        try:
            await socket.send_json(message)
        except Exception:
            self.sockets.discard(socket)

    def record(self, snapshot: dict) -> None:
        """Record displayed state for read-only replay."""
        if snapshot["sim"].get("actual_level") is None:
            return
        guard = {key: snapshot["guard"].get(key) for key in ("mode", "counts", "connected")}
        self.recording.append({**snapshot, "guard": guard})

    def replay(self) -> dict:
        """Recorded frames and events for the current run."""
        return {"run": self.run_id, "mode": self.mode["id"], "frames": list(self.recording),
                "events": [event for event in self.events if event["run"] == self.run_id]}

    def snapshot(self) -> dict:
        now = time.time()
        return {
            "type": "state",
            "time": now,
            "run": self.run_id,
            "mode": self.mode["id"],
            "operator": {**self.operator, "age": _age(now, self.operator.get("received"))},
            "sim": {**self.sim, "age": _age(now, self.sim_received)},
            "guard": {**self.guard, "connected": self.guard_link.connected},
            "verifier": {**self.verifier, "link": self.verifier_link.connected,
                         "age": _age(now, self.verifier_received)},
            "attack": {**self.attack, "available": self.attacker_link.connected},
        }

    # --- actions --------------------------------------------------------------------
    async def apply_mode(self) -> list[str]:
        problems = []
        for link, command in ((self.guard_link, {"cmd": "mode", "mode": self.mode["guard"]}),
                              (self.verifier_link, {"cmd": "arm", "armed": self.mode["verifier"]})):
            try:
                await link.command(command)
            except ConnectionError as error:
                problems.append(str(error))
        return problems

    async def reset(self, mode_id: str | None = None) -> dict:
        """Reset the lab, optionally in a new configuration."""
        started = time.monotonic()
        if mode_id:
            self.mode = MODE_BY_ID[mode_id]
        problems = []
        steps = [
            (self.verifier_link, {"cmd": "arm", "armed": False}),   # stop checks before the level jumps back
            (self.attacker_link, {"cmd": "abort"}),
            (self.sim_link, {"cmd": "reset"}),
            (self.guard_link, {"cmd": "reset"}),
        ]
        for link, command in steps:
            try:
                await link.command(command)
            except ConnectionError as error:
                problems.append(str(error))
        problems += await self.apply_mode()
        self.attack = {"running": False, "steps": [], "started": None}
        self.guard["recent"], self.guard["counts"] = [], {}
        self.events.clear()
        self.run_id += 1
        self.recording.clear()
        self._last_interlock, self._last_spill, self._recovery_reported = 0, 0.0, False
        self._last_in_service = True
        duration = time.monotonic() - started
        self.add_event("demo", f"Demo reset: {self.mode['label']} ({duration * 1000:.0f} ms)", "info", "demo")
        return {"ok": not problems, "mode": self.mode["id"], "duration_s": round(duration, 3), "problems": problems}

    async def launch_attack(self) -> dict:
        if self.attack["running"]:
            return {"ok": False, "error": "an attack is already running"}
        try:
            reply = await self.attacker_link.command({"cmd": "launch"})
        except ConnectionError as error:
            return {"ok": False, "error": str(error)}
        return {"ok": reply.get("ok", False), "error": reply.get("error")}

    async def operator_write(self, register: int, value: int) -> dict:
        """An operator command: a real Modbus write from the HMI's address, through Guard."""
        try:
            async with self.write_lock:
                if not self.modbus.connected:
                    await self.modbus.connect()
                response = await self.modbus.write_register(register, value)
        except (ModbusException, ConnectionError, OSError) as error:
            return {"ok": False, "error": str(error)}
        if response.isError():
            return {"ok": False, "exception_code": response.exception_code}
        return {"ok": True}

    async def request_interlock_reset(self) -> dict:
        result = await self.operator_write(RESET_REQUEST, 1)
        if not result["ok"]:
            self.add_event("operator", f"Reset request rejected: {result}", "warning", "reset_refused")
            return result
        await asyncio.sleep(0.35)       # the PLC decides on its next scan (100 ms)
        async with self.write_lock:
            response = await self.modbus.read_holding_registers(RESET_STATUS, count=1)
        status = None if response.isError() else response.registers[0]
        text = RESET_REASONS.get(status, "Reset request sent; no interlock was latched")
        kind = "reset_granted" if status == 1 else "reset_refused" if status in (2, 3, 4) else "operator"
        self.add_event("operator", text, "ok" if status == 1 else "warning", kind, reset_status=status)
        return {"ok": status == 1, "reset_status": status, "text": text}

    async def run(self) -> None:
        host, port = config.address("GUARD_FRONT")
        self.modbus = AsyncModbusTcpClient(host, port=port, source_address=(config.host("HMI_SOURCE"), 0),
                                           timeout=1, retries=0)
        tasks = [asyncio.create_task(t) for t in (
            self.sim_link.run(self.stop), self.guard_link.run(self.stop), self.verifier_link.run(self.stop),
            self.attacker_link.run(self.stop), self.poll_operator_view(), self.broadcast())]
        await self.stop.wait()
        for task in tasks:
            task.cancel()
        self.modbus.close()


OPERATOR_ACTIONS = {(1, 1): "open the inlet valve", (1, 0): "close the inlet valve",
                    (2, 1): "start the outlet pump", (2, 0): "stop the outlet pump"}


def explain_write(result: dict, latched: bool) -> str:
    """Plain-English outcome of an operator write, from the Modbus reply and the PLC's state."""
    if result.get("ok"):
        return "accepted"
    code = result.get("exception_code")
    if code == 1 and latched:
        return "refused by the PLC: the safety interlock is engaged"
    if code == 3:
        return "rejected by the command filter: unsafe at the current level or setting"
    if code in (1, 2):
        return "rejected by the command filter: not permitted"
    return "no answer from the control network"


def guard_summary(decision: dict) -> str:
    target = f"HR{decision['address']}" if decision["address"] is not None else "-"
    action = {3: "read", 6: "write", 16: "write"}.get(decision["function_code"], f"function {decision['function_code']}")
    if decision["decision"] == "allow":
        return f"Allowed {action} {target} from {decision['source']}"
    verb = "DENIED" if decision["decision"] == "deny" else "Would deny (Guard off)"
    exception = f", exception {decision['exception_code']:02d}" if decision["exception_code"] else ""
    return f"{verb} {action} {target} from {decision['source']}: rule {decision['rule']}{exception} - {decision['reason']}"


def _age(now: float, received: float | None) -> float | None:
    return None if received is None else round(now - received, 3)


class ModeRequest(BaseModel):
    mode: str | None = None


class OperatorRequest(BaseModel):
    address: int = Field(alias="register")      # JSON keeps the Modbus term "register"
    value: int


def create_app() -> FastAPI:
    twin = Twin()

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI):
        task = asyncio.create_task(twin.run())
        yield
        twin.stop.set()
        with contextlib.suppress(asyncio.TimeoutError, asyncio.CancelledError):
            await asyncio.wait_for(task, 1.0)

    app = FastAPI(title="HydroShield digital twin", docs_url=None, redoc_url=None, lifespan=lifespan)
    app.state.twin = twin

    @app.get("/")
    async def index() -> FileResponse:
        return FileResponse(STATIC / "index.html")

    @app.get("/api/state")
    async def state() -> dict:
        return {**twin.snapshot(), "events": list(twin.events)}

    @app.post("/api/reset")
    async def reset(request: ModeRequest) -> dict:
        if request.mode and request.mode not in MODE_BY_ID:
            return JSONResponse({"ok": False, "error": "unknown mode"}, status_code=400)
        return await twin.reset(request.mode)

    @app.post("/api/attack")
    async def attack() -> dict:
        return await twin.launch_attack()

    @app.get("/api/replay")
    async def replay() -> dict:
        return twin.replay()

    @app.post("/api/interlock-reset")
    async def interlock_reset() -> dict:
        return await twin.request_interlock_reset()

    @app.post("/api/operator")
    async def operator(request: OperatorRequest) -> dict:
        result = await twin.operator_write(request.address, request.value)
        what = OPERATOR_ACTIONS.get((request.address, request.value), f"write HR{request.address} = {request.value}")
        result["explanation"] = explain_write(result, twin.operator.get("interlock_state") == 1)
        twin.add_event("operator", f"Operator asked to {what}: {result['explanation']}",
                       "info" if result["ok"] else "warning", "operator", register=request.address,
                       value=request.value, result=result)
        return result

    @app.websocket("/ws")
    async def websocket(socket: WebSocket) -> None:
        await socket.accept()
        await socket.send_json({"type": "hello", "modes": MODES, "addresses": ADDRESSES, "events": list(twin.events)})
        twin.sockets.add(socket)
        try:
            while True:
                await socket.receive_text()
        except WebSocketDisconnect:
            pass
        finally:
            twin.sockets.discard(socket)

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app
