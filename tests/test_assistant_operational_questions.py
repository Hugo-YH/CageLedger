import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query import query
from server_app.domains.assistant_query.operational_questions import operational_answer
from server_app.domains.state.entity_rules import empty_state
from server_app.domains.state.persistence import write_normalized_state
from server_app.persistence.bootstrap import initialize_schema

ADMIN = {"id": "admin", "role": "admin", "active": True}
TODAY = date(2026, 12, 2)


class AssistantOperationalQuestionsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.db = Path(temporary.name) / "assistant.sqlite"
        rooms = [
            {"id": "zhujiang-room", "name": "饲养间 1"},
            {"id": "island-room", "name": "饲养间 1", "facility": "island"},
            {"id": "named-room", "name": "B302"},
        ]
        tasks = [
            ("today", "zhujiang-room", "pending", "2026-12-02", 3),
            ("reserved", "zhujiang-room", "reserved", "2026-12-03", 0),
            ("missing", "zhujiang-room", "pending", "2026-12-05", None),
            ("past", "zhujiang-room", "pending", "2026-11-28", 5),
            ("later", "zhujiang-room", "pending", "2026-12-06", 6),
            ("island", "island-room", "reserved", "2026-12-04", 7),
            ("no-date", "named-room", "pending", "", None),
            ("active", "zhujiang-room", "active", "2026-12-03", 100),
            ("cancelled", "zhujiang-room", "cancelled", "2026-12-03", 100),
        ]
        state = empty_state()
        state.update(
            rooms=rooms,
            placementTasks=[
                {
                    "id": task_id,
                    "targetRoomId": room,
                    "status": status,
                    "plannedMoveInDate": planned,
                    "actualMoveInDate": "2026-12-02" if status == "active" else "",
                    "animalCount": count,
                    "iacuc": "IACUC-1",
                    "pi": "张三",
                }
                for task_id, room, status, planned, count in tasks
            ],
        )
        with closing(sqlite3.connect(self.db)) as conn:
            conn.row_factory = sqlite3.Row
            with patch("server_app.persistence.bootstrap.ensure_seed_images"):
                initialize_schema(conn)
            conn.execute("UPDATE users SET id = ? WHERE role = 'admin'", (ADMIN["id"],))
            write_normalized_state(conn, state, "2026-12-02")
            conn.commit()

    def reply(self, question, actor=ADMIN):
        return operational_answer(actor, question, TODAY, database_path=self.db)

    def test_pending_counts_and_drill_through_keep_zero_and_missing_separate(self):
        reply = self.reply("请帮我查一下珠江新城设施的饲养间 1 未来三天有哪些待进驻任务？")
        self.assertIn("计划入驻日期 2026-12-03 至 2026-12-05", reply["answer"])
        self.assertIn("共有 2 项待进驻任务（待分配笼位 1 项，已预留笼位 1 项）", reply["answer"])
        self.assertIn("已登记 0 只，另有 1 项未填只数", reply["answer"])
        (details,) = reply["results"]
        self.assertEqual([row["animalCount"] for row in details["rows"]], [0, None])
        self.assertEqual([row["status"] for row in details["rows"]], ["已预留笼位", "待分配笼位"])
        self.assertEqual(
            details["targets"],
            [
                {"view": "cages", "roomId": "zhujiang-room", "taskId": "reserved"},
                {"view": "cages", "roomId": "zhujiang-room", "taskId": "missing"},
            ],
        )

    def test_today_uses_plan_and_unfiltered_scope_includes_tasks_without_dates(self):
        today = self.reply("今天有多少待进驻动物？")
        self.assertIn("共有 1 项待进驻任务", today["answer"])
        self.assertIn("已登记 3 只", today["answer"])
        pending = self.reply("待进驻任务还有多少？")
        self.assertIn("共有 7 项待进驻任务", pending["answer"])
        self.assertIn("已登记 21 只，另有 2 项未填只数", pending["answer"])
        self.assertIn({"view": "cages", "roomId": "named-room", "taskId": "no-date"}, pending["results"][0]["targets"])

    def test_placement_details_preserve_business_labels_and_targets_on_later_pages(self):
        question = "待进驻任务还有多少？"
        (all_details,) = self.reply(question)["results"]
        with patch.object(query, "DEFAULT_ROWS", 2):
            (first,) = self.reply(question)["results"]
            second = query.query_page(
                ADMIN, {"token": first["page"]["token"], "offset": first["nextOffset"]}, database_path=self.db
            )
        self.assertEqual(second["label"], "待进驻任务明细")
        self.assertEqual(second["rows"], all_details["rows"][2:4])
        self.assertEqual(second["targets"], all_details["targets"][2:4])

    def test_room_requires_exact_unique_match_or_facility(self):
        self.assertIn("找到多间", self.reply("查饲养间 1 的待进驻任务")["answer"])
        self.assertEqual(self.reply("查饲养间 11 的待进驻任务")["results"], [])
        island = self.reply("看看生物岛设施有哪些待入驻任务")
        self.assertIn("已登记 7 只", island["answer"])
        self.assertEqual(
            island["results"][0]["targets"], [{"view": "cages", "roomId": "island-room", "taskId": "island"}]
        )
        self.assertIn("尚无登记只数", self.reply("查「B302」待进驻任务")["answer"])
        self.assertIn("没有查到待进驻任务", self.reply("查「B302」明日待进驻任务")["answer"])

    def test_rejects_unhandled_questions_and_checks_authorization(self):
        for question in (
            "把待进驻任务批量转为在养",
            "张三有多少待进驻动物",
            "过去三个月实际接收了多少只",
            "查待进驻任务" + " " * 501,
        ):
            with self.subTest(question=question):
                self.assertIsNone(self.reply(question))
        self.assertIn("1 至 30 天", self.reply("未来 31 天有多少待进驻任务")["answer"])
        with self.assertRaises(PermissionError):
            self.reply("查待进驻任务", {"id": "staff", "role": "staff", "active": True})
        with closing(sqlite3.connect(self.db)) as conn:
            conn.execute("UPDATE users SET active = 0 WHERE id = ?", (ADMIN["id"],))
            conn.commit()
        with self.assertRaises(PermissionError):
            self.reply("查待进驻任务")

    def test_ambiguous_fee_choices_preserve_scope_without_combining_amounts(self):
        scope = "张三教授上个月"
        reply = self.reply(f"帮我查{scope}的总费用是多少？")
        self.assertEqual(reply["results"], [])
        self.assertNotIn("context", reply)
        self.assertEqual(reply["clarification"]["title"], reply["answer"])
        self.assertEqual(
            reply["followUps"],
            [
                {"label": "查饲养费", "question": f"{scope}按结算规则，饲养费的产生额、单位支持和应缴额各是多少？"},
                {"label": "查技术服务费", "question": f"{scope}已保存技术服务明细单的金额合计是多少？"},
                {"label": "查报销单登记金额", "question": f"{scope}单据跟踪中，请按结算流程列出已登记报销单金额。"},
            ],
        )
        for choice in reply["followUps"]:
            self.assertIsNone(self.reply(choice["question"]))
        self.assertIsNone(self.reply("张三上月饲养费总费用是多少？"))
        self.assertIsNone(self.reply("张三上月报销实际到账金额是多少？"))
        self.assertIsNone(self.reply("a" * 489 + "总费用是多少"))
        with self.assertRaises(PermissionError):
            self.reply("上月结算总额是多少", {"id": "staff", "role": "staff", "active": True})

    def test_ambiguous_fee_choices_keep_facility_and_room_scopes(self):
        facility = self.reply("生物岛设施上个月花了多少钱？")
        self.assertEqual(
            facility["followUps"],
            [{"label": "查技术服务费", "question": "生物岛设施上个月已保存技术服务明细单的金额合计是多少？"}],
        )
        room = self.reply("饲养间 1 上月的总费用是多少？")
        self.assertFalse(room.get("followUps"))
        self.assertIn("按项目负责人组合查询", room["answer"])
