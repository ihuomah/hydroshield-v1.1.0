# Validation Results

Results are separated by test environment and date. HydroShield is a time-compressed simulation; these results are not predictions of real industrial performance.

## Release 1.1.0: Container Hardening and Regression

**26 December 2026 | Windows Docker Desktop, hardened Linux container**

The release image `hydroshield:1.1.0` (image ID `c1eb317425c7`) uses Python 3.14.11 Alpine 3.25, with the base image pinned by SHA-256 digest. The runtime was migrated from Debian Slim to Alpine and pip/ensurepip removed after dependency installation and verification. The existing non-root user, network isolation and other container controls were retained; application logic and pinned requirements versions were unchanged.

### Container Vulnerability Assessment

Docker Scout 1.18.3, 26 December 2026. Both original and final images were assessed on the same date for comparison. The earlier 22 December assessment reported 85 findings; the original image returned 104 when rescanned on 26 December.

| Metric | Original image | Release 1.1.0 |
|---|---:|---:|
| Critical | 2 | 0 |
| High | 18 | 0 |
| Medium | 39 | 0 |
| Low | 45 | 0 |
| Total reported findings | 104 | 0 |
| Docker-reported image size | 234 MB | 130 MB |
| Indexed packages | 173 | 63 |

Image size fell by 44.4%. Zero reported findings is a point-in-time scanner result, not proof of absolute security. New advisories and scanner database changes may alter results. Raw hardening reports are retained outside the portfolio release directory.

### Release Verification

| Check | Result |
|---|---|
| Automated backend and loopback integration | 146 passed in 56.45 s inside the hardened Linux container |
| Manual functional checks | 16/16 passed across the three configurations and interface |
| Docker network isolation | 54/54 assessed checks passed; one HMI internet connectivity observation was informational |
| Standard Docker Compose deployment | All five services healthy |
| Offline startup and operation | Confirmed by the project owner |
| Official release tag | Identical tested image; standard Compose deployment started successfully |

The hardened image verification did not repeat the historical 30-run measured evaluation or automated Playwright browser suites.

## Historical Measured Evaluation

**24 November 2026 | Linux cloud, full Docker stack, Python 3.14 Debian Slim**

Ten runs per configuration, interleaved: **30/30 passed**. Evaluation was driven through the same lab API as the interface.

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

![Peak level by configuration](../evaluation/results/peak_level_chart.svg)

[Run data](../evaluation/results/runs.csv) · [Full measured summary and ranges](../evaluation/results/summary.md)

## Historical Engineering Checks

| Check | Date / environment | Recorded result |
|---|---|---|
| Backend and loopback suite | 24–25 Nov, Linux cloud | 146 passed (142 unit, 4 integration) |
| Detector threshold study | Nov, offline simulation | 100 seeds; 298,800 checks; no false alarms with aligned sampling; 100/100 attacks detected |
| Docker network isolation and Modbus captures | Nov, Debian cloud stack | All assessed paths passed; denied writes absent from plant-network capture |
| Automated browser validation | 25 Nov, Debian cloud stack, headless Chromium | 5/5 story scenarios and 62/62 interaction checks passed |
| Dependency advisory audit | 22 Dec, pinned Python requirements | 23 versions checked; no known findings or skipped packages |
| Backend regression | 22 Dec, Linux x86-64, Python 3.12.16 virtual environment | 146 passed in 55.82 s; no broken dependencies |
| Earlier Windows host tests | Nov, owner-reported Windows 11 | 108 unit and 4 end-to-end tests passed |

Historical records are retained separately from the hardened release results. Selected supporting evidence: [network isolation](evidence/network-isolation-full-stack/), [packet captures](evidence/pcap/), [story check](evidence/story-check/results-cloud.txt), [browser interaction check](evidence/ui-check/results-cloud.txt), [dependency audit](evidence/dependency-audit/results.json) and [22 December regression](evidence/release-regression/pytest-linux.txt).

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
