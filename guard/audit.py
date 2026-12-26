"""Guard's SQLite audit log: one row per policy decision."""

import sqlite3
import time
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS decisions (
    id INTEGER PRIMARY KEY,
    time REAL NOT NULL,
    session INTEGER NOT NULL,
    mode TEXT NOT NULL,
    source TEXT NOT NULL,
    function_code INTEGER NOT NULL,
    address INTEGER,
    count INTEGER,
    request_values TEXT,
    decision TEXT NOT NULL,        -- allow / deny / would_deny
    rule INTEGER,
    exception_code INTEGER,
    technique TEXT,
    reason TEXT NOT NULL
)
"""


class AuditLog:
    def __init__(self, path: str | Path):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute(SCHEMA)
        self._db.commit()
        self.session = (self._db.execute("SELECT MAX(session) FROM decisions").fetchone()[0] or 0) + 1

    def new_session(self) -> int:
        self.session += 1
        return self.session

    def record(self, entry: dict) -> dict:
        """Store a decision and return it with its id, time and session."""
        entry = {"time": time.time(), "session": self.session, **entry}
        cursor = self._db.execute(
            "INSERT INTO decisions (time, session, mode, source, function_code, address, count, request_values,"
            " decision, rule, exception_code, technique, reason)"
            " VALUES (:time, :session, :mode, :source, :function_code, :address, :count, :request_values,"
            " :decision, :rule, :exception_code, :technique, :reason)",
            entry,
        )
        self._db.commit()
        return {"id": cursor.lastrowid, **entry}

    def close(self) -> None:
        self._db.close()
