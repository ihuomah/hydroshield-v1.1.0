"""Tests for the downstream demand (plant/downstream.py): the service the facility supplies
is exactly what the outlet pump really delivers, and an interruption is never hidden."""

import pytest

from plant.downstream import DEMAND_LPS, DownstreamDemand
from plant.physics import OUTFLOW_LPS, TICK_S, Reservoir
from plant.plc import PLC, PUMP_CMD


def run(demand, outflow, seconds):
    for _ in range(round(seconds / TICK_S)):
        demand.step(outflow)


def test_pump_duty_matches_demand():
    assert DEMAND_LPS == OUTFLOW_LPS


def test_running_pump_meets_demand_in_full():
    demand = DownstreamDemand()
    run(demand, OUTFLOW_LPS, 10)
    assert demand.in_service
    assert demand.delivered_litres == pytest.approx(500)
    assert demand.unserved_litres == pytest.approx(0)
    assert demand.interruptions == 0


def test_stopped_pump_interrupts_service_at_once():
    demand = DownstreamDemand()
    run(demand, 0.0, TICK_S)
    assert not demand.in_service
    assert demand.interruptions == 1
    assert demand.supplied_lps == 0


def test_outage_duration_and_unserved_water_accumulate():
    demand = DownstreamDemand()
    run(demand, 0.0, 12)
    assert demand.outage_s == pytest.approx(12)
    assert demand.unserved_litres == pytest.approx(600)


def test_restoration_ends_outage_and_keeps_the_record():
    demand = DownstreamDemand()
    run(demand, 0.0, 5)
    run(demand, OUTFLOW_LPS, 1)
    assert demand.in_service and demand.outage_s == 0
    assert demand.longest_outage_s == pytest.approx(5)
    run(demand, 0.0, 2)
    assert demand.interruptions == 2
    assert demand.longest_outage_s == pytest.approx(5)


def test_supply_never_exceeds_demand():
    demand = DownstreamDemand()
    demand.step(OUTFLOW_LPS * 3)
    assert demand.supplied_lps == DEMAND_LPS


def test_state_is_json_ready():
    state = DownstreamDemand().state()
    assert set(state) == {"demand_lps", "supplied_lps", "in_service", "outage_s", "longest_outage_s",
                          "interruptions", "delivered_litres", "unserved_litres"}


def test_attacker_stopping_the_pump_interrupts_supply_through_the_plant():
    """End to end in the simulation: a PUMP_CMD = 0 write reaches the tank, and the demand loses supply."""
    tank = Reservoir()
    plc, demand = PLC(tank), DownstreamDemand()

    def tick(count):
        for _ in range(count):
            plc.scan()
            tank.step()
            demand.step(tank.q_out)

    tick(10)
    assert demand.in_service
    plc.write_control(PUMP_CMD, 0)
    tick(30)
    assert not demand.in_service
    assert demand.outage_s == pytest.approx(3.0)
