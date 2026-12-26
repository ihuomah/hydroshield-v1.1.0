# Limitations and Future Work

HydroShield is an independent engineering demonstrator, not a production OT security deployment or certified safety instrumented system.

## Simulation Boundaries

- The 5,000 L reservoir is simplified and time-compressed. Hydraulics, valve travel, pump curves and distribution pressures are not modelled.
- Flow meters are simulated independent measurements but share the plant process; they are not physically separate instruments. The detector threshold was tuned against simulated noise.
- Downstream demand is fixed at 50 L/s, with no intermediate storage. Supply interruption therefore follows pump shutdown immediately in the model.
- Actual level and recovery readiness are privileged simulation display data. Water effects and equipment cut-aways illustrate live state rather than model extra physical behaviour. Replay is bounded to the current run's last four minutes.

## Security Boundaries

- Guard uses source-address authorisation, not authenticated identity; permitted reads expose plant state. Its process limits use reported measurements.
- Verifier detects measurement inconsistency, not intent. A plausible rate-of-change offset or compromised reference meters can evade detection.
- Display and management links have no application-layer authentication. The HMI assumes a trusted local operator and has internet egress through its browser network; it requires no internet assets at runtime.
- Use the supplied isolated lab on a trusted machine, retain localhost binding, and avoid overlapping network ranges. The loopback fallback does not provide isolation.
- Release 1.1.0 reported zero Docker Scout findings on 26 December 2026. This is not proof of absolute security; future scans may identify new findings. Historical browser and measured evaluation suites were not rerun on the hardened image; see [Validation Results](test_results.md).

## Future Improvements

These are proposed, not implemented:

- Authenticated Modbus communication and stricter read access policies.
- Independent redundant instrumentation and timestamped measurement alignment.
- Correlated audit and alarm export to a SIEM.
- Additional fault and process scenarios.

See [Responsible Use](../ETHICS.md) and [Threat Model](threat_model.md).
