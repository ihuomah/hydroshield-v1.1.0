"""Run the HydroShield digital twin (HMI): python -m hmi, then open the printed address."""

import logging

import uvicorn

from common import config
from hmi.server import create_app


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s hmi: %(message)s")
    logging.getLogger("pymodbus").setLevel(logging.CRITICAL)
    host, port = config.address("HMI_WEB")
    uvicorn.run(create_app(), host=host, port=port, log_level="warning", timeout_graceful_shutdown=1)


if __name__ == "__main__":
    main()
