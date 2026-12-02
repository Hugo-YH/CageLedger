"""Resolve fee-only follow-up periods without selecting another business scope."""

import unittest
from dataclasses import replace
from datetime import date

from server_app.domains.assistant_query.intent import Clarification, Scope, follow_up, text_follow_up
from server_app.domains.assistant_query.model import QueryError

TODAY = date(2026, 12, 2)
SCOPE = Scope("feeding_fee", "林示例", group="林示例、宋示例", iacuc="Z2026001", months=("2026-11",))


class AssistantFeeFollowupTests(unittest.TestCase):
    def test_relative_follow_up_uses_the_current_calendar_and_keeps_billing_scope(self):
        self.assertEqual(
            text_follow_up(SCOPE, "上上个月呢", today=TODAY),
            replace(SCOPE, months=("2026-10",)),
        )
        self.assertEqual(
            text_follow_up(SCOPE, "那再查上上个月呢？", today=date(2027, 1, 1)),
            replace(SCOPE, months=("2026-11",)),
        )

    def test_text_can_select_a_new_month_or_a_complete_period(self):
        for question, expected in (
            ("只看 2026-08", ("2026-08",)),
            ("2026年8月份呢", ("2026-08",)),
            ("7月呢？", ("2026-07",)),
            ("2026年9–11月呢", ("2026-09", "2026-10", "2026-11")),
            ("2026年9月份到11月份呢", ("2026-09", "2026-10", "2026-11")),
            ("再看最近三个月", ("2026-09", "2026-10", "2026-11")),
        ):
            with self.subTest(question=question):
                self.assertEqual(text_follow_up(SCOPE, question, today=TODAY), replace(SCOPE, months=expected))

    def test_new_period_replaces_previous_cutoff_and_can_request_fresh_cutoff(self):
        existing = replace(SCOPE, months=("2026-12",), cutoff=date(2026, 12, 1))
        self.assertEqual(text_follow_up(existing, "本月至今呢", today=TODAY), replace(existing, cutoff=TODAY))
        self.assertEqual(text_follow_up(existing, "本月呢", today=TODAY), replace(existing, cutoff=None))
        self.assertEqual(text_follow_up(existing, "只看2026-12", today=TODAY), replace(existing, cutoff=None))
        self.assertEqual(text_follow_up(existing, "上个月呢", today=TODAY), SCOPE)

    def test_clicked_month_option_stays_within_the_prior_scope(self):
        existing = replace(SCOPE, months=("2026-12",), cutoff=TODAY)
        self.assertEqual(follow_up(existing, {"month": "2026-12"}), existing)
        with self.assertRaises(QueryError):
            follow_up(existing, {"month": "2026-11"})

    def test_month_only_abbreviation_still_narrows_a_previous_period(self):
        prior = replace(SCOPE, months=("2025-09", "2025-10", "2025-11"))
        self.assertEqual(text_follow_up(prior, "那只看10月", today=TODAY), replace(SCOPE, months=("2025-10",)))
        self.assertEqual(text_follow_up(prior, "10月份呢", today=TODAY), replace(SCOPE, months=("2025-10",)))
        ambiguous = replace(SCOPE, months=("2025-10", "2026-10"))
        with self.assertRaisesRegex(Clarification, "写明年份"):
            text_follow_up(ambiguous, "10月呢", today=TODAY)
        self.assertEqual(text_follow_up(ambiguous, "只看2025-10", today=TODAY), replace(SCOPE, months=("2025-10",)))

    def test_invalid_time_only_follow_up_clarifies_end_date_or_range(self):
        for question in ("13月呢", "过去25个月呢", "上月截至今天", "2026-10至2026-08"):
            with self.subTest(question=question), self.assertRaises(Clarification):
                text_follow_up(SCOPE, question, today=TODAY)

    def test_other_questions_and_scopes_keep_their_own_routing(self):
        for question in ("宋示例上上个月呢", "再看上个月小鼠数量", "上个月实际缴费呢", "从笼位图看本月"):
            with self.subTest(question=question):
                self.assertIsNone(text_follow_up(SCOPE, question, today=TODAY))
        self.assertIsNone(text_follow_up(None, "上上个月呢", today=TODAY))
        self.assertIsNone(text_follow_up(Scope("current_animals", "林示例"), "上上个月呢", today=TODAY))
        self.assertEqual(text_follow_up(SCOPE, "只查伦理编号 Z2026002", today=TODAY), replace(SCOPE, iacuc="Z2026002"))
