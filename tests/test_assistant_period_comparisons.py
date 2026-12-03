import json
import sqlite3
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server_app.domains.assistant_query import conversation
from server_app.domains.assistant_query.compare_periods import comparison_answer
from server_app.domains.assistant_query.comparison_calendar import period_pair
from server_app.domains.assistant_query.comparison_measures import describe_key, qualifiers
from server_app.domains.assistant_query.paging import PageExpired, remember_query
from server_app.domains.assistant_query.query import authorized_snapshot, query_data
from tests.assistant_acceptance_corpus import ADMIN, STAFF, create_database

TODAY = date(2026, 12, 2)


class ComparisonCalendarTests(unittest.TestCase):
    def test_month_to_cutoff_and_counterpart_clamp_without_crossing_month_or_business_today(self):
        for phrase, end, base in (
            ("十一月截至十一月十七日，跟十月同期有什么差额", "2026-11-17", "2026-10-17"),
            ("截至11月17日，10月同期差多少", "2026-11-17", "2026-10-17"),
            ("11月截至十七号，10月差多少", "2026-11-17", "2026-10-17"),
            ("截至2日，本月和上月同期的差额", "2026-12-02", "2026-11-02"),
            ("2024年3月截至3月31日和2024年2月同期的差额", "2024-03-31", "2024-02-29"),
            ("2024年3月截至二十九日，2月同期的差额", "2024-03-29", "2024-02-29"),
            ("2024年1月截至10日，12月同期的差额", "2024-01-10", "2023-12-10"),
            ("2026年3月截至31日和2月同期差多少", "2026-03-31", "2026-02-28"),
            ("10月1日至10月9日的技术服务费，同9月同期相差多少", "2026-10-09", "2026-09-09"),
        ):
            with self.subTest(phrase=phrase):
                a, b = period_pair(phrase, TODAY)
                self.assertEqual((a.start.day, b.start.day), (1, 1))
                self.assertEqual((a.end.isoformat(), b.end.isoformat()), (end, base))
        for phrase in (
            "本月截至5号和上月同期的差额",
            "11月截至10月3日与9月的差额",
            "截至3月和2月的差额",
            "本月截至1号又截至2号，跟上月同期的差额",
            "2月截至2月30日和3月相差多少",
        ):
            with self.subTest(phrase=phrase):
                self.assertIsNone(period_pair(phrase, TODAY))

    def test_comparison_direction_and_complete_baseline(self):
        for phrase, start, end, prior_start, prior_end in [
            ("这周比上周", "11-30", "12-02", "11-23", "11-25"),
            ("上周比这周", "11-23", "11-25", "11-30", "12-02"),
            ("跟昨天相比，今天", "12-02", "12-02", "12-01", "12-01"),
            ("11月24日与12月1日的变化", "12-01", "12-01", "11-24", "11-24"),
            ("这周比上周整周", "11-30", "12-02", "11-23", "11-29"),
        ]:
            with self.subTest(phrase=phrase):
                new, old = period_pair(phrase, TODAY)
                self.assertEqual(
                    [v.strftime("%m-%d") for v in (new.start, new.end, old.start, old.end)],
                    [start, end, prior_start, prior_end],
                )

    def test_comparative_prose_does_not_require_a_fixed_list_of_fillers(self):
        measure = describe_key("service_fees")
        for phrase in (
            "我没跟上，技术服务费这周跟上周比，你给我捋个脉络呗？",
            "我做汇报想要有个底；这周的技术服务费对比上周，到底是个什么走势？",
            "技术服务费这个月和上个月放一起瞅一眼，看着是明显抬头了么？",
            "技术服务费，这周 vs 上周，给我捋捋？",
            "就说重点好了，技术服务费这周比上周差了多少，给个直观的感觉。",
        ):
            with self.subTest(phrase=phrase):
                self.assertEqual(qualifiers(phrase, TODAY, measure), [])
        scoped = qualifiers("生物岛的技术服务费这周和上周放一块儿比，啥走势呀？", TODAY, measure)
        self.assertEqual(scoped, [{"field": "sheet.facility", "op": "eq", "value": "bioisland"}])
        scoped = qualifiers("林甲组这个月的技术服务费比上个月贵了没？", TODAY, measure)
        self.assertEqual(scoped, [{"field": "sheet.pi", "op": "person", "value": "林甲"}])
        self.assertEqual(
            qualifiers("8103这周接收笼数比上周多吗？", TODAY, describe_key("receipt_cages"), room_name="屏障房8103"), []
        )
        self.assertIsNone(
            qualifiers("PB-8103这周接收笼数比上周多吗？", TODAY, describe_key("receipt_cages"), room_name="屏障房8103")
        )

    def test_unknown_entity_cost_or_status_must_not_become_an_unfiltered_comparison(self):
        measure = describe_key("service_fees")
        for subject in (
            "青禾的技术服务费",
            "看一下8307的技术服务费",
            "净额超过一万元的技术服务费",
            "只统计某品系的技术服务费",
            "不是生物岛的技术服务费",
            "未归档的技术服务费",
            "给'碧绿'的技术服务费",
            "技术服务费按供应商星级划分",
            "技术服务费，排除组内的",
            "登记小鼠的技术服务费",
        ):
            with self.subTest(subject=subject):
                self.assertIsNone(qualifiers(f"{subject}这周比上周怎样？", TODAY, measure))

    def test_leap_month_and_progress(self):
        new, old = period_pair("本月同比", date(2024, 2, 29))
        self.assertEqual((new.end, old.end), (date(2024, 2, 29), date(2023, 2, 28)))
        new, old = period_pair("这个月比上个月", date(2026, 3, 30))
        self.assertEqual((new.end, old.end), (date(2026, 3, 30), date(2026, 2, 28)))


class PeriodComparisonTests(unittest.TestCase):
    def setUp(self):
        self.root = self.enterContext(TemporaryDirectory())
        self.db = Path(self.root) / "data.sqlite"
        create_database(self.db)
        self.conn = self.enterContext(closing(sqlite3.connect(self.db)))

    def ask(self, question, dialogue=None, **kw):
        return comparison_answer(ADMIN, question, TODAY, dialogue=dialogue, database_path=self.db, **kw)

    def test_ask_attributes_facility_delta_to_matched_historical_months_through_cutoff(self):
        sheet, _ = self.conn.execute("SELECT id,facility FROM technical_service_sheets LIMIT 1").fetchone()
        with self.conn:
            self.conn.executemany(
                "INSERT INTO technical_service_rows (sheet_id,date,quantity,amount_cents) VALUES (?,?,1,?)",
                [
                    (sheet, "2026-10-06", 1400),
                    (sheet, "2026-11-06", 2000),
                    (sheet, "2026-11-23", 7000),
                    (sheet, "2026-10-26", 400),
                ],
            )
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("bounded local comparison")),
        ):
            for question in (
                "技术服务费十一月截至十一月十七日，跟十月同期的差额，哪处设施拉动最大？",
                "截至11月17日的技术服务费，10月同期差多少？按设施核对。",
                "技术服务费11月截至17号、10月同期差了多少，哪一处设施贡献最大？",
            ):
                with self.subTest(question=question):
                    answer = conversation.ask(ADMIN, {"question": question}, database_path=self.db)
                    self.assertIn("增加 6 元", answer["answer"].split("。")[0])
                    self.assertIn("按设施", answer["answer"].split("。")[0])
                    self.assertEqual([answer["results"][i]["rows"][0]["service_fees"] for i in (0, 2)], [20, 14])
                    self.assertIn("2026-10-17", answer["evidence"]["items"][-1]["period"])
            whole = conversation.ask(
                ADMIN, {"question": "十月、十一月的技术服务费差额多少？按设施查一下。"}, database_path=self.db
            )
            self.assertIn("增加 72 元", whole["answer"].split("。")[0])
            self.assertIn("2026-10-31", whole["evidence"]["items"][-1]["period"])
            future = conversation.ask(
                ADMIN, {"question": "本月技术服务费截至20号和上月同期有多少差额？"}, database_path=self.db
            )
            self.assertIn("clarification", future)
            self.assertEqual(future["results"], [])

    def test_oral_comparison_and_authenticated_contributions(self):
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("remote planning")),
        ):
            answer = conversation.ask(ADMIN, {"question": "这周到货的笼数跟上周相比多了没？"}, database_path=self.db)
            self.assertIn("增加 4 笼", answer["answer"])
            follow = conversation.ask(
                ADMIN, {"question": "多在哪儿？", "dialogue": answer["dialogue"]}, database_path=self.db
            )
            self.assertIn("供应商", follow["answer"])
            self.assertEqual(len(follow["results"]), 4)
            self.assertTrue(all(0 <= i < 4 for item in follow["evidence"]["items"] for i in item["resultIndexes"]))
            with self.assertRaises(PageExpired):
                comparison_answer(STAFF, "多在哪儿？", TODAY, dialogue=answer["dialogue"], database_path=self.db)

    def test_partial_registration_and_stale_dont_replace_unknown_with_zero(self):
        with self.conn:
            version = self.conn.execute("select updated_at from intake_batches where id='received'").fetchone()[0]
            lines = [
                {"id": "a", "receiptId": "receipt-a", "quantity": 4},
                {"id": "b", "receiptId": "receipt-b", "quantity": 9},
            ]
            self.conn.execute(
                "insert into reception_registrations values (?,?,?,?,?,?)",
                ("register", "received", version, version, 13, json.dumps({"lines": lines})),
            )
        q = "本周实际接收动物只数比上周多吗？"
        self.assertIn("增加 5 只", self.ask(q)["answer"])
        with self.conn:
            lines.append({"id": "unallocated", "quantity": 9})
            self.conn.execute("update reception_registrations set payload=?", (json.dumps({"lines": lines}),))
        self.assertIn("差额待核实", self.ask(q)["answer"])
        with self.conn:
            self.conn.execute(
                "update reception_registrations set source_batch_version='old',payload=?",
                (json.dumps({"lines": lines[:2]}),),
            )
        raw = query_data(ADMIN, {"dataset": "intake_receipts", "select": ["verifiedQuantity"]}, database_path=self.db)
        self.assertTrue(all(row["verifiedQuantity"] is None for row in raw["rows"]))

    def test_missing_period_zero_count_and_unsupported_filters(self):
        self.assertIn("增长率无定义", self.ask("本月新建反馈跟上月比增长率多少？")["answer"])
        for q in (
            "这周只看红色标记的接收笼数比上周多吗？",
            "本周技术服务费和上周相比，剔除自费项目。",
            "比较两处设施各自记了多少技术服务费",
        ):
            self.assertIsNone(self.ask(q))

    def test_monthly_only_settlement_says_which_months_are_available(self):
        ans = self.ask("这个月报销单登记金额比上个月多吗？")
        self.assertIn("整月", ans["answer"])
        self.assertIn("98.62 元", ans["answer"])
        self.assertIn("差额待核实", ans["answer"])

    def test_frozen_fees_keep_whole_month_distinct_from_daily_progress(self):
        ans = self.ask("林甲组这个月的应缴饲养费比上个月贵了吗？")
        self.assertIn("整月", ans["answer"])
        self.assertIn("12.34 元", ans["answer"])
        self.assertIn("差额待核实", ans["answer"])

    def test_room_uses_actual_allocation_and_range(self):
        response = self.ask("这周接收的笼数比上周多吗？", room_id="room-A", page_room_id="room-A")
        self.assertIn("8103", response["evidence"]["scopeLabels"])
        self.assertIn("逐笼", response["evidence"]["items"][0]["basis"])

    def test_daily_service_fee_change_is_not_interpolated_from_monthly_total(self):
        sheets = self.conn.execute("select id,facility from technical_service_sheets order by facility").fetchall()
        with self.conn:
            for sheet, _facility in sheets:
                for day, amount in (("2026-11-01", 1001), ("2026-12-01", 1102), ("2026-11-07", 5050)):
                    self.conn.execute(
                        "insert into technical_service_rows (sheet_id, date, quantity, amount_cents) values (?,?,?,?)",
                        (sheet, day, 1, amount),
                    )
        response = self.ask("这个月技术服务费比上个月多在哪些设施？")
        self.assertIn("增加 3.03 元", response["answer"])
        self.assertIn("增加 1.01 元", response["answer"])

    def test_split_room_and_inherited_fee_filters_are_never_generalized(self):
        split = self.ask("这周接收的笼数比上周按房间拆分。")
        self.assertIn("同一接收批次可分到多个", split["answer"])
        self.assertFalse(split["results"])
        for inherited in [
            {"filters": [{"field": "source", "op": "eq", "value": "frozen"}]},
            {"filters": [{"field": "payableAmount", "op": "gt", "value": 10}]},
            {"filters": [{"field": "pi", "op": "contains", "value": "林"}]},
            {"whereRelated": [{"relation": "sheet"}]},
        ]:
            with self.subTest(scope=inherited):
                scope = {
                    "dataset": "feeding_fee_monthly",
                    "metrics": [{"op": "sum", "field": "payableAmount", "as": "value"}],
                    **inherited,
                }
                with authorized_snapshot(ADMIN, database_path=self.db) as (_, _, access):
                    token = remember_query({"roomId": None, "queryScopes": [scope]}, access, None, dialogue_scope=True)
                answer = self.ask("本月和上月相比，多了没？", dialogue={"queryToken": token})
                self.assertFalse(answer["results"])
                self.assertIn("条件", answer["answer"])

    def test_scope_token_retains_units_or_accepts_explicit_refinement(self):
        initial = self.ask("比较这周和上周的接收笼数。")
        answer = self.ask("那比上周多几只？", dialogue={"queryToken": initial["_queryToken"]})
        self.assertIn("实际接收核实只数", answer["answer"])
        self.assertNotIn("接收笼数", answer["answer"])
        self.assertIn("待核实", answer["answer"])

    def test_ask_headline_answers_both_units_and_preserves_the_order_of_a_comparison(self):
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("verified local comparison")),
        ):
            dual = conversation.ask(
                ADMIN, {"question": "接收笼数和核实只数这周比上周有啥变化？"}, database_path=self.db
            )
            headline = dual["answer"].split("。")[0]
            self.assertIn("增加 4 笼", headline)
            self.assertIn("实际接收核实只数差额待核实", headline)
            reverse = conversation.ask(ADMIN, {"question": "上周与这周相比，实际接收笼数如何？"}, database_path=self.db)
            self.assertIn("减少 4 笼", reverse["answer"].split("。")[0])
            room = conversation.ask(
                ADMIN, {"question": "8103这周的接收次数和笼数比上周多了吗？"}, database_path=self.db
            )
            self.assertIn("8103", room["answer"].split("。")[0])
            self.assertTrue(all(item["rows"] for item in room["results"]))
            for table in room["results"]:
                self.assertIn("records", table["rows"][0])

    def test_ordinary_query_token_can_supply_scope_and_period_for_a_short_breakdown(self):
        sheet, facility = self.conn.execute("SELECT id,facility FROM technical_service_sheets LIMIT 1").fetchone()
        with self.conn:
            self.conn.executemany(
                "INSERT INTO technical_service_rows (sheet_id,date,quantity,amount_cents) VALUES (?,?,1,?)",
                [(sheet, "2026-11-23", 900), (sheet, "2026-11-30", 1200), (sheet, "2026-11-29", 8000)],
            )
        plan = {
            "queries": [
                {
                    "dataset": "technical_service_rows",
                    "metrics": [{"op": "sum", "field": "amount", "as": "amountSum"}],
                    "filters": [
                        {"field": "sheet.facility", "op": "eq", "value": facility},
                        {"field": "date", "op": "during", "value": ["2026-11-30", "2026-12-06"]},
                    ],
                }
            ]
        }
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_plan", return_value=plan),
            patch.object(conversation, "_review", return_value={"status": "ok"}),
        ):
            previous = conversation.ask(ADMIN, {"question": "这周技术服务的登记金额是多少？"}, database_path=self.db)
        with (
            patch.object(conversation, "business_today", return_value=TODAY),
            patch.object(conversation, "_call_model", side_effect=AssertionError("authenticated date and measure")),
        ):
            answer = conversation.ask(
                ADMIN, {"question": "差额到底从哪来的？", "dialogue": previous["dialogue"]}, database_path=self.db
            )
        self.assertEqual(len(answer["results"]), 4)
        self.assertIn("增加 3 元", answer["answer"].split("。")[0])
        self.assertIn("按设施", answer["answer"].split("。")[0])
        self.assertEqual([answer["results"][i]["rows"][0]["service_fees"] for i in (0, 2)], [12, 9])
        evidence = answer["evidence"]["items"]
        self.assertEqual(evidence[-1]["resultIndexes"], [1, 3])
        self.assertIn("2026-11-25", evidence[-1]["period"])

    def test_fee_window_checks_each_requested_month_for_each_pi(self):
        from server_app.domains.assistant_query.comparison_fees import fee_period
        from server_app.domains.assistant_query.grounding import Period

        period = Period("十月至十一月", date(2026, 10, 1), date(2026, 11, 30))
        with authorized_snapshot(ADMIN, database_path=self.db) as (conn, deadline, _):
            values, groups, note, _ = fee_period(
                conn, deadline, period, "payableAmount", [{"field": "pi", "op": "person", "value": "林甲"}], {}
            )
        total, gap, records, known = values
        self.assertIsNone(total)
        self.assertEqual((gap, records, known), (1, 1, 12.34))
        self.assertTrue(groups)
        self.assertIn("2026-10", note)

    def test_explicit_cross_source_followup_never_expands_to_all_people(self):
        from server_app.domains.assistant_query.intent import Scope

        pi = Scope("current_animals", "不存在的人", person_role="pi", iacuc="C-999")
        phrase = "本月应缴饲养费比上月多多少？"
        whole = self.ask(phrase, context=pi)
        self.assertIn("12.34 元", whole["answer"])
        bound = self.ask("那" + phrase, context=pi)
        self.assertNotIn("12.34 元", bound["answer"])
        self.assertIn("C-999", bound["evidence"]["scopeLabels"])
        self.assertIn("不存在的人", bound["evidence"]["scopeLabels"])
        self.assertTrue(bound["_continues"])
        blocked = self.ask("那本月新建反馈比上月增加多少？", context=pi)
        self.assertFalse(blocked["results"])
        self.assertIn("项目负责人", blocked["answer"])
        room = Scope("current_animals", "林甲", person_role="pi", room_id="room-A")
        self.assertIn("房间", self.ask("那" + phrase, context=room)["answer"])
        self.assertFalse(self.ask("那" + phrase, context=room)["results"])
