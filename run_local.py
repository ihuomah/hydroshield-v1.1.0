"""Run HydroShield without Docker, on loopback addresses (127.0.0.x).

    python run_local.py

This is the local fallback. Every service runs as its
own process with its own address, and all traffic is still real Modbus TCP,
but loopback is not isolation: any program on this computer can reach any
127.0.0.x address. Use Docker for network isolation and isolation testing.
"""

import os
import subprocess
import sys
import time

from common import config

SERVICES = [
    ("plant", ["-m", "plant"]),
    ("guard", ["-m", "guard"]),
    ("verifier", ["-m", "verifier"]),
    ("attacker", ["-m", "attack", "--serve"]),
    ("hmi", ["-m", "hmi"]),
]


def start_all(extra_env: dict | None = None) -> list[subprocess.Popen]:
    env = {**os.environ, "PYTHONUNBUFFERED": "1", "PYTHONIOENCODING": "utf-8", **(extra_env or {})}
    processes = []
    for _, args in SERVICES:
        processes.append(subprocess.Popen([sys.executable, *args], env=env))
        time.sleep(0.3)
    return processes


def stop_all(processes: list[subprocess.Popen]) -> None:
    for process in processes:
        if process.poll() is None:
            process.terminate()
    for process in processes:
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()


def main() -> int:
    processes = start_all()
    host, port = config.address("HMI_WEB")
    print(f"\nHydroShield (loopback fallback) is starting. Open http://{host}:{port}\n"
          "Press Ctrl+C to stop everything.\n", flush=True)
    try:
        while all(process.poll() is None for process in processes):
            time.sleep(0.5)
        print("A service stopped unexpectedly; shutting down the rest.", flush=True)
        return 1
    except KeyboardInterrupt:
        return 0
    finally:
        stop_all(processes)


if __name__ == "__main__":
    raise SystemExit(main())
