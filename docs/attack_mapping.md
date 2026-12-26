# MITRE ATT&CK® for ICS mapping

Technique IDs were verified against MITRE's ICS ATT&CK STIX data on 22 November 2026. T1692.001 Command Message replaces the revoked T0855 identifier. [Verification record](evidence/attack-ids/verification.txt).

| Technique | Tactic | In HydroShield | Prevented by | Detected or contained by |
|---|---|---|---|---|
| T0801 Monitor Process State | Collection | Attacker reads HR0 before step 1 to learn the level to freeze | Not prevented (reads are allowed by Guard's policy); logged by Guard with this tag | Guard audit log |
| T0835 Manipulate I/O Image | Inhibit Response Function | Step 1: sensor override (HR5/HR6) | Guard rule 1 (attacker address); rule 3 (even from the HMI) | Verifier water balance, then the interlock |
| T0832 Manipulation of View | Impact | Consequence of step 1: the operator sees a false, steady level | Guard rules 1 and 3 | Verifier; the twin's simulation view shows the divergence |
| T1692.001 Command Message (formerly T0855) | Evasion, Impair Process Control | Steps 2 and 3: open the inlet, stop the pump | Guard rule 1; rule 5 for unsafe commands from the HMI | Verifier, then the interlock refuses further writes (exception 01) |
| T0836 Modify Parameter | Impair Process Control | Out-of-range setpoint writes (tested, not part of the demonstrated attack) | Guard rule 4 (exception 03) | n/a |
| T0831 Manipulation of Control | Impact | Unsafe inlet/pump command at an unsafe level | Guard rule 5 (exception 03) | Interlock |
| T0880 Loss of Safety | Impact | The high-level trip is blinded by the frozen reading | Guard (stops the override) | Verifier and the latched interlock restore a safety function the attacker cannot reach |
| T0879 Damage to Property | Impact | Overflow and spilled water with no defences (lab) | Guard | Interlock (no spill with detection only (lab), measured) |

Guard writes the technique for every decision into its audit log (`technique` column), using the constants in `guard/policy.py`. A request is tagged with what it would represent if it were malicious: a denied override write is tagged T0835 and T0832, whoever sent it.

The mappings describe the simulated behaviour only. HydroShield does not reproduce any real-world incident.

Framework attribution and terms: [Third-party notices](../THIRD_PARTY_NOTICES.md#frameworks-and-trademarks).
