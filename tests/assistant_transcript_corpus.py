"""Synthetic conversations for scope changes and neighboring administrative intents."""

import sqlite3
from contextlib import closing
from dataclasses import dataclass
from datetime import date

from tests.assistant_acceptance_corpus import ADMIN, STAFF, create_database

TODAY = date(2026, 12, 5)


@dataclass(frozen=True)
class Fact:
    dataset: str
    columns: tuple[str | None, ...]
    rows: tuple[tuple, ...]
    filters: tuple[tuple[str, object], ...] = ()
    unit: str | None = None


@dataclass(frozen=True)
class Turn:
    question: str
    transition: str
    plan: dict | None
    fact: Fact | None = None
    missing_field: str | None = None


def equals(field, value):
    return {"field": field, "op": "eq", "value": value}


def read(dataset, **selection):
    return {"queries": [{"dataset": dataset, **selection}]}


COUNT = [{"op": "count", "as": "records"}]
TRANSCRIPTS = {
    "account-scope-and-topic-switch": (
        Turn(
            "列出系统管理员的显示姓名。",
            "new",
            read("system_users", select=["displayName"], filters=[equals("role", "admin")]),
            Fact("system_users", ("displayName",), (("示例系统管理员",),), (("role", "admin"),)),
        ),
        Turn(
            "只查启用的，姓名也带上。",
            "refine",
            read("system_users", select=["displayName"], filters=[equals("active", True)]),
            Fact("system_users", ("displayName",), (("示例系统管理员",),), (("role", "admin"), ("active", True))),
        ),
        Turn(
            "换个问题，按模块统计反馈有几条？",
            "new",
            None,  # The local route must work even after the UI attached a result-page reference.
            Fact("feedback", ("module", None), (("help", 1), ("reports", 2))),
        ),
        Turn(
            "只查模块代码 reports 的反馈，有几条？",
            "refine",
            read("feedback", filters=[equals("module", "reports")], metrics=COUNT),
            Fact("feedback", (None,), ((2,),), (("module", "reports"),)),
        ),
    ),
    "clarify-comments-or-affected-accounts": (
        Turn(
            "站内第 1 号反馈现在有多少？",
            "new",
            None,
            missing_field="metric",
        ),
        Turn(
            "留言条数。",
            "clarify",
            None,
            Fact("feedback_comments", (None,), ((2,),), (("feedback.number", 1),)),
        ),
        Turn(
            "换个问题，站内第 1 号反馈有多少人点了我也遇到？",
            "new",
            read("feedback_encounters", filters=[equals("feedback.number", 1)], select=["count"]),
            Fact("feedback_encounters", (None,), ((3,),), (("feedback.number", 1),), "人"),
        ),
        Turn(
            "另外问一个问题，站内一共收到多少条反馈？",
            "new",
            read("feedback", metrics=COUNT),
            Fact("feedback", (None,), ((3,),)),
        ),
    ),
}


def create_transcript_database(path):
    create_database(path)
    day = TODAY.isoformat()
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.execute("UPDATE users SET display_name = '示例系统管理员' WHERE id = ?", (ADMIN["id"],))
        conn.executemany(
            """INSERT INTO feedback_comments (
                id, feedback_id, body, author, source, created_at, updated_at, visible
            ) VALUES (?, ?, '', '示例账号', 'local', ?, ?, ?)""",
            [(f"comment-{n}", "feedback-1", day, day, visible) for n, visible in enumerate((1, 1, 0))],
        )
        conn.executemany(
            "INSERT INTO feedback_encounters (feedback_id, actor_id, created_at) VALUES (?, ?, ?)",
            [
                ("feedback-1", ADMIN["id"], day),
                ("feedback-1", STAFF["id"], day),
                ("feedback-1", "disabled", day),
                ("feedback-2", STAFF["id"], day),
            ],
        )
