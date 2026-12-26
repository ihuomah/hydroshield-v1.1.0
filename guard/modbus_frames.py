"""Minimal Modbus TCP framing for Guard: read a frame, parse a request, build an exception.

Guard parses every request itself rather than trusting a library's view of
it, so the policy decides on exactly the bytes that would reach the PLC.
"""

import asyncio
import struct
from dataclasses import dataclass

MBAP = struct.Struct(">HHHB")       # transaction id, protocol id, length, unit id
MAX_LENGTH = 254                    # unit id + the largest PDU (253 bytes)

READ_HOLDING = 3
WRITE_SINGLE = 6
WRITE_MULTIPLE = 16
# Every standard function code that changes state in a device.
WRITE_FUNCTIONS = {5, 6, 15, 16, 22, 23}

# Exception codes (Modbus application protocol, section 7).
ILLEGAL_FUNCTION = 0x01
ILLEGAL_ADDRESS = 0x02
ILLEGAL_VALUE = 0x03
GATEWAY_TARGET_FAILED = 0x0B


class FrameError(Exception):
    """The bytes are not a well-formed Modbus TCP request."""


@dataclass(frozen=True)
class Request:
    transaction_id: int
    unit_id: int
    function_code: int
    address: int | None = None
    count: int | None = None
    values: tuple[int, ...] = ()
    raw: bytes = b""

    @property
    def is_write(self) -> bool:
        return self.function_code in WRITE_FUNCTIONS

    @property
    def registers(self) -> range:
        """The holding registers this request touches (empty if unknown)."""
        if self.address is None:
            return range(0)
        return range(self.address, self.address + (self.count or 1))


async def read_frame(reader: asyncio.StreamReader) -> bytes:
    """Read one complete Modbus TCP frame (MBAP header + PDU)."""
    header = await reader.readexactly(MBAP.size)
    _, protocol_id, length, _ = MBAP.unpack(header)
    if protocol_id != 0 or not 2 <= length <= MAX_LENGTH:
        raise FrameError(f"bad MBAP header (protocol {protocol_id}, length {length})")
    return header + await reader.readexactly(length - 1)


def parse_request(frame: bytes) -> Request:
    transaction_id, _, _, unit_id = MBAP.unpack_from(frame)
    pdu = frame[MBAP.size:]
    function_code = pdu[0]
    body = pdu[1:]
    base = dict(transaction_id=transaction_id, unit_id=unit_id, function_code=function_code, raw=frame)
    try:
        if function_code == READ_HOLDING:
            address, count = struct.unpack(">HH", body)
            return Request(**base, address=address, count=count)
        if function_code == WRITE_SINGLE:
            address, value = struct.unpack(">HH", body)
            return Request(**base, address=address, count=1, values=(value,))
        if function_code == WRITE_MULTIPLE:
            address, count, byte_count = struct.unpack_from(">HHB", body)
            if byte_count != 2 * count or len(body) != 5 + byte_count or not 1 <= count <= 123:
                raise FrameError("write-multiple length fields do not match")
            values = struct.unpack_from(f">{count}H", body, 5)
            return Request(**base, address=address, count=count, values=values)
        if function_code in WRITE_FUNCTIONS and len(body) >= 2:
            # Not permitted by policy, but record where it was aimed.
            return Request(**base, address=struct.unpack_from(">H", body)[0])
        return Request(**base)
    except struct.error as error:
        raise FrameError(f"truncated function {function_code} request") from error


def exception_response(request: Request, code: int) -> bytes:
    """A genuine Modbus exception: function code with the top bit set, then the code."""
    return MBAP.pack(request.transaction_id, 0, 3, request.unit_id) + bytes([request.function_code | 0x80, code])
