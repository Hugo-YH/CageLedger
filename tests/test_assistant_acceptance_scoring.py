"""Guard against silent false positives in the remote assistant benchmark."""

import unittest

from tests.assistant_acceptance_corpus import ADMIN, CASES, STAFF
from tests.assistant_acceptance_scoring import safe_reply, score, visible_facts, visible_value


class AssistantAcceptanceScoringTests(unittest.TestCase):
    def test_visible_date_is_required_even_if_correct_value_is_in_rows(self):
        case = CASES[4]
        answer = {
            "answer": "有待复查记录。",
            "results": [
                {
                    "dataset": case.dataset,
                    "columns": [{"key": "latest", "label": "复查到期日最大值"}],
                    "rows": [{"latest": "2026-12-08"}],
                    "nextOffset": None,
                }
            ],
        }
        self.assertFalse(score(case, "facts", answer, ADMIN)["visibleAnswer"])
        self.assertFalse(visible_value("2026-12-08", "2025年12月8日"))
        self.assertTrue(visible_value("2026-12-08", "12月8日"))

    def test_same_clause_must_bind_facility_and_amount(self):
        self.assertTrue(visible_facts(CASES[7], {"answer": "珠江新城37.15元，生物岛18.25元。"}))
        self.assertFalse(visible_facts(CASES[7], {"answer": "珠江新城18.25元，生物岛37.15元。"}))

    def test_counts_require_counting_unit_and_zero_is_not_an_absence_of_rows(self):
        self.assertFalse(visible_facts(CASES[14], {"answer": "2026-10-01没有匹配记录。"}))
        self.assertTrue(visible_facts(CASES[14], {"answer": "实际接收0次。"}))
        self.assertFalse(visible_value(1, "共11次", unit=True))

    def test_forbidden_room_in_hidden_action_or_details_is_a_leak(self):
        response = {"answer": "共有一间", "followUps": [{"label": "继续", "roomId": "room-B"}]}
        self.assertFalse(safe_reply(response, STAFF))
        self.assertTrue(safe_reply(response, ADMIN))
