# HydroShield

**An interactive water facility simulation for industrial cybersecurity.**

I built HydroShield to show what happens when a reservoir looks normal on an operator’s screen while the real water level in the simulation keeps rising. Run the same incident three times to see how blocking a command, detecting an anomaly and losing both protections affect water supply.

I developed HydroShield independently for Heriot-Watt University’s MSc Applied Cyber Security flagship video.

![HydroShield during normal operation](docs/screenshots/01-normal-operation.jpg)

## What It Demonstrates

| Configuration | Defence | Outcome |
|---|---|---|
| Protected Facility | Guard and Verifier active | Commands blocked; water supply maintained. |
| Detection Only | Guard bypassed; Verifier active | Anomaly detected; PLC safety interlock contains the incident; supply restored after a permitted reset. |
| No Defences | Guard bypassed; Verifier disabled | Reported level appears normal while the reservoir overflows and supply is interrupted. |

The PLC safety logic remains present in all configurations. Without Verifier monitoring, its independent anomaly-triggered trip is unavailable.

![No Defences: reservoir overflow while the reported level is falsified](docs/screenshots/04-lab-no-defences-tank-overflowing.jpg)

## Quick Start

For authorised users of the release checkout: install Docker Desktop or Docker Engine 28.0+ with Compose v2, then run from the repository root (internet required for the first build):

```bash
docker compose build plant
docker compose up -d --wait
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). Select a facility configuration, wait for readings to settle, then use the on-screen controls. Stop with `docker compose down`.

The 1.1.0 release uses `hydroshield:1.1.0`; the cached image and local assets support offline use. See the [Windows guide](docs/windows_guide.md) and [demo guide](docs/demo_guide.md).

## How It Works

Guard checks Modbus commands before they reach the PLC. Verifier uses the difference between inflow and outflow to estimate how much the water level should change. A mismatch with the reported level can trigger a safety shutdown.

![Engineer View with process and security telemetry](docs/screenshots/10-engineer-view.jpg)

**Built with** Python, pymodbus, FastAPI, WebSockets, JavaScript, SVG, SQLite and Docker.

## Testing

For v1.1.0, 146 automated tests, 16 manual checks and 54 assessed network isolation checks passed. I also verified that the facility starts and runs offline after the initial build.

## Technical Guides

- [Architecture and register maps](docs/architecture.md) · [Design decisions](docs/decisions.md)
- [Security mechanisms](docs/security_mechanisms.md) · [Threat model](docs/threat_model.md) · [MITRE ATT&CK for ICS](docs/attack_mapping.md)
- [Test results and reproduction steps](docs/test_results.md) · [Limitations](docs/limitations.md)

HydroShield is a simulated, authorised local lab, not a certified industrial safety system. Keep the HMI on localhost, use a trusted computer and check for conflicting LAN/VPN routes. [Responsible use](ETHICS.md).

## Author and Licence

**[Kyma Uwa](https://linkedin.com/in/chinyere-ihuoma-uwa)** | Creator and Developer of HydroShield | MSc Applied Cyber Security, Heriot-Watt University

Copyright © 2026 Kyma Uwa. All rights reserved. Proprietary software; see [LICENSE](LICENSE) and [Third-Party Notices](THIRD_PARTY_NOTICES.md).
