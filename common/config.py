"""Network addresses for every HydroShield service.

Each address comes from an environment variable so the same code runs in
Docker (fixed addresses on isolated networks, set in docker-compose.yml)
and in the loopback fallback (127.0.0.x addresses, set by run_local.py).
"""

import os

DEFAULTS = {
    "GUARD_FRONT": "127.0.0.10:1502",     # Guard, control-network side
    "GUARD_OPS": "127.0.0.10:7001",       # Guard audit stream and mode, HMI only
    "HMI_SOURCE": "127.0.0.20",           # source address of operator traffic
    "HMI_WEB": "127.0.0.1:8000",          # browser-facing twin
    "PLC_CONTROL": "127.0.0.30:1502",     # PLC control interface (plant network)
    "PLC_SAFETY": "127.0.0.32:1502",      # PLC safety interface (safety network)
    "FLOW_METERS": "127.0.0.32:1503",     # flow meters (safety network)
    "SIM_DISPLAY": "127.0.0.30:7000",     # simulator display channel, HMI only
    "VERIFIER_SOURCE": "127.0.0.40",
    "VERIFIER_OPS": "127.0.0.40:7002",    # Verifier status and arming, HMI only
    "ATTACKER_SOURCE": "127.0.0.66",
    "ATTACKER_TRIGGER": "127.0.0.66:7066",  # demo harness: launch the attack script
}


def address(name: str) -> tuple[str, int]:
    """Return (host, port) for a service, from HS_<NAME> or the loopback default."""
    host, _, port = os.getenv(f"HS_{name}", DEFAULTS[name]).rpartition(":")
    return host, int(port)


def host(name: str) -> str:
    """Return a bare address (no port), from HS_<NAME> or the loopback default."""
    return os.getenv(f"HS_{name}", DEFAULTS[name])
