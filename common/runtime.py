"""Process lifecycle shared by every service: run until SIGTERM or Ctrl+C."""

import asyncio
import logging
import signal
from collections.abc import Awaitable, Callable


def install_stop_handlers(stop: asyncio.Event) -> None:
    """Set `stop` on SIGTERM/SIGINT. Docker sends SIGTERM; Windows only has Ctrl+C."""
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop.set)
        except (NotImplementedError, AttributeError):
            pass    # Windows: Ctrl+C arrives as KeyboardInterrupt instead


def run_service(name: str, main: Callable[[asyncio.Event], Awaitable[None]]) -> None:
    """Run `main(stop)` and exit cleanly when asked to stop."""
    logging.basicConfig(level=logging.INFO, format=f"%(asctime)s {name}: %(message)s")
    logging.getLogger("pymodbus").setLevel(logging.CRITICAL)

    async def wrapper() -> None:
        stop = asyncio.Event()
        install_stop_handlers(stop)
        await main(stop)

    try:
        asyncio.run(wrapper())
    except KeyboardInterrupt:
        pass
    logging.getLogger(name).info("stopped cleanly")
