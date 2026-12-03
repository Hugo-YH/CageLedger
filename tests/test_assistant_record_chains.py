import json
import sqlite3
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server_app.domains.assistant_query import conversation, query, settings
from server_app.domains.assistant_query.paging import PageExpired
from server_app.domains.assistant_query.record_chains import record_chain_answer
from tests.assistant_acceptance_corpus import ADMIN, STAFF, create_database


class RecordChainTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "chain.sqlite"
        create_database(self.db)

    def ask(self, question, *, actor=ADMIN, **opts):
        return record_chain_answer(actor, question, date(2026, 12, 3), database_path=self.db, **opts)

    def test_receipt_links_require_the_composite_key_and_exclude_sampling(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute(
                """INSERT INTO intake_batches(id,batch_no,status,updated_at,payload)
                            VALUES ('other','Z-81','received','2026-12-02',?)""",
                (json.dumps({"receipts": [{"id": "foreign", "actualReceiptDate": "2026-12-02"}]}),),
            )
            conn.execute("""INSERT INTO placement_tasks(id,source_batch_id,source_receipt_id,target_room_id,planned_move_in_date,status,payload)
                            VALUES('unlinked','received','foreign','room-A','2026-12-03','pending','{}')""")
            conn.execute("""INSERT INTO intake_batches(id,batch_no,status,updated_at,payload)
                            VALUES ('direct','D-99','received','2026-12-02','{"intakePurpose":"direct_sampling"}')""")
        result = self.ask("批号 R-11 都收了，哪些还没入房？")
        self.assertIn("待入房 2 项任务", result["answer"])
        self.assertIn("缺对应的接收明细 1 处", result["answer"])
        self.assertNotIn("D-99", str(result))
        self.assertNotIn("Z-81", str(result))
        self.assertCountEqual([r["recordId"] for r in result["results"][0]["rows"]], ["task-2", "task-3"])
        source = self.ask("只看缺关联的呢？", dialogue={"queryToken": result["_queryToken"]})
        self.assertTrue(source["_continues"])
        self.assertIn("unlinked", str(source["results"]))
        direct = self.ask("查批号 D-99 接收后的进房情况")
        self.assertIn("直接取材 1 批", direct["answer"])

    def test_reports_count_versions_separately_and_preserve_manual_batch_status(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for key, state in [("t1", "issued"), ("t2", "draft"), ("t3", "issued")]:
                conn.execute(
                    "INSERT INTO quarantine_tests(id,batch_id,payload,updated_at) VALUES(?,?,?,?)",
                    (key, "Q-43", json.dumps({"state": state, "method": "pcr"}), "2026-12-01"),
                )
            for n in (1, 2):
                conn.execute(
                    "INSERT INTO quarantine_reports(id,test_id,version,payload,updated_at) VALUES(?,?,?,?,?)",
                    (f"v{n}", "t1", n, json.dumps({"number": f"K-{n}", "issuedDate": "2026-12-03"}), "2026-12-03"),
                )
        result = self.ask("Q-43 这一批的检疫检测和报告进展如何")
        self.assertIn("已出报告 1 次检测", result["answer"])
        self.assertIn("待出报告 1 次检测", result["answer"])
        self.assertIn("报告版本 2 份", result["answer"])
        self.assertIn("整批未确认完成 1 批", result["answer"])
        self.assertIn("已出具状态缺正式报告 1 处", result["answer"])
        reports = next(r for r in result["results"] if r["dataset"] == "quarantine_reports")
        self.assertEqual(reports["targets"][1], {"view": "quarantine-reports", "reportId": "v2", "batchId": "Q-43"})
        unfocused = self.ask("这批检疫检测都出报告了吗")
        self.assertIn("检疫批号", unfocused["clarification"]["title"])

    def test_inspection_chain_preserves_recorded_actions_and_due_date(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("""INSERT INTO animal_inspection_finding_events(id,finding_id,event_type,note,actor_id,actor_name,at,payload)
                            VALUES('action','finding-1','action_updated','已登记复查安排','u','周乙','2026-12-01','{}')""")
        result = self.ask("finding-1 的巡检异常处置经过是什么")
        self.assertIn("待复查 1 项", result["answer"])
        self.assertIn("已登记复查安排", result["answer"])
        self.assertIn("2026-12-08", str(result["results"]))
        self.assertNotIn("finding-2", str(result))
        self.assertTrue(
            all(row["view"] == "animal-inspection-findings" for table in result["results"] for row in table["targets"])
        )
        self.assertIsNone(self.ask("那其他人员目录有多少条", dialogue={"queryToken": result["_queryToken"]}))
        self.assertIsNone(self.ask("这些异常什么时候处理的？"))

    def test_paged_paths_verify_actor_scope_and_count_the_entire_cohort(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.row_factory = sqlite3.Row
            settings.save(
                conn,
                ADMIN,
                {
                    "enabled": True,
                    "accessMode": "all_users",
                    "allowedUserIds": [],
                    "allowAllData": False,
                    "expectedUpdatedAt": None,
                },
            )
            for n in range(24):
                conn.execute(
                    """INSERT INTO placement_tasks(id,source_batch_id,source_receipt_id,target_room_id,planned_move_in_date,status,payload)
                                VALUES(?,'received','receipt-a','room-A','2026-12-03','pending','{}')""",
                    (f"item{n:02}",),
                )
            conn.execute("""INSERT INTO placement_tasks(id,source_batch_id,source_receipt_id,target_room_id,planned_move_in_date,status,payload)
                            VALUES('secret','received','receipt-b','room-B','2026-12-03','pending','{}')""")
        result = self.ask("R-11 收到的有哪些还没入房？", actor=STAFF)
        self.assertIn("待入房 26 项任务", result["answer"])
        self.assertNotIn("secret", str(result))
        table = result["results"][0]
        self.assertEqual(len(table["rows"]), 20)
        body = {"token": table["page"]["token"], "offset": 20}
        more = query.query_page(STAFF, body, database_path=self.db)
        self.assertEqual(len(more["rows"]), 6)
        self.assertNotIn("secret", str(more))
        with self.assertRaises(PageExpired):
            query.query_page(ADMIN, body, database_path=self.db)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE users SET room_ids='[]' WHERE id=?", (STAFF["id"],))
        with self.assertRaises(PermissionError):
            query.query_page(STAFF, body, database_path=self.db)
        with self.assertRaises(PermissionError):
            self.ask("还有哪些？", actor=STAFF, dialogue={"queryToken": result["_queryToken"]})

    def test_arrival_code_is_checked_inside_normal_ask_but_an_explicit_room_remains_scoped(self):
        with patch.object(conversation, "_call_model", side_effect=AssertionError("local evidence is sufficient")):
            question = "R-11 的动物收到了，还有哪些没入房？"
            result = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
            self.assertIn("待入房 2 项任务", result["answer"])
            next_turn = conversation.ask(
                ADMIN, {"question": "那缺关联的呢？", "dialogue": result["dialogue"]}, database_path=self.db
            )
            self.assertIn("receipt-b", next_turn["answer"])
            for wording in ("房号 R-11 的动物收到了，还有哪些没入房？", "X-39 收到了哪些没入房？"):
                reply = conversation.ask(ADMIN, {"question": wording}, database_path=self.db)
                self.assertIn("clarification", reply)
            self.assertNotIn("_queryToken", result)
            self.assertNotIn("_continues", result)

    def test_same_pending_view_has_distinct_assignment_states(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for key, status in (("mine-reserve", "reserved"), ("old-assignment", "assigned"), ("undated", "active")):
                conn.execute(
                    """INSERT INTO placement_tasks(id,source_batch_id,source_receipt_id,target_room_id,
                       planned_move_in_date,status,payload) VALUES(?,'received','receipt-a','room-A','2026-12-07',?,'{}')""",
                    (key, status),
                )
        pending = self.ask("R-11 收到的进驻任务里，待分配的有几项？")
        self.assertIn("2 项待分配的进驻任务", pending["answer"])
        self.assertIn("2 项任务的关联、状态或日期待核实", pending["answer"])
        self.assertCountEqual([row["recordId"] for row in pending["results"][0]["rows"]], ["task-2", "task-3"])
        reserve = self.ask("那已预留呢？", dialogue={"queryToken": pending["_queryToken"]})
        self.assertIn("1 项已预留的进驻任务", reserve["answer"])
        self.assertEqual([row["recordId"] for row in reserve["results"][0]["rows"]], ["mine-reserve"])
        moved = self.ask("R-11 的进驻任务，实际已入房和待分配的分别几项？")
        self.assertIn("1 项已入房的进驻任务", moved["answer"])
        self.assertIn("2 项待分配的进驻任务", moved["answer"])
        self.assertIsNone(self.ask("R-11 进驻任务里，状态码是 assigned 的有几项？"))

    def test_direct_fields_use_business_values_and_exact_event_actors(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for key, kind, who, day in (
                ("ev-a", "action_updated", "蒋仓", "2026-11-15"),
                ("ev-b", "resolved", "何绮", "2026-11-19"),
                ("ev-c", "photo_added", "文妍", "2026-11-13"),
            ):
                conn.execute(
                    "INSERT INTO animal_inspection_finding_events(id,finding_id,event_type,note,actor_id,actor_name,at,payload) VALUES(?,'finding-1',?,'合成留档','u',?,?,'{}')",
                    (key, kind, who, day),
                )
        action = self.ask("finding-1 的巡检异常处置更新，是谁登记的，哪天？")
        self.assertIn("蒋仓", action["answer"])
        self.assertIn("2026-11-15", action["answer"])
        self.assertNotIn("何绮", str(action))
        closed = self.ask("那结案是谁操作的？", dialogue={"queryToken": action["_queryToken"]})
        self.assertTrue(closed["_continues"])
        self.assertIn("何绮", closed["answer"])
        self.assertNotIn("蒋仓", str(closed))
        self.assertNotIn("文妍", str(closed))
        self.assertEqual(closed["results"][0]["rows"][0]["eventType"], "resolved")

    def test_quarantine_count_and_number_use_different_grains_and_subrecord_ids(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            for n in range(24):
                entry = {"state": "legacy-code", "testDate": "2026-11-07"}
                if n >= 21:
                    entry["retestOf"] = "lab-00"
                conn.execute(
                    "INSERT INTO quarantine_tests(id,batch_id,payload,updated_at) VALUES(?,'Q-43',?,'2026-11-07')",
                    (f"lab-{n:02}", json.dumps(entry)),
                )
            for n in (1, 2):
                report = {"number": f"FACT-{n}", "issuedDate": f"2026-11-1{n}", "issuedBy": {"name": f"顾{n}"}}
                conn.execute(
                    "INSERT INTO quarantine_reports(id,test_id,version,payload,updated_at) VALUES(?,?,?,?,?)",
                    (f"doc-{n}", f"lab-0{n}", 1, json.dumps(report), "2026-11-13"),
                )
        count = self.ask("Q-43 检疫检测一共几次，含复测？")
        self.assertIn("24 次留档检测（含复检）", count["answer"])
        details, aggregate = count["results"]
        self.assertEqual(len(details["rows"]), 20)
        self.assertEqual(details["nextOffset"], 20)
        self.assertEqual(aggregate["dataset"], details["dataset"])
        self.assertEqual(aggregate["rows"][0]["count"], 24)
        self.assertEqual(aggregate["rows"][0]["unit"], "次")
        self.assertIn("含复检", aggregate["rows"][0]["scope"])
        self.assertEqual(aggregate["rows"][0]["sourceGrain"], details["grain"])
        self.assertIsNone(aggregate["nextOffset"])
        self.assertFalse(aggregate.get("targets"))
        self.assertEqual(count["evidence"]["items"][-1]["resultIndexes"], [1, 0])
        more = query.query_page(ADMIN, {"token": details["page"]["token"], "offset": 20}, database_path=self.db)
        self.assertEqual(len(more["rows"]), 4)
        self.assertEqual(len(more["targets"]), 4)
        self.assertNotIn("已出报告", count["answer"])
        repeat = self.ask("那只看复检做了几次？", dialogue={"queryToken": count["_queryToken"]})
        self.assertIn("3 次留档复检", repeat["answer"])
        self.assertEqual(repeat["results"][-1]["rows"][0]["count"], 3)
        self.assertIn("复检来源", repeat["results"][-1]["rows"][0]["scope"])
        zero = self.ask("Q-42 的检疫检测一共几次？")
        self.assertEqual(zero["results"][0]["rows"][0]["count"], 0)
        self.assertEqual(zero["evidence"]["items"][0]["resultIndexes"], [0])
        details = self.ask("lab-01 的检疫报告编号，出具日期和出具人？")
        self.assertIn("FACT-1", details["answer"])
        self.assertIn("2026-11-11", details["answer"])
        self.assertIn("顾1", details["answer"])
        self.assertNotIn("FACT-2", str(details))
        missing = self.ask("lab-00 的检疫报告编号是啥？")
        self.assertIn("没有可核对的正式报告编号", missing["answer"])
        self.assertEqual(missing["evidence"]["completeness"], "partial")

    def test_normal_ask_resolves_alphanumeric_subjects_and_reads_the_requested_field(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE intake_batches SET batch_no='b729' WHERE id='received'")
            conn.execute("UPDATE animal_inspection_findings SET responsible_name='徐班长' WHERE id='finding-1'")
            conn.execute("""INSERT INTO animal_inspection_finding_events(id,finding_id,event_type,note,actor_id,actor_name,at,payload)
                         VALUES ('9rz.close-v7','finding-1','resolved','完成登记','u1','曹辛','2026-11-11','{}')""")
            conn.execute("""INSERT INTO animal_inspection_finding_events(id,finding_id,event_type,note,actor_id,actor_name,at,payload)
                         VALUES ('9rz-photo','finding-1','photo_added','上传','u2','古平','2026-11-04','{}')""")
            conn.execute("""INSERT INTO quarantine_batches(id,payload,updated_at)
                         VALUES ('q-internal','{"batchNo":"m86-core.v2/P9"}','2026-11-01')""")
            for n in range(3):
                item = {"state": "historic"}
                if n:
                    item["retestOf"] = "trial-0"
                conn.execute(
                    "INSERT INTO quarantine_tests(id,batch_id,payload,updated_at) VALUES(?,'q-internal',?,'2026-11-01')",
                    (f"trial-{n}", json.dumps(item)),
                )

        def ask(text):
            return conversation.ask(ADMIN, {"question": text}, database_path=self.db)

        with patch.object(conversation, "_call_model", side_effect=AssertionError("these fields are registered")):
            arrival = ask("帮忙看看 b729 这批进驻任务，已经搬进去的实际是哪天？")
            self.assertIn("2026-11-30", arrival["answer"].split("。")[0])
            self.assertNotIn("共有", arrival["answer"].split("。")[0])
            tested = ask("m86-core.v2/P9 后来一共做过几回检测，算上复测？")
            self.assertIn("3 次留档检测", tested["answer"])
            event = ask("9rz.close-v7 的异常结案留档，当时是谁负责的？")
            self.assertIn("曹辛", event["answer"])
            self.assertNotIn("徐班长", event["answer"])
            self.assertNotIn("古平", event["answer"])
            self.assertIn("clarification", ask("房间 b729 的接收和进驻情况？"))
            self.assertIn("clarification", ask("8726 的进驻任务，批号 b729 的接收和入房情况？"))

    def test_normal_ask_distinguishes_scheduled_and_actual_move_in_dates(self):
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute(
                "UPDATE placement_tasks SET planned_move_in_date='2026-12-15', actual_move_in_date='2026-12-18' WHERE id='task-1'"
            )
            conn.execute("UPDATE placement_tasks SET planned_move_in_date='' WHERE id='task-3'")

        def ask(question, **body):
            return conversation.ask(ADMIN, {"question": question, **body}, database_path=self.db)

        with patch.object(conversation, "_call_model", side_effect=AssertionError("registered dates suffice")):
            for question in (
                "task-1 的进驻任务原定哪一天？",
                "task-1 预定的进房时间是什么？",
                "task-1 已经实际入房的任务，计划哪天安排？",
                "task-1 本来打算什么时候入驻？",
                "task-1 的进驻任务原先定在哪天？",
            ):
                with self.subTest(question=question):
                    reply = ask(question)
                    first = reply["answer"].split("。")[0]
                    self.assertIn("计划入房日为2026-12-15", first)
                    self.assertNotIn("2026-12-18", first)
            follow = ask("那实际的呢？", dialogue=reply["dialogue"])
            self.assertIn("实际入房日为2026-12-18", follow["answer"])
            self.assertNotIn("2026-12-15", follow["answer"])
            only_actual = ask("task-1 的进房时间，不看原定，我问的是实际哪天？")
            self.assertIn("实际入房日为2026-12-18", only_actual["answer"])
            self.assertNotIn("计划入房日", only_actual["answer"])
            for question in ("task-1 的计划进房时间和实际进房时间分别是哪天？", "task-1 的进驻日期呢？"):
                reply = ask(question)
                self.assertIn("计划入房日为2026-12-15", reply["answer"])
                self.assertIn("实际入房日为2026-12-18", reply["answer"])
            with closing(sqlite3.connect(self.db)) as conn, conn:
                conn.execute("UPDATE placement_tasks SET planned_move_in_date='' WHERE id='task-1'")
            missing = ask("task-1 预定哪天进房？")
            self.assertIn("计划入房日为未登记", missing["answer"])
            self.assertNotIn("2026-12-18", missing["answer"])
            self.assertEqual(missing["evidence"]["completeness"], "partial")
            not_yet = ask("task-2 的进驻任务，实际入房日是哪天？")
            self.assertIn("实际入房日为未登记", not_yet["answer"])

    def test_qualified_questions_and_unsafe_model_arguments_are_deferred(self):
        self.assertIsNone(self.ask("上月出具的检疫报告包括哪些批次？"))
        self.assertIsNone(self.ask("饲养设施本周接收了多少只还没入房？"))
        self.assertIsNone(
            self.ask(
                "Q-42 的检疫报告呢？",
                intent={"kind": "record_chain", "chain": "quarantine_reports", "identifier": "Q-43"},
            )
        )
        self.assertTrue(self.ask("检疫批次有检测有报告吗？", room_id="room-A")["clarification"])
