"""Real room scope, calendar boundaries and query predicates used by the assistant."""

import sqlite3
import unittest
from contextlib import closing
from datetime import date

from server_app.domains.assistant_query.grounding import (
    QuestionGrounding,
    RoomResolution,
    query_room_labels,
    relative_periods,
    resolve_room,
)
from server_app.domains.assistant_query.model import QueryError, ReadAccess
from server_app.domains.assistant_query.query import DATASETS, Query
from server_app.domains.assistant_query.read_catalog import bind_read_access

TODAY = date(2026, 12, 2)


def scope(question):
    return QuestionGrounding(RoomResolution(), relative_periods(question, TODAY), question)


class RoomGroundingTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("CREATE TABLE rooms(id, name, area, payload)")
        self.conn.executemany(
            "INSERT INTO rooms VALUES (?, ?, '', ?)",
            [
                ("island", "8103", '{"facility":"island"}'),
                ("east", "东区饲养间８１０３", "{}"),
                ("west", "屏障区 C403", "{}"),
            ],
        )
        self.access = ReadAccess("admin", None, True)

    def resolve(self, question, **kwargs):
        return resolve_room(self.conn, self.access, question, **kwargs)

    def test_private_room_scope_labels_are_resolved_from_visible_rooms(self):
        restricted = ReadAccess("staff", frozenset({"east"}), False)
        bind_read_access(self.conn, restricted)
        scopes = [
            {"dataset": "placement_tasks", "filters": [{"field": "room.id", "op": "eq", "value": key}]}
            for key in ("east", "island")
        ]
        labels = query_room_labels(self.conn, restricted, scopes)
        self.assertEqual(len(labels), 1)
        self.assertIn("东区饲养间", labels[0])
        self.assertNotIn("生物岛", labels[0])

    def test_number_and_facility_use_visible_rooms_only(self):
        duplicate = self.resolve("8103这周有多少空位")
        self.assertEqual(len(duplicate.choices), 2)
        self.assertIn("生物岛", duplicate.clarification)
        self.assertEqual(self.resolve("珠江新城设施，8103这周有多少空位").id, "east")
        self.access = ReadAccess("staff", frozenset({"east"}), False)
        bind_read_access(self.conn, self.access)
        visible = self.resolve("8103这周会到多少动物")
        self.assertEqual(visible.id, "east")
        self.assertNotIn("island", str(visible.choices))
        self.assertIsNone(self.resolve("生物岛房间8103的空位").id)
        self.assertIn("可查范围", self.resolve("生物岛房间8103的空位").clarification)

    def test_code_boundaries_and_explicit_identifiers(self):
        for text in ("批次8103上周来多少动物", "伦理编号8103", "2026年12月2日", "核实有8103只", "B8103A的动物"):
            with self.subTest(text=text):
                self.assertFalse(self.resolve(text).mentioned)
        self.assertEqual(self.resolve("屏障区 C403有多少空笼位").id, "west")
        self.assertEqual(self.resolve("C403有哪些笼位").id, "west")
        self.assertTrue(self.resolve("饲养间18103可用空位").clarification)
        self.assertIsNone(self.resolve("东区饲养间81030这周有多少空位").id)
        self.assertFalse(self.resolve("批次8103会到多少动物", room_text="8103").mentioned)

    def test_same_facility_ambiguous_room_has_individual_choices_and_accepts_the_exact_name(self):
        self.conn.execute("INSERT INTO rooms VALUES ('north', '北区饲养间8103', '', '{}')")
        original = "珠江新城设施，8103有哪些空位"
        grounded = QuestionGrounding(self.resolve(original), (), original)
        self.assertEqual({choice["id"] for choice in grounded.room_options}, {"east", "north"})
        self.assertEqual(grounded.select_room("北区饲养间8103").room_id, "north")
        self.assertEqual(grounded.select_room("点选", "east").room_id, "east")
        self.assertIsNone(grounded.select_room("珠江新城设施"))
        self.assertIsNone(grounded.select_room("点选", "island"))

    def test_page_conflict_and_room_filter(self):
        conflict = self.resolve("生物岛8103的巡检", room_id="west")
        self.assertTrue(conflict.conflict)
        self.assertEqual(conflict.id, "west")
        actual = self.resolve("珠江新城8103的巡检")
        grounded = QuestionGrounding(actual, (), "珠江新城8103的巡检")
        self.assertEqual(grounded.hints, {"currentRoom": True})
        self.assertEqual(
            grounded.apply(
                [{"dataset": "inspections", "filters": [{"field": "room.name", "op": "eq", "value": "8103"}]}]
            ),
            [{"dataset": "inspections", "filters": []}],
        )
        with self.assertRaises(QueryError):
            grounded.apply([{"dataset": "inspections", "filters": [{"field": "roomId", "op": "eq", "value": "west"}]}])


class CalendarGroundingTests(unittest.TestCase):
    def test_calendar_handles_year_rollover_and_weekday(self):
        periods = relative_periods("上个星期五和本周截至今天", date(2027, 1, 1))
        self.assertEqual(
            [(p.start.isoformat(), p.end.isoformat()) for p in periods],
            [("2026-12-25", "2026-12-25"), ("2026-12-28", "2027-01-01")],
        )
        self.assertEqual(relative_periods("这个月至今", TODAY)[0].start, date(2026, 12, 1))
        self.assertEqual(relative_periods("这周一共多少", TODAY)[0].end, date(2026, 12, 6))
        weekday = relative_periods("这周一到周五", TODAY)[0]
        self.assertEqual((weekday.start, weekday.end), (date(2026, 11, 30), date(2026, 12, 4)))

    def test_timestamp_range_uses_local_midnight_and_business_event(self):
        request = scope("这周提交了哪些巡检").apply([{"dataset": "inspections", "select": ["id"]}])[0]
        with closing(sqlite3.connect(":memory:")) as conn:
            conn.row_factory = sqlite3.Row
            conn.execute("""CREATE TABLE animal_inspections(id, room_id, room_name, facility, status, catalog_version,
                         created_by_name, submitted_at, updated_at, snapshot_json)""")
            for key, value in enumerate(
                ["2026-11-29T15:59:59Z", "2026-11-29T16:00:00Z", "2026-12-06T23:59:59+08:00", "2026-12-06T16:00:00Z"]
            ):
                conn.execute(
                    "INSERT INTO animal_inspections(id,submitted_at,snapshot_json) VALUES(?,?,'{}')", (str(key), value)
                )
            result = Query(request, DATASETS).execute(conn, lambda: None, {})
        self.assertEqual(result["rows"], [{"id": "1"}, {"id": "2"}])
        with self.assertRaises(QueryError):
            scope("这周提交了哪些巡检").apply(
                [{"dataset": "inspections", "filters": [{"field": "updatedAt", "op": "gte", "value": "2026-11-30"}]}]
            )

    def test_require_comparison_and_support_related_receipt_period(self):
        compare = scope("本周和上周的检测各有多少")
        with self.assertRaises(QueryError):
            compare.apply(
                [
                    {
                        "dataset": "quarantine_tests",
                        "filters": [{"field": "testDate", "op": "gte", "value": "2026-11-30"}],
                    }
                ]
            )
        checked = scope("上周实际接收的预约批次").apply(
            [
                {
                    "dataset": "intake_batches",
                    "whereRelated": [
                        {
                            "relation": "receipts",
                            "filters": [{"field": "receiptDate", "op": "gte", "value": "2026-11-23"}],
                        }
                    ],
                }
            ]
        )
        self.assertEqual(
            checked[0]["whereRelated"][0]["filters"],
            [{"field": "receiptDate", "op": "during", "value": ["2026-11-23", "2026-11-29"]}],
        )
        with self.assertRaises(QueryError):
            scope("上周实际接收的预约批次").apply(
                [
                    {
                        "dataset": "intake_batches",
                        "filters": [{"field": "intakeDate", "op": "gte", "value": "2026-11-23"}],
                    }
                ]
            )

    def test_monthly_records_bind_the_business_month_even_without_a_model_filter(self):
        for name, spec in DATASETS.items():
            if not any(field.kind == "month" for field in spec.fields.values()):
                continue
            with self.subTest(dataset=name):
                (request,) = scope("上个月的记录").apply([{"dataset": name}])
                self.assertEqual(request["filters"], [{"field": "month", "op": "eq", "value": "2026-11"}])
        with self.assertRaises(QueryError):
            scope("本月至今的饲养费").apply([{"dataset": "feeding_fee_monthly"}])
        with self.assertRaises(QueryError):
            scope("这周的饲养费").apply([{"dataset": "feeding_fee_monthly"}])

    def test_invalid_filters_are_recoverable(self):
        for request in ([], {"dataset": "x"}, {"dataset": "rooms", "filters": [{"field": []}]}):
            with self.subTest(request=request), self.assertRaises(QueryError):
                scope("这周").apply([request])
