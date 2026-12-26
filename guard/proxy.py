"""Guard's Modbus TCP proxy: inspect every request, forward only what policy allows.

Guard is a proxy, not a router. Each client connection gets its own new
connection to the PLC, and a denied request is answered by Guard itself
with a Modbus exception: it never reaches the plant network.
"""

import asyncio
import contextlib
import logging
from collections.abc import Callable

from pymodbus.client import AsyncModbusTcpClient

from guard.audit import AuditLog
from guard.modbus_frames import (
    GATEWAY_TARGET_FAILED, FrameError, Request, exception_response, parse_request, read_frame,
)
from guard.policy import STATE_REGISTERS, Decision, Policy, StateRequired

log = logging.getLogger("guard")

ENFORCE = "enforce"
MONITOR = "monitor"     # "Guard off": forward everything, log what would have been denied


class Guard:
    def __init__(self, policy: Policy, audit: AuditLog, plc_address: tuple[str, int], mode: str,
                 publish: Callable[[dict], None]):
        self.policy = policy
        self.audit = audit
        self.plc_address = plc_address
        self.mode = mode
        self.publish = publish
        self.counts = {"allow": 0, "deny": 0, "would_deny": 0}
        self._state_client = AsyncModbusTcpClient(plc_address[0], port=plc_address[1], timeout=0.5, retries=1)
        self._state_lock = asyncio.Lock()

    def set_mode(self, mode: str) -> None:
        if mode not in (ENFORCE, MONITOR):
            raise ValueError(f"unknown mode {mode!r}")
        self.mode = mode
        log.info("mode: %s", mode)

    def new_session(self) -> None:
        self.audit.new_session()
        self.counts = dict.fromkeys(self.counts, 0)

    async def handle_client(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        source = writer.get_extra_info("peername")[0]
        backend: tuple[asyncio.StreamReader, asyncio.StreamWriter] | None = None
        try:
            while True:
                request = parse_request(await read_frame(reader))
                decision = await self.decide(request, source)
                if not decision.allowed and self.mode == ENFORCE:
                    writer.write(exception_response(request, decision.exception_code))
                else:
                    try:
                        backend = backend or await self._open_backend()
                        writer.write(await self._forward(backend, request))
                    except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError, FrameError) as error:
                        log.warning("PLC did not answer %s: %s", source, error)
                        writer.write(exception_response(request, GATEWAY_TARGET_FAILED))
                        if backend:
                            backend[1].close()
                        backend = None
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        except FrameError as error:
            log.warning("dropping %s: %s", source, error)
        finally:
            if backend:
                backend[1].close()
            writer.close()

    async def decide(self, request: Request, source: str) -> Decision:
        try:
            decision = self.policy.evaluate(request, source)
        except StateRequired:
            state = await self.read_plc_state()
            if state is None:
                decision = Decision(False, None, GATEWAY_TARGET_FAILED, "PLC state unavailable: failing closed")
            else:
                decision = self.policy.evaluate(request, source, state)
        self._record(request, source, decision)
        return decision

    async def read_plc_state(self) -> list[int] | None:
        """Guard's own read of HR0-HR4, used by rules 4 and 5."""
        async with self._state_lock:
            try:
                if not self._state_client.connected:
                    await self._state_client.connect()
                response = await self._state_client.read_holding_registers(0, count=STATE_REGISTERS)
                return None if response.isError() else response.registers
            except Exception:
                return None

    async def _open_backend(self) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        return await asyncio.wait_for(asyncio.open_connection(*self.plc_address), 2.0)

    @staticmethod
    async def _forward(backend, request: Request) -> bytes:
        backend_reader, backend_writer = backend
        backend_writer.write(request.raw)
        await backend_writer.drain()
        return await asyncio.wait_for(read_frame(backend_reader), 2.0)

    def _record(self, request: Request, source: str, decision: Decision) -> None:
        outcome = "allow" if decision.allowed else ("deny" if self.mode == ENFORCE else "would_deny")
        self.counts[outcome] += 1
        entry = self.audit.record({
            "mode": self.mode,
            "source": source,
            "function_code": request.function_code,
            "address": request.address,
            "count": request.count,
            "request_values": ",".join(map(str, request.values)) or None,
            "decision": outcome,
            "rule": decision.rule,
            "exception_code": decision.exception_code,
            "technique": decision.technique,
            "reason": decision.reason,
        })
        if outcome != "allow":
            log.info("%s %s fc=%s reg=%s rule %s: %s", outcome.upper(), source, request.function_code,
                     request.address, decision.rule, decision.reason)
        self.publish({"type": "guard", **entry})

    def close(self) -> None:
        self._state_client.close()
