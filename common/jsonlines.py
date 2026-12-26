"""Newline-delimited JSON over TCP: the out-of-band display and ops links.

These links carry telemetry from the simulator, Guard and Verifier to the
HMI, plus a few harness commands (mode, reset). Each one runs on its own
two-member Docker network (service + HMI), so no defender can reach the
simulator's ground truth and the attacker can reach none of them.
"""

import asyncio
import contextlib
import itertools
import json
import logging
from collections.abc import Awaitable, Callable

log = logging.getLogger(__name__)

Message = dict
CommandHandler = Callable[[Message], Awaitable[Message]]

QUEUE_LIMIT = 500


def encode(message: Message) -> bytes:
    return json.dumps(message, separators=(",", ":")).encode() + b"\n"


class JsonLineServer:
    """Publishes messages to every connected client and answers their commands."""

    def __init__(self, handle_command: CommandHandler | None = None,
                 greeting: Callable[[], list[Message]] | None = None):
        self._handle_command = handle_command
        self._greeting = greeting
        self._queues: set[asyncio.Queue] = set()
        self._server: asyncio.Server | None = None

    async def start(self, host: str, port: int) -> None:
        self._server = await asyncio.start_server(self._serve_client, host, port)

    async def close(self) -> None:
        if self._server:
            self._server.close()
            for queue in self._queues:
                queue.put_nowait(None)
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self._server.wait_closed(), 1.0)

    def publish(self, message: Message) -> None:
        for queue in self._queues:
            if queue.qsize() < QUEUE_LIMIT:
                queue.put_nowait(message)

    async def _serve_client(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        queue: asyncio.Queue = asyncio.Queue()
        for message in self._greeting() if self._greeting else []:
            queue.put_nowait(message)
        self._queues.add(queue)
        sender = asyncio.create_task(self._send_loop(queue, writer))
        try:
            while line := await reader.readline():
                await self._answer(line, queue)
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            self._queues.discard(queue)
            sender.cancel()
            writer.close()

    async def _answer(self, line: bytes, queue: asyncio.Queue) -> None:
        try:
            command = json.loads(line)
            reply = await self._handle_command(command) if self._handle_command else {"ok": False}
        except Exception as error:     # a bad command must never stop the service
            command, reply = {}, {"ok": False, "error": str(error)}
        queue.put_nowait({"type": "reply", "id": command.get("id"), **reply})

    @staticmethod
    async def _send_loop(queue: asyncio.Queue, writer: asyncio.StreamWriter) -> None:
        with contextlib.suppress(ConnectionError, asyncio.CancelledError):
            while (message := await queue.get()) is not None:
                writer.write(encode(message))
                await writer.drain()
        writer.close()


class JsonLineClient:
    """Keeps a connection to a JsonLineServer open, reconnecting when it drops."""

    def __init__(self, name: str, host: str, port: int, on_message: Callable[[Message], None],
                 on_connection: Callable[[bool], None] | None = None):
        self.name = name
        self.connected = False
        self._address = (host, port)
        self._on_message = on_message
        self._on_connection = on_connection or (lambda _: None)
        self._writer: asyncio.StreamWriter | None = None
        self._pending: dict[int, asyncio.Future] = {}
        self._ids = itertools.count(1)

    async def run(self, stop: asyncio.Event) -> None:
        while not stop.is_set():
            try:
                reader, self._writer = await asyncio.wait_for(asyncio.open_connection(*self._address), 2.0)
            except (OSError, asyncio.TimeoutError):
                await asyncio.sleep(0.5)
                continue
            self._set_connected(True)
            try:
                while line := await reader.readline():
                    self._dispatch(json.loads(line))
            except (ConnectionError, ValueError):
                pass
            finally:
                self._writer.close()
                self._writer = None
                self._set_connected(False)
                for future in self._pending.values():
                    future.cancel()
                self._pending.clear()
            await asyncio.sleep(0.2)

    async def command(self, command: Message, timeout: float = 2.0) -> Message:
        """Send a command and wait for its reply. Raises ConnectionError if the link is down."""
        if self._writer is None:
            raise ConnectionError(f"{self.name} link is down")
        command_id = next(self._ids)
        future = asyncio.get_running_loop().create_future()
        self._pending[command_id] = future
        try:
            self._writer.write(encode({**command, "id": command_id}))
            await self._writer.drain()
            return await asyncio.wait_for(future, timeout)
        except (asyncio.TimeoutError, asyncio.CancelledError) as error:
            raise ConnectionError(f"{self.name} did not answer") from error
        finally:
            self._pending.pop(command_id, None)

    def _dispatch(self, message: Message) -> None:
        if message.get("type") == "reply":
            future = self._pending.get(message.get("id"))
            if future and not future.done():
                future.set_result(message)
            return
        self._on_message(message)

    def _set_connected(self, connected: bool) -> None:
        self.connected = connected
        log.info("%s link %s", self.name, "up" if connected else "down")
        self._on_connection(connected)
