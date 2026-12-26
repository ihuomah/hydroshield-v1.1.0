"""Lab target validation and console encoding tests."""

import asyncio

import pytest

from attack.attack import TargetRefused, check_lab_target, run_attack
from attack.banner import big


@pytest.mark.parametrize("host", ["172.20.0.10", "127.0.0.10"])
def test_lab_targets_are_accepted(host):
    check_lab_target(host)


@pytest.mark.parametrize("host", ["8.8.8.8", "192.168.1.10", "10.0.0.5", "172.21.0.30", "172.20.1.10",
                                  "localhost", "plc.example.com", "::1"])
def test_everything_else_is_refused(host):
    with pytest.raises(TargetRefused):
        check_lab_target(host)


def test_run_attack_refuses_before_connecting():
    with pytest.raises(TargetRefused):
        asyncio.run(run_attack("192.168.1.10", 502))


def test_banner_is_five_rows_of_block_letters():
    rows = big("STEP 1").splitlines()
    assert len(rows) == 5 and "█" in rows[0]


def test_console_survives_a_cp1252_terminal(monkeypatch):
    import io
    import sys

    from attack.attack import Console

    raw = io.BytesIO()
    stream = io.TextIOWrapper(raw, encoding="cp1252")
    monkeypatch.setattr(sys, "stdout", stream)
    console = Console()
    console.headline("STEP 1")
    console.say("Rejected … █")
    stream.flush()
    text = raw.getvalue().decode("cp1252")
    assert console.block == "#"
    assert "#" in text and "Rejected" in text


def test_console_uses_block_letters_on_utf8(monkeypatch):
    import io
    import sys

    from attack.attack import Console

    stream = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
    monkeypatch.setattr(sys, "stdout", stream)
    assert Console().block == "█"
