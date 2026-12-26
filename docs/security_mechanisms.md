# Security Mechanisms

HydroShield combines Modbus access control, independent process-integrity monitoring and PLC safety logic to demonstrate defence in depth in a simulated water facility.

| Layer | Purpose |
|---|---|
| Guard | Prevent unauthorised or unsafe control commands. |
| Verifier | Detect inconsistencies between reported measurements and physical behaviour. |
| PLC Safety Interlock | Contain the incident and hold the plant in a safe state. |
| Conditional Reset | Restore automatic control and downstream supply when recovery conditions are met. |

## Guard: Modbus Access Control

Guard is a Modbus TCP proxy between the control and plant networks. In enforce mode, denied requests receive a Modbus exception and are not forwarded to the PLC. Decisions are recorded for audit and mapped to relevant MITRE ATT&CK for ICS techniques.

| Policy | Enforcement |
|---|---|
| Authorised Writers | Only the configured HMI address may write. |
| Function Codes | Read holding registers and write single or multiple registers. |
| Writable Registers | Inlet, pump, setpoints and reset request only. Sensor override writes are blocked. |
| Setpoint Limits | Low: 30–70%; high: 40–85%; minimum gap: 5 percentage points. |
| Process Limits | Reject inlet opening above 85% and pump start below 20%, based on the reported level. |

Reads remain available to other control-network addresses and are logged. This policy prioritises control integrity rather than confidentiality. Source-address authorisation is not authentication and does not protect against address spoofing.

In Detection Only and No Defences, Guard operates in monitor mode: it records policy violations without enforcing denials. This is an intentional lab configuration, not a successful compromise of Guard.

Implementation: [policy](../guard/policy.py), [policy configuration](../guard/policy.yaml), [proxy](../guard/proxy.py).

## Verifier: Physics-Based Anomaly Detection

Verifier reads the reported PLC level and independently metered inflow and outflow through the safety network. It does not access the simulator's hidden actual level. Its separate operations interface supports status reporting and lab configuration, not process measurement.

The detector compares observed level change with the expected change calculated from the water balance:

```text
Expected change = integrated net flow / 50 L per percentage point
Observed change = difference between the two averaged reported levels
Residual        = absolute difference between observed and expected change
```

| Parameter | Value |
|---|---|
| Sampling Rate | 5 Hz (nominal 200 ms interval) |
| Comparison Window | 2 seconds |
| Rolling Buffer | 13 samples, including two three-sample endpoint averages |
| Alarm Threshold | Residual greater than 1.0 percentage point |
| Confirmation | Three consecutive threshold exceedances |

Meter readings are taken before and after the level reading and accepted when both meter reads match. This reduces sampling misalignment but does not establish guaranteed timestamp synchronisation.

Verifier sends consistency heartbeats and a trip request on the safety network. Anomaly Events count alarm onsets, not unique attacks. Revoking a forced reading during PLC containment can produce another anomaly from the same incident. With monitoring disabled, no anomaly checks are performed.

Implementation: [detector](../verifier/detector.py), [Verifier service](../verifier/__main__.py).

## PLC Safety Interlock

On receipt of a trip request, the PLC latches its safety interlock on the next scan (nominally 100 ms). While latched, it:

- Closes the inlet and revokes the sensor override.
- Rejects further inlet, pump and override writes, including those from the HMI.
- Uses the live sensor to pump down to 55% if necessary, then stops the pump. A lower starting level can result in a lower final level.
- Interrupts downstream supply while the pump is stopped.

The interlock exists in every configuration, but its trip input depends on the Verifier. In No Defences, Verifier is disabled; the PLC's normal high-level cut-off still relies on the reported level and cannot detect the demonstrated frozen-reading attack.

Implementation: [PLC logic](../plant/plc.py).

## Conditional Reset and Controlled Recovery

An operator reset must satisfy all three PLC-enforced conditions:

| Condition | Requirement |
|---|---|
| Sensor Override | Inactive |
| Measurement Consistency | At least 10 continuous seconds of consistent Verifier heartbeats; stale heartbeats invalidate readiness |
| Live Water Level | Between 40% and 70%, inclusive |

A refused reset leaves the interlock latched. An accepted reset clears the trip, resumes automatic control and restarts the pump, restoring downstream supply in the model. Unlike a restart, a safety reset retains the incident record for review and replay.

## Security Coverage and Limitations

HydroShield demonstrates prevention, independent detection, controlled containment and recovery using real Modbus traffic in an isolated simulation. It does not demonstrate authenticated Modbus, compromise of the safety network or detection of every possible sensor manipulation. A plausible rate-of-change spoof or compromised reference meters can evade the water-balance check. The PLC interlock is a simulated safety mechanism, not a certified safety instrumented system.

Further engineering details, evaluation evidence and design assumptions:

- [Architecture and Register Maps](architecture.md)
- [Threat Model](threat_model.md)
- [Test Results](test_results.md)
- [Limitations and Future Work](limitations.md)
