"""Summarise the Modbus TCP traffic in a packet capture (no Wireshark needed).

    python -m evaluation.pcap_summary docs/evidence/pcap/attack-full-protection-control.pcap

Reads classic libpcap files with Ethernet framing (what tcpdump -w writes on a
Docker bridge) and prints one line per Modbus request or response. Routine
polling reads can be hidden with --writes-only.
"""

import argparse
import ipaddress
import struct
from pathlib import Path

MODBUS_PORTS = {502}
FUNCTION_NAMES = {3: "read holding registers", 6: "write single register", 16: "write multiple registers"}
EXCEPTION_NAMES = {1: "illegal function", 2: "illegal data address", 3: "illegal data value"}


def packets(path: Path):
    data = path.read_bytes()
    magic = data[:4]
    endian = "<" if magic in (b"\xd4\xc3\xb2\xa1", b"\x4d\x3c\xb2\xa1") else ">"
    nanoseconds = magic in (b"\x4d\x3c\xb2\xa1", b"\xa1\xb2\x3c\x4d")
    offset = 24
    while offset + 16 <= len(data):
        seconds, fraction, captured, _ = struct.unpack_from(endian + "IIII", data, offset)
        offset += 16
        yield seconds + fraction / (1e9 if nanoseconds else 1e6), data[offset: offset + captured]
        offset += captured


def modbus_segments(frame: bytes):
    """Yield (src, dst, sport, dport, payload) for TCP segments with a payload on port 502."""
    if len(frame) < 34 or frame[12:14] != b"\x08\x00":
        return
    ip = frame[14:]
    header_length = (ip[0] & 0x0F) * 4
    if ip[9] != 6:
        return
    src, dst = ipaddress.ip_address(ip[12:16]), ipaddress.ip_address(ip[16:20])
    tcp = ip[header_length:]
    sport, dport = struct.unpack_from(">HH", tcp)
    payload = tcp[(tcp[12] >> 4) * 4:]
    total = struct.unpack_from(">H", ip, 2)[0]
    payload = payload[: max(0, total - header_length - (tcp[12] >> 4) * 4)]
    if payload and (sport in MODBUS_PORTS or dport in MODBUS_PORTS):
        yield str(src), str(dst), sport, dport, payload


def describe(payload: bytes, is_request: bool) -> str:
    if len(payload) < 8:
        return "truncated frame"
    transaction, _, _, unit = struct.unpack_from(">HHHB", payload)
    function = payload[7]
    body = payload[8:]
    if function & 0x80:
        code = body[0] if body else 0
        return f"tx {transaction}: EXCEPTION {code:02d} ({EXCEPTION_NAMES.get(code, '?')}) to function {function & 0x7F}"
    name = FUNCTION_NAMES.get(function, f"function {function}")
    if function == 3 and is_request and len(body) >= 4:
        address, count = struct.unpack_from(">HH", body)
        return f"tx {transaction}: {name} HR{address} x{count}"
    if function == 3 and len(body) >= 1:
        values = struct.unpack_from(f">{body[0] // 2}H", body, 1)
        return f"tx {transaction}: {name} -> {list(values)}"
    if function == 6 and len(body) >= 4:
        address, value = struct.unpack_from(">HH", body)
        return f"tx {transaction}: {name} HR{address} = {value}"
    if function == 16 and len(body) >= 4:
        address, count = struct.unpack_from(">HH", body)
        values = list(struct.unpack_from(f">{count}H", body, 5)) if is_request and len(body) >= 5 + 2 * count else ""
        return f"tx {transaction}: {name} HR{address} x{count} {values}".rstrip()
    return f"tx {transaction}: {name}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("pcap", type=Path)
    parser.add_argument("--writes-only", action="store_true", help="hide read requests and their responses")
    args = parser.parse_args()
    start = None
    for timestamp, frame in packets(args.pcap):
        for src, dst, sport, dport, payload in modbus_segments(frame):
            is_request = dport in MODBUS_PORTS
            function = payload[7] if len(payload) > 7 else 0
            if args.writes_only and function == 3:
                continue
            start = start if start is not None else timestamp
            arrow = "->" if is_request else "<-"
            peer = f"{src} {arrow} {dst}" if is_request else f"{dst} {arrow} {src}"
            print(f"{timestamp - start:8.3f}s  {peer:<32} {'request ' if is_request else 'response'}  "
                  f"{describe(payload, is_request)}")


if __name__ == "__main__":
    main()
