# Ethics and Responsible Use

HydroShield is a local Operational Technology (OT) security lab designed to demonstrate and evaluate defensive controls against simulated malicious Modbus commands. The project supports cybersecurity education, technical exploration and authorised security testing within a controlled environment.

## Scope and Operating Boundaries

- **Local lab environment.** All components run on a single computer. Docker provides network separation within the lab, while the loopback fallback does not offer equivalent isolation. The browser interface is bound to `127.0.0.1:8000` by default. Use Docker Engine version 28.0 or newer, retain the default binding and do not expose the interface through a reverse proxy, tunnel or public server.
- **Trusted local access.** The HMI's HTTP and WebSocket interfaces operate without user authentication and are intended for use by a trusted operator on the demonstration computer. They are not designed for shared or production deployments.
- **Lab target validation.** The attack script (`attack/attack.py`) accepts only literal IP addresses within the designated lab control network (`172.20.0.0/24`) or loopback range (`127.0.0.0/8`). Hostnames and addresses outside these ranges are rejected before a connection is established. This behaviour is covered by `tests/test_attack.py`.
- **Network boundaries.** Address validation provides an additional safeguard but does not independently establish that a target belongs to HydroShield. Private address ranges may overlap with existing networks. Use the supplied lab configuration on a trusted computer and verify that the lab subnets do not conflict with existing networks or VPN routes.
- **Technical context.** The demonstrated techniques are mapped to MITRE ATT&CK® for ICS. Traditional Modbus TCP does not provide native command authentication, while the simulated vulnerability also reflects the PLC's register configuration and control logic.

## Prohibited Use

- Running the attack script, or any adaptation of it, against equipment, networks or simulators without ownership or explicit written authorisation.
- Removing or circumventing lab safeguards to access physical devices or networks outside the authorised environment.
- Using the project to interfere with operational industrial systems, critical infrastructure or essential services.

Unauthorised interference with industrial control systems can compromise operational integrity, disrupt essential services and endanger human safety.

## Simulation Context

- HydroShield represents a fictional industrial water utility operating within a fictional town. No real organisation, facility or vendor is depicted, and no third-party logos or imagery are used.
- The simulation does not reconstruct a real-world incident or represent an operational industrial facility.
- Physical processes are simplified and time-compressed to demonstrate industrial control behaviour, cybersecurity risks and defensive mechanisms.

Simulation outcomes are illustrative and should not be interpreted as predictions of real-world system performance.

## Results and Validation

Evaluation results are documented in the README and `docs/test_results.md`, with the corresponding test environments and validation methods identified. Historical test results and current release verification are reported separately.

Results should be interpreted within the scope of the simulated environment and its documented limitations.

Further details are available in `docs/limitations.md`.

## Development and Attribution

I developed HydroShield as an independent engineering project to explore industrial control system security, defensive mechanisms and operational resilience.

Anthropic's Claude and Claude Code were used as AI-assisted development tools to support the engineering process.

**Creator:** [Kyma Uwa](https://linkedin.com/in/chinyere-ihuoma-uwa)

