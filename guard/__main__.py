"""Run HydroShield Guard: the Modbus policy proxy between the control and plant networks.

Start it with:  python -m guard
"""

import asyncio
import logging
import os

from common import config
from common.jsonlines import JsonLineServer
from common.runtime import run_service
from guard.audit import AuditLog
from guard.policy import Policy
from guard.proxy import ENFORCE, Guard

log = logging.getLogger("guard")


async def main(stop: asyncio.Event) -> None:
    audit = AuditLog(os.getenv("HS_GUARD_AUDIT", "evaluation/results/guard_audit.db"))
    guard = Guard(Policy(), audit, config.address("PLC_CONTROL"), os.getenv("HS_GUARD_MODE", ENFORCE),
                  publish=lambda message: ops.publish(message))

    def status() -> dict:
        return {"type": "guard_status", "mode": guard.mode, "session": audit.session, "counts": guard.counts}

    async def handle_command(command: dict) -> dict:
        if command.get("cmd") == "mode":
            guard.set_mode(command.get("mode"))
        elif command.get("cmd") == "reset":
            guard.new_session()
        else:
            return {"ok": False, "error": "unknown command"}
        ops.publish(status())
        return {"ok": True, "mode": guard.mode, "session": audit.session}

    ops = JsonLineServer(handle_command, greeting=lambda: [status()])
    front = await asyncio.start_server(guard.handle_client, *config.address("GUARD_FRONT"))
    await ops.start(*config.address("GUARD_OPS"))
    log.info("running: front %s -> PLC %s, ops %s, mode %s", config.address("GUARD_FRONT"),
             config.address("PLC_CONTROL"), config.address("GUARD_OPS"), guard.mode)
    try:
        await stop.wait()
    finally:
        front.close()
        await ops.close()
        guard.close()
        audit.close()


if __name__ == "__main__":
    run_service("guard", main)
