# Architecture

HydroShield runs five Docker services from one image: plant, Guard, Verifier, HMI and lab attacker. Seven Docker networks separate process traffic, safety monitoring, lab management and the browser interface. Industrial communications use real Modbus TCP; simulation and management links use JSON lines over TCP.

## Network Topology

```mermaid
flowchart LR
    subgraph control["Control network 172.20.0.0/24"]
        ATT["Attacker .66<br/>attack/attack.py"]
        HMI["HMI / digital twin .20<br/>hmi/server.py"]
        GF["Guard front .10"]
    end
    subgraph plantnet["Plant network 172.21.0.0/24"]
        GB["Guard back .10"]
        PLCC["PLC control interface .30"]
    end
    subgraph safety["Safety network 172.22.0.0/24"]
        PLCS["PLC safety interface .30:502"]
        FM["Flow meters .30:5020"]
        VER["Verifier .40"]
    end
    BROWSER["Browser on the laptop<br/>127.0.0.1:8000"]

    ATT -- "Modbus TCP" --> GF
    HMI -- "Modbus TCP (operator view, commands)" --> GF
    GF -. "Guard: inspect, allow or deny" .- GB
    GB -- "new connection per client" --> PLCC
    VER -- "reads level, writes heartbeat / TRIP" --> PLCS
    VER -- "reads Q_in, Q_out" --> FM

    PLANT[("Plant process<br/>physics + PLC + meters")]
    PLANT --- PLCC
    PLANT --- PLCS
    PLANT --- FM

    PLANT == "display link (actual state, simulation-only)" ==> HMI
    GB == "guard-ops link (audit stream, mode)" ==> HMI
    VER == "verifier-ops link (status, arm)" ==> HMI
    HMI -- "browser network (only non-internal one)" --> BROWSER
    HMI -. "demo harness: launch request" .-> ATT
```

| Network | Subnet | Members | Purpose |
|---|---|---|---|
| control | 172.20.0.0/24 | HMI .20, attacker .66, Guard .10 | Where operators and attackers send Modbus |
| plant | 172.21.0.0/24 | Guard .10, PLC .30 | The only route to the PLC |
| safety | 172.22.0.0/24 | PLC .30, flow meters .30:5020, Verifier .40 | Trusted measurements and TRIP |
| display | 172.23.0.0/24 | plant .30, HMI .20 | Simulation-only actual state; demo reset |
| guard-ops | 172.24.0.0/24 | Guard .10, HMI .20 | Audit stream; enforce/monitor mode |
| verifier-ops | 172.25.0.0/24 | Verifier .40, HMI .20 | Status for the twin; arm/disarm |
| browser | 172.26.0.0/24 | HMI .20 | Publishes the twin on 127.0.0.1:8000 only |

All networks except the browser network are internal. The browser interface is bound to localhost; the lab attacker cannot directly reach the plant or safety networks. See the [network isolation checks](test_results.md).

## Process and Data Paths

| Component | Implementation and responsibility |
|---|---|
| Plant / PLC | [Physics and PLC](../plant/): 5,000 L reservoir, 10 Hz simulation, deadband level control, instrumentation, downstream demand and safety interlock. |
| Guard | [Proxy and policy](../guard/): terminates Modbus connections, evaluates requests and logs decisions. No packet routing. |
| Verifier | [Monitoring](../verifier/): compares reported levels with metered flows on the safety network; writes heartbeat and trip. The separate operations link carries status and configuration. |
| HMI | [Web interface](../hmi/): FastAPI, WebSockets and SVG; reads reported values through Guard and receives privileged simulation state on the display link. |
| Attacker | [Lab scenario](../attack/): sends Modbus traffic from the isolated control network. |

The display and operations links are not industrial measurement paths. Guard and Verifier cannot access the simulator's hidden actual level. The HMI is trusted not to forward traffic between its networks.

## Register Maps

Control interface (through Guard), holding registers, levels in tenths of a percent:

| Reg | Name | Values | Written by |
|---|---|---|---|
| HR0 | LEVEL_REPORTED | 0-1000 | read only |
| HR1 | INLET_CMD | 0 closed / 1 open | operator (Guard rule 5 checks) |
| HR2 | PUMP_CMD | 0 off / 1 on | operator (Guard rule 5 checks) |
| HR3 | SP_LOW | default 500 | operator (Guard rule 4 checks) |
| HR4 | SP_HIGH | default 600 | operator (Guard rule 4 checks) |
| HR5 | OVERRIDE_ENABLE | 0/1 | PLC accepts; Guard rule 3 blocks |
| HR6 | OVERRIDE_VALUE | 0-1000 | PLC accepts; Guard rule 3 blocks |
| HR7 | HIGH_TRIP | 900 | read only |
| HR8 | INTERLOCK_STATE | 0/1 | read only |
| HR9 | RESET_REQUEST | write 1 | operator |
| HR10 | RESET_STATUS | 0 none, 1 granted, 2 override active, 3 inconsistent, 4 level out of range | read only |

Safety interface: HR0 LEVEL_REPORTED (mirror), HR1 TRIP (Verifier writes 1), HR2 VERIFIER_CONSISTENT (heartbeat), HR3 INTERLOCK_STATE. Flow meters: HR0 Q_IN, HR1 Q_OUT in L/s x 10.

## Lab Control and Replay

Configuration changes and restarts start a new run; the HMI rejects stale events from previous runs. Attack and operator controls use the actual lab traffic paths. Recovery is judged by PLC logic, not by the display.

Replay uses recorded state frames and events for the current run (10 Hz, up to four minutes) and does not send control commands. The separate loopback fallback runs the same five services but does **not** provide network isolation.

See [Security Mechanisms](security_mechanisms.md) for policy, detection and recovery, [Reading the Digital Twin](interface.md) for the visual data paths, and [Limitations](limitations.md) for assumptions.
