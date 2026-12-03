import sqlite3
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.inspection_deadlines import inspection_plan
from server_app.domains.assistant_query.paging import PageExpired
from server_app.domains.assistant_query.query import query_page
from server_app.domains.assistant_query.settings import save
from tests.assistant_acceptance_corpus import ADMIN, STAFF, create_database

TODAY = date(2026, 12, 3)


class InspectionDeadlineTests(unittest.TestCase):
    def setUp(self):
        self.db = Path(self.enterContext(TemporaryDirectory())) / "test.sqlite"
        create_database(self.db)
        self.conn = self.enterContext(closing(sqlite3.connect(self.db)))
        self.conn.row_factory = sqlite3.Row
        with self.conn:
            self.conn.execute("delete from animal_inspection_findings")

            def populate(key, due, state="pending_recheck", room="room-A", inspection="inspection"):
                self.conn.execute(
                    """insert into animal_inspection_findings
                    (id,inspection_id,room_id,module_code,node_code,severity,status,recheck_due_at,responsible_name,action_note,updated_at,payload)
                    values (?,?,?,'m',?,1,?,?,'私人姓名','私人处置说明','2026-12-01','{}')""",
                    (key, inspection, room, key, state, due),
                )

            for i in range(43):
                populate(f"next-{i:02}", "2026-12-04")
            populate("past", "2026-12-02")
            populate("bad", "2026-02-31")
            populate("blank", "")
            populate("closed-earlier", "2026-12-03", "resolved")
            cols = self.conn.execute("pragma table_info(animal_inspections)").fetchall()
            row = dict(self.conn.execute("select * from animal_inspections where id='inspection'").fetchone())
            row.update(id="private-inspection", room_id="room-B", created_by=ADMIN["id"])
            # Do not reuse the caller's room, even though the restricted account can read the first inspection.
            self.conn.execute(
                "insert into animal_inspections ("
                + ",".join(c["name"] for c in cols)
                + ") values ("
                + ",".join("?" for _ in cols)
                + ")",
                [row[c["name"]] for c in cols],
            )
            populate("unseen", "2026-12-03", room="room-B", inspection="private-inspection")
            version = self.conn.execute("select updated_at from assistant_settings where id='default'").fetchone()
            save(
                self.conn,
                ADMIN,
                {
                    "enabled": True,
                    "allowedUserIds": [],
                    "allowAllData": False,
                    "accessMode": "all_users",
                    "expectedUpdatedAt": version[0] if version else None,
                },
            )
        self.enterContext(patch.object(conversation, "business_today", return_value=TODAY))
        self.enterContext(
            patch.object(
                conversation, "_call_model", side_effect=AssertionError("recheck deadline is locally verifiable")
            )
        )

    def ask(self, question, actor=STAFF, **extra):
        return conversation.ask(actor, {"question": question, **extra}, database_path=self.db)

    def test_next_tied_records_use_full_authorized_scope_and_stable_pages(self):
        q = "还没到复查日的巡检问题，最早的是哪一天，哪些记录也排在那天？"
        answer = self.ask(q)
        self.assertIn("2026-12-04，同日共 43 条", answer["answer"].split("。")[0])
        self.assertNotIn("私人", str(answer))
        self.assertNotIn("unseen", str(answer))
        self.assertEqual(answer["results"][0]["matchedCount"], 43)
        table = answer["results"][0]
        ids = [r["id"] for r in table["rows"]]
        offset = table["nextOffset"]
        while offset is not None:
            page = query_page(STAFF, {"token": table["page"]["token"], "offset": offset}, database_path=self.db)
            ids.extend(r["id"] for r in page["rows"])
            offset = page["nextOffset"]
        self.assertEqual(ids, [f"next-{i:02}" for i in range(43)])
        with self.assertRaises(PageExpired):
            query_page(ADMIN, {"token": table["page"]["token"], "offset": 20}, database_path=self.db)
        self.assertIn("43 条", self.ask("那总共几项？", dialogue=answer["dialogue"])["answer"])

    def test_explicit_buckets_have_correct_first_sentence_and_carry_prior_scope(self):
        first = self.ask("8103 房的待复查异常，后面最早该复查的是哪项？", ADMIN)
        self.assertIn("同日共 43 条", first["answer"].split("。")[0])
        for q, expected in [
            ("那没填日期的有哪些？", "共 2 条"),
            ("那已经过了复查日的有多少？", "逾期 1 条"),
            ("那未到复查期的有几条？", "共 43 条"),
        ]:
            with self.subTest(q=q):
                response = self.ask(q, ADMIN, dialogue=first["dialogue"])
                self.assertIn(expected, response["answer"].split("。")[0])
                self.assertNotIn("unseen", str(response))
        both = self.ask("巡检待复查有多少，下一波是哪几条？")
        self.assertIn("共 46 条", both["answer"].split("。")[0])
        self.assertIn("2026-12-04", both["answer"])
        self.assertIn("2 条未登记", both["answer"])
        scope = inspection_plan("预防级别为橙色的巡检异常即将到期的有几条？", TODAY)
        self.assertIsNone(scope)
