"""Network isolation check for the running Docker lab.

Run inside each container, for example:
    docker compose exec -T attacker python -m evaluation.isolation_check attacker

It tries a TCP connection to every real HydroShield service port and compares
the result with what that role should be able to reach. Exit code 1 on any
mismatch.
"""

import socket
import sys

TARGETS = {
    "guard front (Modbus)": ("172.20.0.10", 502),
    "attacker trigger": ("172.20.0.66", 7066),
    "twin web, control side": ("172.20.0.20", 8000),
    "PLC control interface": ("172.21.0.30", 502),
    "PLC safety interface": ("172.22.0.30", 502),
    "flow meters": ("172.22.0.30", 5020),
    "simulator display": ("172.23.0.30", 7000),
    "guard ops": ("172.24.0.10", 7001),
    "verifier ops": ("172.25.0.40", 7002),
    "twin web, browser side": ("172.26.0.20", 8000),
    "internet (1.1.1.1:443)": ("1.1.1.1", 443),
}

EXPECTED_REACHABLE = {
    "attacker": {"guard front (Modbus)", "attacker trigger"},
    "guard": {"guard front (Modbus)", "attacker trigger", "PLC control interface", "guard ops"},
    "verifier": {"PLC safety interface", "flow meters", "verifier ops"},
    "plant": {"PLC control interface", "PLC safety interface", "flow meters", "simulator display"},
    "hmi": {"guard front (Modbus)", "attacker trigger", "simulator display", "guard ops", "verifier ops",
            "twin web, browser side"},
}
# The HMI alone sits on the non-internal browser network, so its internet reach depends on the host.
NOT_JUDGED = {"hmi": {"internet (1.1.1.1:443)"}}

TIMEOUT_S = 1.5


def reachable(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=TIMEOUT_S):
            return True
    except OSError:
        return False


def main(role: str) -> int:
    failures = 0
    print(f"Reachability from: {role}\n")
    for name, (host, port) in TARGETS.items():
        actual = reachable(host, port)
        if name in NOT_JUDGED.get(role, set()):
            print(f"INFO  {name:<24} {host}:{port:<6} {'reachable' if actual else 'blocked':<10} (not judged)")
            continue
        expected = name in EXPECTED_REACHABLE[role]
        ok = actual == expected
        failures += not ok
        print(f"{'PASS' if ok else 'FAIL'}  {name:<24} {host}:{port:<6} {'reachable' if actual else 'blocked':<10}"
              f" (expected {'reachable' if expected else 'blocked'})")
    print(f"\nResult: {'ALL PASS' if failures == 0 else f'{failures} FAILURE(S)'}")
    return 1 if failures else 0


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in EXPECTED_REACHABLE:
        sys.exit(f"usage: python -m evaluation.isolation_check {{{','.join(EXPECTED_REACHABLE)}}}")
    sys.exit(main(sys.argv[1]))
