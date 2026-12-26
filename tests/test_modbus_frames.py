"""Tests for guard/modbus_frames.py: parsing requests and building exceptions."""

import asyncio
import struct

import pytest

from guard.modbus_frames import FrameError, exception_response, parse_request, read_frame


def frame(pdu: bytes, transaction: int = 7, unit: int = 1) -> bytes:
    return struct.pack(">HHHB", transaction, 0, len(pdu) + 1, unit) + pdu


def test_parse_read_holding_registers():
    request = parse_request(frame(struct.pack(">BHH", 3, 0, 11)))
    assert (request.function_code, request.address, request.count) == (3, 0, 11)
    assert not request.is_write


def test_parse_write_single_register():
    request = parse_request(frame(struct.pack(">BHH", 6, 1, 1)))
    assert request.is_write and request.registers == range(1, 2) and request.values == (1,)


def test_parse_write_multiple_registers():
    request = parse_request(frame(struct.pack(">BHHBHH", 16, 5, 2, 4, 1, 570)))
    assert request.registers == range(5, 7) and request.values == (1, 570)


def test_write_multiple_with_inconsistent_lengths_is_rejected():
    with pytest.raises(FrameError):
        parse_request(frame(struct.pack(">BHHBH", 16, 5, 2, 4, 1)))


def test_truncated_request_is_rejected():
    with pytest.raises(FrameError):
        parse_request(frame(bytes([6, 0, 1])))


def test_other_write_functions_record_their_target():
    request = parse_request(frame(struct.pack(">BHH", 5, 2, 0xFF00)))     # write single coil
    assert request.is_write and request.address == 2


def test_exception_response_is_a_genuine_modbus_exception():
    request = parse_request(frame(struct.pack(">BHH", 6, 1, 1), transaction=42, unit=3))
    response = exception_response(request, 1)
    assert response == struct.pack(">HHHBBB", 42, 0, 3, 3, 0x86, 1)


def test_read_frame_rejects_bad_headers():
    async def read(data: bytes) -> bytes:
        reader = asyncio.StreamReader()
        reader.feed_data(data)
        reader.feed_eof()
        return await read_frame(reader)

    good = frame(struct.pack(">BHH", 3, 0, 1))
    assert asyncio.run(read(good + b"extra")) == good
    with pytest.raises(FrameError):
        asyncio.run(read(struct.pack(">HHHB", 1, 99, 6, 1) + b"\x03\x00\x00\x00\x01"))   # protocol id 99
    with pytest.raises(FrameError):
        asyncio.run(read(struct.pack(">HHHB", 1, 0, 1000, 1)))                         # absurd length
