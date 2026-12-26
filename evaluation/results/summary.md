Environment: Cloud container (Linux x86-64), Docker Engine 29.10.0, full Docker stack, image python:3.14-slim, 24 Nov 2026 (final build: downstream supply, Verifier reset fix)

| Mode | Runs passed | Peak level, % | Spilled, L | Attack steps accepted | Guard denials | Detection, s | Containment, s | Recovery, s | Supply interrupted | Longest outage, s |
|---|---|---|---|---|---|---|---|---|---|---|
| No defences (lab) | 10/10 | 100 | 761 (755–765) | 3 | 0 | n/a | n/a | n/a | 10/10 runs, 10 still down at end | 17.74 (16.4–19.1) |
| Detection only (lab) | 10/10 | 58.46 (54.2–62.6) | 0 | 1 | 0 | 1.21 (1.08–1.33) | 1.37 (1.24–1.48) | 5.5 (3.46–9.1) | 10/10 runs, all restored | 11.68 (11.1–13.4) |
| Protected facility | 10/10 | 59.62 (58–60) | 0 | 0 | 3 | n/a | n/a | n/a | never (0/10) | 0 |

Values are mean (min–max). Times are measured from the attacker's first write.
Supply is the downstream demand (simulation state): interrupted whenever the outlet pump is stopped. An outage still running at the end of a run is cut off when the run ends.
Consecutive cycles passed: 30/30.
Normal run: 10 min, Verifier alarms 0, interlock trips 0, largest sampled residual 0.818 pp, level 49.9–60.4%.
