"""Run the HydroShield attack from the attacker's machine.

    python -m attack            show the target, wait for Enter, attack
    python -m attack --yes      attack immediately
    python -m attack --serve    wait for launch requests from the twin's "Attack" button

The target is Guard's control-network address, the only route to the PLC.
"""

import argparse
import asyncio
import logging
import time
from dataclasses import asdict

from attack.attack import Console, StepResult, TargetRefused, check_lab_target, run_attack
from common import config
from common.jsonlines import JsonLineServer
from common.runtime import install_stop_handlers


def target() -> tuple[str, int, str]:
    host, port = config.address("GUARD_FRONT")
    return host, port, config.host("ATTACKER_SOURCE")


async def interactive(confirm: bool) -> int:
    host, port, source = target()
    try:
        check_lab_target(host)
    except TargetRefused as refused:
        print(f"REFUSED: {refused}")
        return 2
    console = Console()
    console.headline("HYDROSHIELD")
    console.say("Simulated attack on a lab water plant. Lab use only.\n")
    if confirm:
        await asyncio.to_thread(input, f"Press Enter to attack {host}:{port} ...")
    await run_attack(host, port, source, console)
    return 0


async def serve() -> int:
    """Demo harness: the twin asks this process to run exactly the same attack."""
    host, port, source = target()
    check_lab_target(host)
    running: asyncio.Task | None = None
    console = Console()
    stop = asyncio.Event()
    install_stop_handlers(stop)

    def publish_step(result: StepResult) -> None:
        trigger.publish({"type": "attack_step", **asdict(result)})

    async def launch() -> None:
        trigger.publish({"type": "attack_started", "time": time.time()})
        try:
            await run_attack(host, port, source, console, publish_step)
        except (ConnectionError, OSError) as error:
            console.say(f"Attack failed: {error}")
        finally:
            trigger.publish({"type": "attack_finished", "time": time.time()})

    async def handle_command(command: dict) -> dict:
        nonlocal running
        if command.get("cmd") == "launch":
            if running and not running.done():
                return {"ok": False, "error": "attack already running"}
            running = asyncio.create_task(launch())
            return {"ok": True}
        if command.get("cmd") == "abort":
            if running and not running.done():
                running.cancel()
                console.say("Attack aborted by demo reset.\n")
            return {"ok": True}
        return {"ok": False, "error": "unknown command"}

    trigger = JsonLineServer(handle_command)
    await trigger.start(*config.address("ATTACKER_TRIGGER"))
    console.say(f"Attacker ready. Target {host}:{port}. Waiting for launch requests.")
    await stop.wait()
    await trigger.close()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="HydroShield lab attack (Modbus TCP).")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--yes", action="store_true", help="attack without waiting for Enter")
    group.add_argument("--serve", action="store_true", help="wait for launch requests from the twin")
    args = parser.parse_args()
    logging.getLogger("pymodbus").setLevel(logging.CRITICAL)
    try:
        return asyncio.run(serve() if args.serve else interactive(confirm=not args.yes))
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
