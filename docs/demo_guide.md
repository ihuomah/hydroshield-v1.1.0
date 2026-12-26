# Demonstration Guide

Start the lab using the [quick start](../README.md#quick-start) and open [http://127.0.0.1:8000](http://127.0.0.1:8000). Confirm the Live indicator. The default configuration is Protected Facility.

## Run the Three Scenarios

Select each configuration, allow approximately five seconds for readings to settle, then follow **Show Attacker** and **Launch Attack**.

| Configuration | What to Observe |
|---|---|
| Protected Facility | Guard rejects the unauthorised commands. No spill; supply remains available. |
| Detection Only | Verifier detects inconsistent readings. The PLC interlock contains the incident and supply is interrupted. Requesting reset too early is refused; once Recovery Readiness is satisfied, a permitted reset restores supply. |
| No Defences | The operator's reported level remains apparently normal while the actual level rises, the tank overflows and downstream supply is interrupted. Monitoring is off. |

Use **What Happened** to review the incident. **Replay Attack** displays the recorded run without sending commands to the running plant. **Restart** starts a new run; **Request Reset** releases the interlock only when the PLC permits it and retains the incident record.

![Detection Only safety shutdown](evidence/screenshots/06-lab-detection-only-safety-shutdown.jpg)

## Interface

- **Presentation Mode:** facility, reported and actual level, supply, security status and equipment popovers.
- **Engineer View:** live telemetry, policy decisions, detector residuals and event timeline.
- **Real Level** is privileged simulation data, not a measurement available to a real operator.

| Shortcut | Action |
|---|---|
| A | Launch lab attack |
| M | Change configuration |
| R | Restart run |
| I | Request safety reset |
| D | Toggle Engineer View |
| T | Attack Summary or engineer timeline |
| Space | Pause/play replay |
| Esc | Close overlay |

For setup or troubleshooting, see the [Windows guide](windows_guide.md). For the underlying controls, see [Security Mechanisms](security_mechanisms.md).
