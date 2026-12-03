import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from server_app.domains.assistant_query import conversation, query, settings
from server_app.domains.assistant_query.grouped_counts import grouped_object_count
from server_app.domains.assistant_query.review_policy import count_display_fields
from tests.assistant_acceptance_corpus import ADMIN, STAFF, create_database


class GroupedCountTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name) / "scoped.sqlite"
        create_database(self.db)
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.row_factory = sqlite3.Row
            conn.execute("UPDATE rooms SET name='同名饲养间' WHERE id IN ('room-A','room-B')")
            conn.execute("INSERT INTO rooms(id,name,payload) VALUES ('hidden','隐藏设施房','{}')")
            for room, count in (("room-A", 2), ("room-B", 3), ("hidden", 1)):
                for n in range(count):
                    conn.execute(
                        "INSERT INTO racks(id,name,room_id,payload) VALUES (?,?,?,'{}')",
                        (f"{room}-{n}", f"架-{room}-{n}", room),
                    )
            settings.save(
                conn,
                ADMIN,
                {
                    "accessMode": "all_users",
                    "allowAllData": False,
                    "allowedUserIds": [],
                    "enabled": True,
                    "expectedUpdatedAt": None,
                },
            )

    def ask(self, actor, question):
        return conversation.ask(actor, {"question": question}, database_path=self.db)

    def test_scoped_staff_never_sees_other_parent_names_or_contributions(self):
        with patch.object(conversation, "_call_model", side_effect=AssertionError("known relationship")):
            answer = self.ask(STAFF, "在我能看到的房间里，按房间名称分别统计笼架数量。")
            self.assertEqual(answer["results"][0]["rows"], [{"room.name": "同名饲养间", "records": 2}])
            by_identity = self.ask(STAFF, "每个房间有几台笼架？")
            self.assertEqual(
                by_identity["results"][0]["rows"], [{"room.id": "room-A", "room.name": "同名饲养间", "records": 2}]
            )
            for reply in [answer, by_identity]:
                self.assertIn("同名饲养间", reply["answer"])
                self.assertNotIn("隐藏设施房", json.dumps(reply, ensure_ascii=False))
                self.assertNotIn("room-B", json.dumps(reply, ensure_ascii=False))

    def test_equal_visible_names_group_together_only_when_asked_for_name(self):
        with patch.object(conversation, "_call_model", side_effect=AssertionError("known relationship")):
            reply = self.ask(ADMIN, "按房间名称统计各有几台笼架？")
            self.assertCountEqual(
                reply["results"][0]["rows"],
                [
                    {"room.name": "同名饲养间", "records": 5},
                    {"room.name": "隐藏设施房", "records": 1},
                ],
            )
            reply = self.ask(ADMIN, "每个饲养间有几台笼架？")
            self.assertCountEqual([r["records"] for r in reply["results"][0]["rows"]], [1, 2, 3])
            self.assertIn("room-A", reply["answer"])
            self.assertIn("room-B", reply["answer"])
            self.assertIn("隐藏设施房", reply["answer"])

    def test_count_shape_can_name_the_subject_and_state_without_asking_for_a_roster(self):
        request = {
            "dataset": "system_users",
            "filters": [{"field": "active", "op": "eq", "value": False}],
            "metrics": [{"op": "count", "as": "total"}],
        }
        plan = {"queries": [request], "answerShape": {"operation": "count", "fields": ["displayName", "active"]}}
        with (
            patch.object(conversation, "_plan", return_value=plan),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            answer = self.ask(ADMIN, "目前被停用的系统账号一共有几名？")
        self.assertEqual(answer["results"][0]["rows"], [{"total": 1}])
        self.assertIn("1", answer["answer"])
        self.assertNotIn("停用丁", answer["answer"])
        self.assertEqual(count_display_fields("有多少个？还要列出姓名", request, ["displayName"]), ["displayName"])
        self.assertEqual(count_display_fields("这些记录总共有几个", request, ["role"]), ["role"])
        self.assertEqual(
            count_display_fields("按显示名计数", {**request, "groupBy": ["displayName"]}, ["displayName", "active"]),
            ["displayName"],
        )

    def test_only_named_to_one_relationships_are_eligible_and_qualifiers_survive(self):
        catalog = query.describe_catalog(STAFF, database_path=self.db)
        racks = next(d for d in catalog["datasets"] if d["id"] == "racks")
        self.assertEqual(next(r for r in racks["relations"] if r["key"] == "room")["displayField"], "room.name")
        self.assertNotIn("displayField", next(r for r in racks["relations"] if r["key"] == "slots"))
        self.assertIsNone(grouped_object_count("各个房间里有几台笼架，列出架子名字", catalog))
        self.assertIsNone(grouped_object_count("各个房间多少钱，另有几台笼架", catalog))
        self.assertIsNone(grouped_object_count("每个房间有几台笼架？", {"datasets": [racks]}))
        plan = grouped_object_count("按架子名称统计每个架子的空笼位有几个？", catalog)
        self.assertEqual(plan["queries"][0]["filters"], [{"field": "available", "op": "eq", "value": True}])
