"""Downstream demand and service availability.

The facility supplies one downstream demand through the outlet pump, without downstream storage:

  pump running  -> demand met in full (the pump's 50 L/s is sized to it)
  pump stopped  -> service interrupted, from that tick, until the pump runs again

This is simulation state only, like the true level. It is published on the display
link for the twin and the evaluation; the PLC, Guard and Verifier never see it.
"""

from plant.physics import OUTFLOW_LPS, TICK_S

DEMAND_LPS = OUTFLOW_LPS        # the pump's duty matches the downstream demand
SERVED_FRACTION = 0.99          # "in service" means at least 99% of demand delivered


class DownstreamDemand:
    def __init__(self, demand_lps: float = DEMAND_LPS):
        self.demand_lps = demand_lps
        self.supplied_lps = demand_lps      # boot state: pump running
        self.delivered_litres = 0.0
        self.unserved_litres = 0.0
        self.outage_s = 0.0                 # length of the current interruption, 0 while in service
        self.longest_outage_s = 0.0
        self.interruptions = 0

    @property
    def in_service(self) -> bool:
        return self.supplied_lps >= self.demand_lps * SERVED_FRACTION

    def step(self, pump_outflow_lps: float, dt: float = TICK_S) -> None:
        """Advance by dt seconds, given the outlet pump's true outflow."""
        was_in_service = self.in_service
        self.supplied_lps = min(pump_outflow_lps, self.demand_lps)
        self.delivered_litres += self.supplied_lps * dt
        self.unserved_litres += (self.demand_lps - self.supplied_lps) * dt
        if self.in_service:
            self.outage_s = 0.0
            return
        if was_in_service:
            self.interruptions += 1
        self.outage_s += dt
        self.longest_outage_s = max(self.longest_outage_s, self.outage_s)

    def state(self) -> dict:
        return {
            "demand_lps": self.demand_lps,
            "supplied_lps": round(self.supplied_lps, 1),
            "in_service": self.in_service,
            "outage_s": round(self.outage_s, 1),
            "longest_outage_s": round(self.longest_outage_s, 1),
            "interruptions": self.interruptions,
            "delivered_litres": round(self.delivered_litres, 1),
            "unserved_litres": round(self.unserved_litres, 1),
        }
