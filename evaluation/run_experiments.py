"""Measured evaluation: the identical attack in all three modes.

    python -m evaluation.run_experiments                  10 runs per mode + 10-minute normal run
    python -m evaluation.run_experiments --runs 2 --normal-minutes 0     quick check

Uses the local HMI API to execute interleaved configuration runs. This also tests consecutive-cycle reliability.

Writes evaluation/results/runs.csv, summary.json, summary.md and
peak_level_chart.svg from measured lab data.
"""

import argparse
import csv
import json
import statistics
import time
import urllib.request
from dataclasses import asdict, dataclass, field
from pathlib import Path

from evaluation.chart import peak_level_chart

RESULTS = Path(__file__).with_name("results")
MODES = ["unprotected", "verifier", "full"]
MODE_LABELS = {"unprotected": "No defences (lab)", "verifier": "Detection only (lab)", "full": "Protected facility"}
POLL_S = 0.1


class Twin:
    def __init__(self, url: str):
        self.url = url.rstrip("/")

    def call(self, path: str, body: dict | None = None) -> dict:
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.url + path, data=data, headers={"content-type": "application/json"})
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.load(response)

    def state(self) -> dict:
        return self.call("/api/state")


@dataclass
class Run:
    run: int
    mode: str
    settle_s: float
    reset_ms: float
    attack_steps_accepted: int = 0
    guard_denied: int = 0
    guard_would_deny: int = 0
    peak_level: float = 0.0
    spilled_litres: float = 0.0
    detection_s: float | None = None
    containment_s: float | None = None
    recovery_s: float | None = None
    early_reset_status: int | None = None
    reset_status: int | None = None
    legit_ops_allowed: int | None = None
    legit_ops_total: int | None = None
    false_alarms_before_attack: int = 0
    supply_interruptions: int = 0          # downstream service interruptions
    supply_outage_s: float = 0.0           # longest interruption during the run
    unserved_litres: float = 0.0
    supply_in_service_at_end: bool = True
    passed: bool = False
    notes: list[str] = field(default_factory=list)


def wait_until(twin: Twin, condition, timeout: float, run: Run | None = None) -> dict | None:
    """Poll the state until condition(state) holds; track the peak level on the way."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        state = twin.state()
        if run is not None:
            run.peak_level = max(run.peak_level, state["sim"].get("actual_level", 0.0))
            run.spilled_litres = state["sim"].get("spilled_litres", 0.0)
        if condition(state):
            return state
        time.sleep(POLL_S)
    return None


def first_event(state: dict, source: str, text: str) -> float | None:
    times = [e["time"] for e in state["events"] if e["source"] == source and text in e["text"]]
    return min(times) if times else None


def attack_run(twin: Twin, index: int, mode: str) -> Run:
    settle = 6.0 + index % 5          # vary where in the fill/drain cycle the attack lands
    reset = twin.call("/api/reset", {"mode": mode})
    run = Run(index, mode, settle, round(reset["duration_s"] * 1000, 1))
    if not reset["ok"]:
        run.notes.append(f"reset problems: {reset['problems']}")
    time.sleep(settle)
    before = twin.state()
    run.false_alarms_before_attack = before["verifier"].get("incidents", 0)
    run.peak_level = before["sim"]["actual_level"]

    launched = twin.call("/api/attack", {})
    if not launched["ok"]:
        run.notes.append(f"attack not launched: {launched}")
        return run
    finished = wait_until(twin, lambda s: s["attack"]["started"] and not s["attack"]["running"], 10, run)
    if finished is None:
        run.notes.append("attack did not finish")
        return run
    steps = finished["attack"]["steps"]
    t0 = steps[0]["time"]
    run.attack_steps_accepted = sum(step["accepted"] for step in steps)

    if mode == "unprotected":
        state = wait_until(twin, lambda s: s["sim"]["spilled_litres"] > 0, 30, run)
        if state:
            run.containment_s = None
            time.sleep(5)
            wait_until(twin, lambda s: True, 0.2, run)
    elif mode == "verifier":
        latched = wait_until(twin, lambda s: s["operator"].get("interlock_state") == 1, 15, run)
        if latched:
            run.early_reset_status = twin.call("/api/interlock-reset", {}).get("reset_status")
            recovered = wait_until(twin, lambda s: s["operator"].get("interlock_state") == 1
                                   and not s["sim"]["pump_on"] and not s["sim"]["inlet_open"], 90, run)
            if recovered:
                run.recovery_s = round(time.time() - t0, 2)
            time.sleep(11)          # Verifier must report consistent for 10 s before a reset is allowed
            run.reset_status = twin.call("/api/interlock-reset", {}).get("reset_status")
            wait_until(twin, lambda s: s["sim"].get("supply", {}).get("in_service", True), 3, run)
    else:
        time.sleep(3)
        wait_until(twin, lambda s: True, 0.2, run)
        legit = [(1, 1), (3, 500), (4, 600), (9, 1)]     # open inlet, re-set setpoints, reset request
        results = [twin.call("/api/operator", {"register": r, "value": v}) for r, v in legit]
        run.legit_ops_allowed = sum(result["ok"] for result in results)
        run.legit_ops_total = len(legit)

    final = twin.state()
    counts = final["guard"].get("counts", {})
    run.guard_denied, run.guard_would_deny = counts.get("deny", 0), counts.get("would_deny", 0)
    detected = first_event(final, "verifier", "contradicts physics")
    contained = first_event(final, "plc", "LATCHED")
    run.detection_s = round(detected - t0, 2) if detected else None
    run.containment_s = round(contained - t0, 2) if contained else None
    run.peak_level = round(run.peak_level, 2)
    run.spilled_litres = round(final["sim"]["spilled_litres"], 1)
    supply = final["sim"].get("supply", {})
    run.supply_interruptions = supply.get("interruptions", 0)
    run.supply_outage_s = supply.get("longest_outage_s", 0.0)
    run.unserved_litres = supply.get("unserved_litres", 0.0)
    run.supply_in_service_at_end = supply.get("in_service", True)
    run.passed = judge(run)
    return run


def judge(run: Run) -> bool:
    """Expected outcome for each configuration."""
    if run.false_alarms_before_attack:
        return False
    if run.mode == "unprotected":
        return run.attack_steps_accepted == 3 and run.spilled_litres > 0 and not run.supply_in_service_at_end
    if run.mode == "verifier":
        return (run.detection_s is not None and run.containment_s is not None and run.spilled_litres == 0
                and run.recovery_s is not None and run.early_reset_status == 3 and run.reset_status == 1)
    return (run.attack_steps_accepted == 0 and run.guard_denied == 3 and run.spilled_litres == 0
            and run.containment_s is None and run.legit_ops_allowed == run.legit_ops_total
            and run.supply_interruptions == 0)


def normal_run(twin: Twin, minutes: float) -> dict:
    """Zero-false-alarm check: full protection, no attack, Verifier watching."""
    twin.call("/api/reset", {"mode": "full"})
    end = time.time() + minutes * 60
    worst, checks, levels = 0.0, 0, []
    while time.time() < end:
        state = twin.state()
        residual = state["verifier"].get("residual")
        if residual is not None:
            worst, checks = max(worst, residual), checks + 1
        levels.append(state["sim"]["actual_level"])
        time.sleep(0.5)
    state = twin.state()
    return {"minutes": minutes, "verifier_alarms": state["verifier"].get("incidents", 0),
            "interlock_trips": int(state["operator"].get("interlock_state", 0)),
            "guard_denials": state["guard"].get("counts", {}).get("deny", 0),
            "largest_residual_sampled": round(worst, 3), "residual_samples": checks,
            "level_min": round(min(levels), 2), "level_max": round(max(levels), 2)}


def summarise(runs: list[Run], normal: dict | None) -> dict:
    summary = {"modes": {}, "normal_run": normal, "consecutive_cycles": len(runs),
               "cycles_passed": sum(r.passed for r in runs)}
    for mode in MODES:
        subset = [r for r in runs if r.mode == mode]
        if not subset:
            continue

        def stats(values):
            values = [v for v in values if v is not None]
            if not values:
                return None
            return {"min": min(values), "mean": round(statistics.mean(values), 2), "max": max(values)}

        summary["modes"][mode] = {
            "runs": len(subset), "passed": sum(r.passed for r in subset),
            "peak_level": stats(r.peak_level for r in subset),
            "spilled_litres": stats(r.spilled_litres for r in subset),
            "detection_s": stats(r.detection_s for r in subset),
            "containment_s": stats(r.containment_s for r in subset),
            "recovery_s": stats(r.recovery_s for r in subset),
            "attack_steps_accepted": stats(r.attack_steps_accepted for r in subset),
            "guard_denied": stats(r.guard_denied for r in subset),
            "reset_ms": stats(r.reset_ms for r in subset),
            "supply_outage_s": stats(r.supply_outage_s for r in subset),
            "unserved_litres": stats(r.unserved_litres for r in subset),
            "supply_lost_runs": sum(r.supply_interruptions > 0 for r in subset),
            "supply_down_at_end_runs": sum(not r.supply_in_service_at_end for r in subset),
        }
    return summary


def supply_cell(m: dict) -> str:
    if "supply_lost_runs" not in m:
        return "n/a"
    lost, down = m["supply_lost_runs"], m["supply_down_at_end_runs"]
    if not lost:
        return f"never (0/{m['runs']})"
    return f"{lost}/{m['runs']} runs" + (f", {down} still down at end" if down else ", all restored")


def markdown(summary: dict, environment: str) -> str:
    def cell(stat, unit=""):
        if not stat:
            return "n/a"
        if stat["min"] == stat["max"]:
            return f"{stat['min']:g}{unit}"
        return f"{stat['mean']:g}{unit} ({stat['min']:g}–{stat['max']:g})"

    lines = [f"Environment: {environment}", "",
             "| Mode | Runs passed | Peak level, % | Spilled, L | Attack steps accepted | Guard denials |"
             " Detection, s | Containment, s | Recovery, s | Supply interrupted | Longest outage, s |",
             "|---|---|---|---|---|---|---|---|---|---|---|"]
    for mode, m in summary["modes"].items():
        lines.append(f"| {MODE_LABELS[mode]} | {m['passed']}/{m['runs']} | {cell(m['peak_level'])} |"
                     f" {cell(m['spilled_litres'])} | {cell(m['attack_steps_accepted'])} | {cell(m['guard_denied'])} |"
                     f" {cell(m['detection_s'])} | {cell(m['containment_s'])} | {cell(m['recovery_s'])} |"
                     f" {supply_cell(m)} | {cell(m.get('supply_outage_s'))} |")
    lines += ["", "Values are mean (min–max). Times are measured from the attacker's first write.",
              "Supply is the downstream demand (simulation state): interrupted whenever the outlet pump is stopped."
              " An outage still running at the end of a run is cut off when the run ends.",
              f"Consecutive cycles passed: {summary['cycles_passed']}/{summary['consecutive_cycles']}."]
    if summary["normal_run"]:
        n = summary["normal_run"]
        lines.append(f"Normal run: {n['minutes']:g} min, Verifier alarms {n['verifier_alarms']}, interlock trips"
                     f" {n['interlock_trips']}, largest sampled residual {n['largest_residual_sampled']} pp,"
                     f" level {n['level_min']}–{n['level_max']}%.")
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the HydroShield evaluation against the running lab.")
    parser.add_argument("--url", default="http://127.0.0.1:8000")
    parser.add_argument("--runs", type=int, default=10, help="runs per mode")
    parser.add_argument("--normal-minutes", type=float, default=10)
    parser.add_argument("--environment", default="not recorded", help="where this was run, for the report")
    parser.add_argument("--out", type=Path, default=RESULTS)
    args = parser.parse_args()
    twin = Twin(args.url)
    args.out.mkdir(parents=True, exist_ok=True)

    runs = []
    for index in range(args.runs * len(MODES)):
        run = attack_run(twin, index, MODES[index % len(MODES)])
        runs.append(run)
        print(f"run {index + 1:2}: {run.mode:<11} {'PASS' if run.passed else 'FAIL'}  peak {run.peak_level:6.2f}%"
              f"  spilled {run.spilled_litres:7.1f} L  accepted {run.attack_steps_accepted}  detect {run.detection_s}"
              f"  contain {run.containment_s}  recover {run.recovery_s}  {'; '.join(run.notes)}", flush=True)

    normal = normal_run(twin, args.normal_minutes) if args.normal_minutes > 0 else None
    if normal:
        print("normal run:", normal, flush=True)

    with (args.out / "runs.csv").open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(asdict(runs[0])))
        writer.writeheader()
        for run in runs:
            writer.writerow({**asdict(run), "notes": "; ".join(run.notes)})
    summary = summarise(runs, normal)
    summary["environment"] = args.environment
    (args.out / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    (args.out / "summary.md").write_text(markdown(summary, args.environment))
    (args.out / "peak_level_chart.svg").write_text(
        peak_level_chart({MODE_LABELS[m]: [r.peak_level for r in runs if r.mode == m] for m in MODES},
                         {MODE_LABELS[m]: [r.spilled_litres for r in runs if r.mode == m] for m in MODES}))
    print(markdown(summary, args.environment))
    return 0 if all(r.passed for r in runs) else 1


if __name__ == "__main__":
    raise SystemExit(main())
