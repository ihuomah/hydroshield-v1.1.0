# Testing HydroShield

## Release 1.1.0

On 26 December 2026, I verified that all five services started on Windows Docker Desktop and that the lab worked offline with the image cached.

| Check | Result |
|---|---|
| Backend and loopback integration tests | 146 passed in the Linux container |
| Manual checks across the three configurations and interface | 16 of 16 passed |
| Network isolation | 54 of 54 assessed checks passed. The HMI internet connectivity observation was informational. |

I moved the runtime from Debian Slim to a digest-pinned Python 3.14.11 Alpine 3.25 image and removed pip and ensurepip after installation. The application logic and pinned dependencies stayed the same. Image size fell from 234 MB to 130 MB.

Docker Scout 1.18.3 reported 104 findings on the original image and none on the release image when both were scanned on 26 December 2026. Results can change as new advisories appear.

## How the Defences Affected Water Supply

On 24 November 2026, all 30 runs met their expected outcomes on the earlier Debian Slim Docker stack. The scenarios ran in alternating configurations through the same API as the interface. A pass in No Defences means the simulation reproduced the expected overflow.

The 30 runs and automated browser checks were not repeated on the Alpine release. The timings describe a time-compressed simulation.

| Metric (mean) | Protected Facility | Detection Only | No Defences |
|---|---:|---:|---:|
| Runs passed | 10/10 | 10/10 | 10/10 |
| Peak actual level | 59.62% | 58.46% | 100% |
| Spilled water | 0 L | 0 L | 761 L |
| Attack commands accepted | 0/3 | 1/3 | 3/3 |
| Detection time | N/A | 1.21 s | N/A |
| Containment time | N/A | 1.37 s | N/A |
| Supply interrupted | 0/10 | 10/10, all restored | 10/10, still down at end |
| Mean outage | 0 s | 11.68 s | 17.74 s (observation ended) |

Times are relative to the first attack write where applicable. A separate 10-minute normal run recorded no alarms or interlock trips. The detection-only result illustrates the availability cost of controlled containment.

In a separate study with aligned sampling, Verifier detected 100 of 100 simulated incidents with no false alarms across 298,800 normal checks. Earlier Chromium tests passed five scenarios and 62 interaction checks. Packet captures showed that blocked writes did not reach the plant network.

## Reproduce the Checks

From the repository root with Python dependencies installed in a host virtual environment (the release runtime omits pip):

```bash
python -m pytest
python -m evaluation.threshold_study --seeds 100 --skew 0
```

With the Docker lab running:

```bash
docker compose exec -T attacker python -m evaluation.isolation_check attacker
python -m evaluation.run_experiments --runs 10 --normal-minutes 10 --out evaluation/results/local --environment "Local lab"
```

Repeat the isolation command for `guard`, `verifier`, `plant` and `hmi`. Optional browser checks and Windows setup are described in the [Windows guide](windows_guide.md). Automated evaluation resets the lab; run it separately from demonstrations.
