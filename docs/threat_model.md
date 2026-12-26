# Threat Model

HydroShield uses an assume-breach model: a simulated attacker already has access to the control network. The scenario examines consequences and layered defensive controls, rather than initial access.

## Assets and Trust Boundaries

- **Safety:** prevent reservoir overflow and protect the pump.
- **Integrity:** preserve trustworthy readings and process control.
- **Availability:** maintain downstream water service or recover safely after containment.

The attacker can issue Modbus requests on the control network and knows the simulated register map. Docker segmentation restricts direct access to the plant and safety networks. The safety network, flow measurements, PLC logic and HMI host are trusted in this model; the HMI must not forward traffic between networks.

## Defensive Coverage

| Layer | Trust basis | Coverage | Limit |
|---|---|---|---|
| Guard | Source address, protocol and register/value policy | Rejects unauthorised or unsafe commands | Address-based authorisation is not authentication; reads are permitted. |
| Verifier | Metered flows on the safety network | Detects inconsistencies between reported level change and physics | Does not distinguish faults from attacks; credible rate-of-change or compromised reference measurements may evade detection. |
| PLC Safety Interlock | PLC logic and Verifier trip input | Contains detected incidents and controls recovery | Requires a trip; safe shutdown may interrupt supply. |

The demonstration compares prevention, detection and containment under an identical simulated sensor manipulation scenario. Disabling controls in the lab is a configuration choice, not a demonstrated compromise of Guard.

## Out of Scope

Initial access, PLC firmware or logic compromise, denial of service, compromised safety-network devices, spoofed flow meters and plausible-rate constant-offset manipulation are outside the tested scenario. The laboratory does not model every industrial threat.

See [Architecture](architecture.md), [Security Mechanisms](security_mechanisms.md), [ATT&CK Mapping](attack_mapping.md) and [Limitations](limitations.md).
