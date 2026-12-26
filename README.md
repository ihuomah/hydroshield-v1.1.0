# HydroShield

**OT/ICS cybersecurity demonstrator for Industrial Control and Infrastructure Resilience.**

HydroShield is an interactive digital twin of a water facility. I designed and developed it to show how manipulated process data and unauthorised Modbus commands can affect physical equipment and service availability, and how layered defences can prevent, detect and contain the disruption.

I developed the project independently to support Heriot-Watt University's MSc Applied Cyber Security flagship video.

![HydroShield during normal operation](docs/evidence/screenshots/01-normal-operation.jpg)

## What It Demonstrates

The same simulated incident is evaluated with three defensive configurations.

| Configuration | Defence | Outcome |
|---|---|---|
| Protected Facility | Guard and Verifier active | Commands blocked; water supply maintained. |
| Detection Only | Guard bypassed; Verifier active | Anomaly detected; PLC safety interlock contains the incident; supply restored after a permitted reset. |
| No Defences | Guard bypassed; Verifier disabled | Reported level appears normal while the reservoir overflows and supply is interrupted. |

The PLC safety logic remains present in all configurations. Without Verifier monitoring, its independent anomaly-triggered trip is unavailable.

![No Defences: reservoir overflow while the reported level is falsified](docs/evidence/screenshots/04-lab-no-defences-tank-overflowing.jpg)

## Architecture and Engineering

```mermaid
flowchart LR
    A[Lab attacker] --> G[Guard]
    H[Operator HMI] --> G
    G --> P[PLC control]
    P --- F[Simulated water facility]
    M[Flow meters] --> V[Verifier]
    V --> S[PLC safety interface]
    S --- P
    F -. Simulation display data .-> H
```

| Component | Engineering contribution |
|---|---|
| Plant and PLC | Real-time simulated reservoir, instrumentation, control logic and latched safety interlock. |
| Guard | Modbus TCP proxy with command allow-lists, process-aware filtering and audit logging. |
| Verifier | Independent water-balance anomaly detection using reported levels and metered flows. |
| HMI | Live Presentation Mode and Engineer View, operator controls, incident timeline and read-only replay. |
| Deployment | Five Docker services across seven logically separated networks, a hardened shared image and offline operation. |

**Technology:** Python, pymodbus, FastAPI, WebSockets, JavaScript, SVG, SQLite, Docker, pytest and Playwright.

[Architecture](docs/architecture.md) · [Security mechanisms](docs/security_mechanisms.md) · [MITRE ATT&CK for ICS mapping](docs/attack_mapping.md)

## Validation

Historical measured evaluation (24 November 2026, Linux Docker, Debian-based image): **30/30 scenarios passed**.

| Metric | Protected Facility | Detection Only | No Defences |
|---|---:|---:|---:|
| Runs passed | 10/10 | 10/10 | 10/10 |
| Mean peak level | 59.62% | 58.46% | 100% |
| Mean water spilled | 0 L | 0 L | 761 L |
| Mean detection time | N/A (blocked) | 1.21 s | N/A |
| Downstream supply | Maintained | Interrupted, restored after reset | Interrupted |

![Engineer View with process and security telemetry](docs/evidence/screenshots/10-engineer-view.jpg)

**Release 1.1.0 validation (26 December 2026, hardened Alpine image on Windows Docker Desktop):**

- 146 automated tests passed; 16/16 manual functional checks passed.
- 54/54 assessed network isolation checks passed; all five services healthy; offline operation confirmed.
- Docker Scout reported **0 vulnerabilities** at the time of scanning, compared with 104 in the original image rescanned the same day.
- Docker-reported image size reduced from 234 MB to 130 MB (44.4%).

[Validation results and evidence](docs/test_results.md). Historical 30-run evaluation and automated browser checks were not repeated on this image. These are simulated outcomes and point-in-time security findings, not production safety certification.

## Quick Start

For authorised users of the release checkout: install Docker Desktop or Docker Engine 28.0+ with Compose v2, then run from the repository root (internet required for the first build):

```bash
docker compose build plant
docker compose up -d --wait
```

Open [http://127.0.0.1:8000](http://127.0.0.1:8000). Select a facility configuration, wait for readings to settle, then use the on-screen controls. Stop with `docker compose down`.

The 1.1.0 release uses `hydroshield:1.1.0`; the cached image and local assets support offline use. See the [Windows guide](docs/windows_guide.md) and [demo guide](docs/demo_guide.md).

## Technical Documentation

- [Architecture and register maps](docs/architecture.md)
- [Security mechanisms](docs/security_mechanisms.md) and [threat model](docs/threat_model.md)
- [Design decisions](docs/decisions.md) and [interface validation](docs/ux_audit.md)
- [Validation results](docs/test_results.md) and [limitations](docs/limitations.md)

HydroShield is a simulated, authorised local lab, not a certified industrial safety system. Keep the HMI on localhost, use a trusted computer and check for conflicting LAN/VPN routes. [Responsible use](ETHICS.md).

## Author and Licence

**[Kyma Uwa](https://linkedin.com/in/chinyere-ihuoma-uwa)** | Creator and Developer of HydroShield | MSc Applied Cyber Security, Heriot-Watt University

Copyright © 2026 Kyma Uwa. All rights reserved. Proprietary software; see [LICENSE](LICENSE) and [Third-Party Notices](THIRD_PARTY_NOTICES.md).
