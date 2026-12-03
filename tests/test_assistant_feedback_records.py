import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.answer_shape import PlanMismatch
from server_app.domains.assistant_query.business_routes import direct_plan
from server_app.domains.assistant_query.feedback_records import direct_feedback
from server_app.domains.assistant_query.query import query_page
from server_app.domains.assistant_query.verified_readouts import plan_readout
from server_app.persistence.bootstrap import initialize_schema


class FeedbackRecordTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "tickets.sqlite"
        self.actor = {"id": "ticket-user", "role": "admin", "active": True}
        with closing(sqlite3.connect(self.db)) as db, db, patch("server_app.persistence.bootstrap.ensure_seed_images"):
            db.row_factory = sqlite3.Row
            initialize_schema(db)
            db.execute(
                "UPDATE users SET id=?, display_name='合成文员', billing_lock_allowed=0 WHERE role='admin'",
                (self.actor["id"],),
            )
            db.executemany(
                """INSERT INTO feedback (id,actor_id,request_id,request_hash,title,kind,module,description,author,environment,created_at,updated_at,status,repository)
                VALUES (?,'tester',?,'test',?,'suggestion',?,'text','tester','{}','2026-11-08','2026-11-08',?,'')""",
                [
                    (
                        f"seed-{n}",
                        f"req-{n}",
                        f"核对条目{n:02d}",
                        "quarantine" if n % 2 else "笼位管理",
                        "deleted" if n == 37 else "closed" if n > 30 else "pending",
                    )
                    for n in range(38)
                ],
            )

    def test_count_and_title_roster_page_full_scope_then_narrow_the_same_count_without_remote_review(self):
        with (
            patch.object(conversation, "_plan", side_effect=AssertionError("本地已核对的查询又请求规划")),
            patch.object(conversation, "_review", side_effect=AssertionError("本地已核对的查询又请求复核")),
        ):
            reply = conversation.ask(
                self.actor, {"question": "现在站内反馈一共登记了多少条？标题也列一下。"}, database_path=self.db
            )
            self.assertIn("37 条", reply["answer"])
            count, roster = reply["results"]
            self.assertEqual(count["rows"][0]["records"], 37)
            self.assertIn(roster["rows"][0]["title"], reply["answer"])
            page = query_page(
                self.actor, {"token": roster["page"]["token"], "offset": roster["nextOffset"]}, database_path=self.db
            )
            self.assertEqual(len(roster["rows"]) + len(page["rows"]), 37)
            narrowed = conversation.ask(
                self.actor, {"question": "那只看检疫模块的呢？", "dialogue": reply["dialogue"]}, database_path=self.db
            )
            self.assertIn("18 条", narrowed["answer"])
            self.assertIn("相关模块 检疫管理", narrowed["evidence"]["scopeLabels"])
            first = conversation.ask(self.actor, {"question": "已关闭的反馈有几条？"}, database_path=self.db)
            self.assertIn("6 条", first["answer"])
            last = conversation.ask(
                self.actor, {"question": "只算笼位模块的", "dialogue": first["dialogue"]}, database_path=self.db
            )
            self.assertIn("3 条", last["answer"])

    def test_dated_feedback_and_unrecognized_qualifiers(self):
        for text in (
            "退款套件的工单有多少条？",
            "请把全部反馈逐条改为关闭",
            "不是检疫的反馈多少？",
            "除了待处理的反馈有多少",
        ):
            self.assertIsNone(direct_feedback(text, ()))
        self.assertIsNone(direct_plan("检疫模块里有几条反馈？", {"datasets": []}, date(2026, 11, 15)))
        plan = direct_plan(
            "本月登记了几张数量统计表？",
            {"datasets": [{"id": "quantity_sheets", "fields": [], "relations": []}]},
            date(2026, 11, 15),
        )
        self.assertEqual(plan["queries"][0]["metrics"][0]["op"], "count")
        self.assertEqual(plan["queries"][0]["filters"][0]["value"], "2026-11")

    def test_sheet_count_moves_only_equivalent_row_filters_to_the_sheet(self):
        question = "该负责人名下保存了几张数量统计表？"
        planner = {
            "dataset": "quantity_rows",
            "filters": [{"field": "sheet.pi", "op": "person", "value": "示例人"}],
            "metrics": [{"op": "count", "as": "rows"}],
        }
        requests, _, _ = plan_readout(question, [planner], None, date(2026, 11, 15))
        self.assertEqual(requests[0]["dataset"], "quantity_sheets")
        self.assertEqual(requests[0]["filters"], [{"field": "pi", "op": "person", "value": "示例人"}])
        planner["filters"] = [{"field": "date", "op": "eq", "value": "2026-11-12"}]
        with self.assertRaises(PlanMismatch):
            plan_readout(question, [planner], None, date(2026, 11, 15))
        with (
            patch.object(conversation, "_plan", side_effect=AssertionError("本地已核对表头范围")),
            patch.object(conversation, "_review", side_effect=AssertionError("本地已核对表头范围")),
        ):
            response = conversation.ask(self.actor, {"question": "数量统计表一共有几张？"}, database_path=self.db)
        self.assertIn("0 张", response["answer"])
        self.assertEqual(response["evidence"]["items"][0]["unit"], "张")

    def test_sheet_count_uses_the_logged_in_read_scope_without_asking_for_room_identifiers(self):
        staff = {"id": "scoped-clerk", "role": "room_admin", "active": True}
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("""INSERT INTO users(id,username,display_name,password_hash,role,room_ids,active,created_at,updated_at)
                VALUES ('scoped-clerk','scoped-clerk','合成登记者','','room_admin','["south-A","south-B"]',1,'','')""")
            settings = {"enabled": True, "accessMode": "all_users", "allowedUserIds": [], "allowAllData": False}
            db.execute(
                "INSERT OR REPLACE INTO assistant_settings (id,settings_json,updated_at) VALUES ('default',?,'2026-09-01T00:00:00+00:00')",
                (json.dumps(settings),),
            )
            db.executemany(
                "INSERT INTO rooms(id,name,payload) VALUES(?,?,?)",
                [(r, n, "{}") for r, n in (("south-A", "南区甲"), ("south-B", "南区乙"), ("annex", "西区库房"))],
            )
            db.executemany(
                """INSERT INTO quantity_sheets(id,month,pi,iacuc,room_id,room_name,updated_at,payload)
                VALUES (?,?, '合成人','TEST',?,?,'','{"rows":[]}')""",
                [
                    (f"scope-{i}", "2026-09" if i < 3 else "2026-10", r, r)
                    for i, r in enumerate(("south-A", "south-B", "annex", "south-A", "annex"))
                ],
            )
        with (
            patch.object(conversation, "_plan", side_effect=AssertionError("授权范围由服务端确定")),
            patch.object(conversation, "_review", side_effect=AssertionError("计张结果可本地验证")),
        ):
            for question, expected in (
                ("当前账户能看到的所有饲养间内已保存几份数量统计表？", 3),
                ("2026年9月，从我有权访问的范围内统计数量表，一共几张？", 2),
            ):
                with self.subTest(question=question):
                    reply = conversation.ask(staff, {"question": question}, database_path=self.db)
                    self.assertIn(f"{expected} 张", reply["answer"])
                    self.assertEqual(reply["results"][0]["rows"], [{"records": expected}])
        visible = {"datasets": [{"id": "quantity_sheets", "fields": [], "relations": []}]}
        for narrower in (
            "合成文员能查到的房间有几张数量统计表？",
            "我负责的饲养间保存了多少张数量表？",
            "我看不到的房间有几张数量表？",
        ):
            with self.subTest(narrower=narrower):
                self.assertIsNone(direct_plan(narrower, visible, date(2026, 12, 3)))

    def test_named_account_flag_is_visible_even_when_the_suggested_query_counted_only_true_rows(self):
        proposed = {
            "queries": [
                {
                    "dataset": "system_users",
                    "filters": [
                        {"field": "displayName", "op": "eq", "value": "合成文员"},
                        {"field": "canLockBilling", "op": "eq", "value": True},
                    ],
                    "metrics": [{"op": "count", "as": "people"}],
                }
            ],
            "answerShape": {"operation": "count"},
        }
        with (
            patch.object(conversation, "_plan", return_value=proposed),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            reply = conversation.ask(
                self.actor, {"question": "合成文员这个账号有没有结算锁定权限？"}, database_path=self.db
            )
        self.assertIn("否（无结算锁定权限）", reply["answer"].split("。")[0])
        self.assertIn("合成文员", reply["answer"].split("。")[0])
        self.assertEqual(reply["results"][0]["rows"][0]["canLockBilling"], False)
