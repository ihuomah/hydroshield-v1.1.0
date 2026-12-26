"""Run HydroShield Verifier: independent water-balance detection on the safety network.

Start it with:  python -m verifier

Five times a second Verifier reads the reported level from the PLC's safety
interface and both flow meters, runs the water-balance check, writes its
heartbeat (VERIFIER_CONSISTENT) and, on an alarm, writes TRIP. It never
sees the actual level: only what the safety network carries.
"""

import asyncio
import logging
import os
import time

from pymodbus.client import AsyncModbusTcpClient
from pymodbus.exceptions import ModbusException

from common import config
from common.jsonlines import JsonLineServer
from common.runtime import run_service
from plant.plc import S_LEVEL_REPORTED, S_TRIP, S_VERIFIER_CONSISTENT
from verifier.detector import CONSECUTIVE, SAMPLE_HZ, THRESHOLD_PP, WINDOW_S, Check, Sample, WaterBalanceDetector

log = logging.getLogger("verifier")

SNAPSHOT_ATTEMPTS = 3
ALARM_TEXT = "Reported level contradicts physics"


class SnapshotError(Exception):
    """The meters changed between reads too often to form a same-tick snapshot."""


class Verifier:
    def __init__(self, armed: bool):
        self.ops = JsonLineServer(self.handle_command, greeting=lambda: [self.status()])
        self.armed = armed
        self.detector = WaterBalanceDetector()
        self.alarm = False
        self.incidents = 0
        self.connected = False
        self.last_sample: Sample | None = None
        self.last_check: Check | None = None
        self.epoch = 0          # bumped by clear(); a sample taken before the latest clear is discarded
        source = (config.host("VERIFIER_SOURCE"), 0)
        self.plc = modbus_client("PLC_SAFETY", source)
        self.meters = modbus_client("FLOW_METERS", source)

    async def handle_command(self, command: dict) -> dict:
        if command.get("cmd") == "arm":
            self.armed = bool(command.get("armed"))
            self.clear()
            log.info("%s", "armed" if self.armed else "disarmed")
        elif command.get("cmd") == "reset":
            self.clear()
        else:
            return {"ok": False, "error": "unknown command"}
        self.publish_status()
        return {"ok": True, "armed": self.armed}

    def clear(self) -> None:
        self.epoch += 1
        self.detector.reset()
        self.alarm = False
        self.incidents = 0
        self.last_sample = None
        self.last_check = None

    async def run(self, stop: asyncio.Event) -> None:
        period = 1 / SAMPLE_HZ
        loop = asyncio.get_running_loop()
        next_cycle = loop.time()
        while not stop.is_set():
            if self.armed:
                await self.cycle()
            self.publish_status()
            next_cycle = max(next_cycle + period, loop.time())
            try:
                await asyncio.wait_for(stop.wait(), next_cycle - loop.time())
            except asyncio.TimeoutError:
                pass
        self.plc.close()
        self.meters.close()

    async def cycle(self) -> None:
        try:
            epoch = self.epoch
            await self._ensure_connected()
            sample = await self._snapshot()
            if epoch != self.epoch:
                # A demo reset cleared the window while this snapshot was in flight: the sample
                # predates the reset and would make the first full window span the jump in level.
                return
            check = self.detector.update(sample)
            await self._write(S_VERIFIER_CONSISTENT, int(check.consistent))
            if check.alarm:
                await self._write(S_TRIP, 1)
            self.connected = True
        except (ModbusException, ConnectionError, SnapshotError) as error:
            if self.connected:
                log.warning("safety network read failed: %s", error)
            self.connected = False
            return
        self.last_sample, self.last_check = sample, check
        self._track_alarm(check)

    async def _ensure_connected(self) -> None:
        for client in (self.plc, self.meters):
            if not client.connected and not await client.connect():
                raise ConnectionError("cannot reach the safety network devices")

    async def _snapshot(self) -> Sample:
        """Read meters, level, meters; accept only if both meter reads come from the same plant tick."""
        for _ in range(SNAPSHOT_ATTEMPTS):
            before = await self._read(self.meters, 0, 2)
            level = (await self._read(self.plc, S_LEVEL_REPORTED, 1))[0]
            after = await self._read(self.meters, 0, 2)
            if before == after:
                return Sample(time.monotonic(), level / 10, after[0] / 10, after[1] / 10)
        raise SnapshotError("meter readings kept changing between reads")

    @staticmethod
    async def _read(client: AsyncModbusTcpClient, address: int, count: int) -> list[int]:
        response = await client.read_holding_registers(address, count=count)
        if response.isError():
            raise ModbusException(f"read refused: {response}")
        return response.registers

    async def _write(self, address: int, value: int) -> None:
        response = await self.plc.write_register(address, value)
        if response.isError():
            raise ModbusException(f"write refused: {response}")

    def _track_alarm(self, check: Check) -> None:
        if check.alarm and not self.alarm:
            self.alarm = True
            self.incidents += 1
            log.warning("ALARM: %s (residual %.2f pp) - TRIP sent", ALARM_TEXT, check.residual)
            self.ops.publish({"type": "event", "source": "verifier", "kind": "alarm", "time": time.time(),
                              "text": ALARM_TEXT, "residual": check.residual,
                              "expected": check.expected, "observed": check.observed})
        elif self.alarm and check.consistent:
            self.alarm = False
            self.ops.publish({"type": "event", "source": "verifier", "kind": "consistent", "time": time.time(),
                              "text": "Readings consistent with physics again"})

    def status(self) -> dict:
        sample, check = self.last_sample, self.last_check
        return {
            "type": "verifier",
            "time": time.time(),
            "armed": self.armed,
            "connected": self.connected,
            "reported_level": sample.level if sample else None,
            "metered_q_in": sample.q_in if sample else None,
            "metered_q_out": sample.q_out if sample else None,
            "expected": _round(check.expected if check else None),
            "observed": _round(check.observed if check else None),
            "residual": _round(check.residual if check else None),
            "consistent": check.consistent if check else False,
            "streak": check.streak if check else 0,
            "alarm": self.alarm,
            "incidents": self.incidents,
            "threshold": THRESHOLD_PP,
            "window_s": WINDOW_S,
            "consecutive": CONSECUTIVE,
        }

    def publish_status(self) -> None:
        self.ops.publish(self.status())


def modbus_client(name: str, source: tuple[str, int]) -> AsyncModbusTcpClient:
    host, port = config.address(name)
    return AsyncModbusTcpClient(host, port=port, source_address=source, timeout=0.5, retries=1)


def _round(value: float | None) -> float | None:
    return None if value is None else round(value, 3)


async def main(stop: asyncio.Event) -> None:
    verifier = Verifier(armed=os.getenv("HS_VERIFIER_ARMED", "1") == "1")
    await verifier.ops.start(*config.address("VERIFIER_OPS"))
    log.info("running: safety %s, meters %s, ops %s, %s", config.address("PLC_SAFETY"),
             config.address("FLOW_METERS"), config.address("VERIFIER_OPS"),
             "armed" if verifier.armed else "disarmed")
    try:
        await verifier.run(stop)
    finally:
        await verifier.ops.close()


if __name__ == "__main__":
    run_service("verifier", main)
