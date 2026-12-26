"""Flow meters on the safety network.

Two instruments measure the water going into and out of the tank.
Verifier treats them as trusted instruments and uses them to check
whether the level the PLC reports is physically possible.
"""

from plant.physics import Reservoir

SCALE = 10          # registers hold litres per second x 10
REG_MAX = 65535     # a Modbus register is an unsigned 16-bit number


def to_register(lps: float) -> int:
    """Convert a flow in L/s to a register value: x10, whole number, 0-65535."""
    return max(0, min(REG_MAX, round(lps * SCALE)))


class FlowMeters:
    """Holds the latest readings as Modbus register values: HR0 = Q_IN, HR1 = Q_OUT."""

    def __init__(self, tank: Reservoir):
        self._tank = tank
        self.registers = [0, 0]

    def update(self) -> None:
        """Take one measurement. Called once per plant tick (10 times a second)."""
        q_in, q_out = self._tank.read_flows()
        self.registers = [to_register(q_in), to_register(q_out)]
