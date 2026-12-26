"""Run the HydroShield plant: physics, PLC and flow meters, served over Modbus TCP.

Start it with:  python -m plant

Four listeners, each bound to one network:
  PLC control interface  (plant network, reached only through Guard)
  PLC safety interface   (safety network, Verifier only)
  flow meters            (safety network, Verifier only)
  simulator display      (display network, HMI only: actual state and downstream supply,
                          never used by defenders)
"""

import asyncio
import logging
import time

from pymodbus.constants import ExcCodes
from pymodbus.server import ModbusTcpServer
from pymodbus.simulator import DataType, SimData, SimDevice

from common import config
from common.jsonlines import JsonLineServer
from common.runtime import run_service
from plant.downstream import DownstreamDemand
from plant.flow_meters import FlowMeters
from plant.physics import TICK_S, Reservoir
from plant.plc import CONTROL_REGISTER_COUNT, PLC, SAFETY_REGISTER_COUNT, WriteRejected

log = logging.getLogger("plant")


class Plant:
    """The simulated site. `reset()` restores the boot state with the same seed."""

    def __init__(self) -> None:
        self.reset()

    def reset(self) -> None:
        self.tank = Reservoir()
        self.plc = PLC(self.tank)
        self.meters = FlowMeters(self.tank)
        self.demand = DownstreamDemand()
        self.ticks = 0

    def tick(self) -> None:
        self.plc.scan()
        self.tank.step()
        self.meters.update()
        self.demand.step(self.tank.q_out)
        self.ticks += 1

    def display_state(self) -> dict:
        """Simulation-only state, excluded from defence inputs."""
        return {
            "type": "sim",
            "time": time.time(),
            "tick": self.ticks,
            "actual_level": round(self.tank.actual_level, 3),
            "sensor_level": self.plc.live_level / 10,
            "inlet_open": self.tank.inlet_open,
            "pump_on": self.tank.pump_on,
            "q_in": self.tank.q_in,
            "q_out": self.tank.q_out,
            "metered_q_in": self.meters.registers[0] / 10,
            "metered_q_out": self.meters.registers[1] / 10,
            "spilled_litres": round(self.tank.spilled_litres, 1),
            "supply": self.demand.state(),
            "interlock": self.plc.reset_readiness(),
        }


def register_block(count: int, readonly: bool = False) -> list[SimData]:
    return [SimData(0, count=count, values=0, datatype=DataType.REGISTERS, readonly=readonly)]


def write_hook(plant: Plant, interface: str):
    """Route Modbus reads and writes on one PLC interface to the PLC logic."""

    async def hook(function_code, start_address, address, count, registers, set_values):
        plc = plant.plc
        current = plc.control if interface == "control" else plc.safety
        write = plc.write_control if interface == "control" else plc.write_safety
        if set_values is not None:
            snapshot = list(current)
            try:
                for offset, value in enumerate(set_values):
                    write(address + offset, int(value))
            except WriteRejected as rejected:
                current[:] = snapshot       # a multi-register write is all or nothing
                return ExcCodes(rejected.exception_code)
        registers[: len(current)] = current
        return None

    return hook


def meters_hook(plant: Plant):
    async def hook(function_code, start_address, address, count, registers, set_values):
        registers[: len(plant.meters.registers)] = plant.meters.registers
        return None

    return hook


async def run_plant(plant: Plant, display: JsonLineServer, stop: asyncio.Event) -> None:
    loop = asyncio.get_running_loop()
    next_tick = loop.time()
    while not stop.is_set():
        plant.tick()
        display.publish(plant.display_state())
        next_tick += TICK_S
        delay = next_tick - loop.time()
        if delay < -1.0:                # resynchronise after a scheduling delay
            next_tick = loop.time()
        await asyncio.sleep(max(0.0, delay))


async def main(stop: asyncio.Event) -> None:
    plant = Plant()

    async def handle_command(command: dict) -> dict:
        if command.get("cmd") == "reset":
            plant.reset()
            log.info("simulation reset to boot state")
            return {"ok": True}
        return {"ok": False, "error": "unknown command"}

    servers = [
        ModbusTcpServer(SimDevice(0, register_block(CONTROL_REGISTER_COUNT), action=write_hook(plant, "control")),
                        address=config.address("PLC_CONTROL")),
        ModbusTcpServer(SimDevice(0, register_block(SAFETY_REGISTER_COUNT), action=write_hook(plant, "safety")),
                        address=config.address("PLC_SAFETY")),
        ModbusTcpServer(SimDevice(0, register_block(2, readonly=True), action=meters_hook(plant)),
                        address=config.address("FLOW_METERS")),
    ]
    display = JsonLineServer(handle_command, greeting=lambda: [plant.display_state()])
    for server in servers:
        await server.serve_forever(background=True)
    await display.start(*config.address("SIM_DISPLAY"))
    log.info("running: control %s, safety %s, meters %s, display %s",
             *(config.address(n) for n in ("PLC_CONTROL", "PLC_SAFETY", "FLOW_METERS", "SIM_DISPLAY")))
    try:
        await run_plant(plant, display, stop)
    finally:
        await display.close()
        for server in servers:
            await server.shutdown()


if __name__ == "__main__":
    run_service("plant", main)
