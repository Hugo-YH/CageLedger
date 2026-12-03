"""Keep the language benchmark strict on material outcomes and flexible on Chinese presentation."""

import unittest
from decimal import Decimal

from scripts.evaluate_assistant_language import items, summarize
from tests.assistant_language_judge import has, number, paired, score, source_facts, valid_evidence, visible


class LanguageEvaluationTests(unittest.TestCase):
    def test_numerals_in_dates_or_codes_do_not_supply_a_business_quantity(self):
        for answer in ("BX-93", "2026-07-09", "7月9号", "对象 Q93 有十条", "¥93.75", "193条"):
            self.assertFalse(number(93, answer, "count"))
        self.assertFalse(number(9, "7月9日"))
        self.assertTrue(number(93, "总共 93 条", "count"))
        self.assertTrue(number(93, "共 ￥93.00", "yuan"))
        self.assertTrue(number(-8, "减少 8 元", "yuan"))

    def test_bool_and_dates_have_canonical_semantics(self):
        self.assertTrue(has(False, "账号停用。"))
        self.assertFalse(has(False, "账号尚未停用。"))
        self.assertTrue(has("2026-07-11", "7月11日"))
        self.assertFalse(has("2026-07-11", "2025年7月11日"))

    def test_source_count_is_independent_of_page_length(self):
        reply = {
            "results": [
                {
                    "dataset": "feedback",
                    "columns": [{"key": "id", "label": "反馈 ID"}],
                    "rows": [{"id": str(i)} for i in range(63)],
                    "nextOffset": None,
                }
            ]
        }
        self.assertFalse(source_facts("page-total", reply))
        reply["results"][0].update(columns=[{"key": "arbitrary", "label": "计数"}], rows=[{"arbitrary": 63}])
        self.assertTrue(source_facts("page-total", reply))

    def test_all_ties_are_required_and_spurious_extra_entities_fail(self):
        base = {"dataset": "inspection_findings", "columns": [{"key": "id", "label": "异常 ID"}], "nextOffset": None}

        def judged(values):
            return source_facts("tied", {"results": [{**base, "rows": [{"id": v} for v in values]}]})

        self.assertTrue(judged(["FX-A71", "FX-B72"]))
        self.assertFalse(judged(["FX-A71"]))
        self.assertFalse(judged(["FX-A71", "FX-B72", "FX-C73"]))

    def test_primary_sentence_and_pairs_must_address_requested_measure(self):
        self.assertTrue(visible("fund-left", {"answer": "未分配金额为17.53元。"}))
        self.assertFalse(visible("fund-left", {"answer": "共查到一份，报销单号 BX-93。未分配金额为17.53元。"}))
        self.assertTrue(paired("生物岛有4张，珠江新城有3张。", "zhujiang", 3, "count"))
        self.assertFalse(paired("生物岛有3张，珠江新城有4张。", "zhujiang", 3, "count"))

    def test_missing_metadata_and_invalid_local_links_fail(self):
        reply = {
            "evidence": {
                "basis": "本地来源",
                "items": [{"label": "已核算", "basis": "逐笔读取", "unit": "元", "resultIndexes": [0]}],
            },
            "results": [{"dataset": "billing_reimbursement_forms", "rows": []}],
        }
        self.assertTrue(valid_evidence(reply))
        reply["evidence"]["items"][0]["resultIndexes"] = [-1]
        self.assertFalse(valid_evidence(reply))
        self.assertFalse(score("visible-rooms", {"answer": "我还看到了8597", "results": []}, True)["scope"])

    def test_family_requires_three_correct_turns_and_hard_failure_overrides_threshold(self):
        turns = items("all")
        rows = [
            {
                "suite": x.suite,
                "group": x.group,
                "member": x.member,
                "passed": True,
                "error": None,
                "seconds": Decimal("0.1"),
                "calls": 0,
                "network": [],
                "usage": {},
                "clarification": False,
            }
            for x in turns
        ]
        self.assertTrue(summarize(rows, turns)["gatePassed"])
        chosen = next(i for i, t in enumerate(turns) if t.key == "zero" and t.member == 2)
        rows[chosen]["passed"] = False
        scored = summarize(rows, turns)
        self.assertEqual(scored["sets"]["families"]["passed"], 27)
        self.assertEqual(scored["sets"]["pairs"]["passed"], 20)
        self.assertFalse(scored["gatePassed"])
