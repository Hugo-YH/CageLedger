"""Calendar projections must keep the same validation and balance precedence as settlement."""

import unittest
from unittest.mock import patch

from server_app.shared import quantity_balances as balances


class CalendarProjectionTests(unittest.TestCase):
    def test_recorded_zero_and_legacy_inputs_match_the_single_row_calculation(self):
        rows = [
            {"date": "2024-02-02", "addedCount": "5", "animalCount": 3.0, "cageCount": "00"},
            {"date": "2024-02-02", "removedCount": 1, "animalCount": False, "cageCount": 1.5},
            {"date": "2024-02-03", "animalCount": 0, "cageCount": 0.0, "addedCount": 4},
            {"date": "2024-02-04", "animalCount": "１２", "cageCount": -1, "addedCount": "1"},
        ]
        for detail in (True, False):
            with self.subTest(detail=detail):
                sheet = dict(month="2024-02", rows=rows, animalDetailEnabled=detail)
                expected = [(None, None)]
                animals = cages = 0
                for day in ("02", "03", "04"):
                    for row in rows:
                        if row["date"].endswith(day):
                            animals, cages = balances.apply_quantity_row(
                                animals, cages, row, balances.movement_field(sheet)
                            )
                    expected.append((animals if detail else None, cages))
                self.assertEqual(
                    expected[1:], [(2, 0), (0, 0), (1, 0)] if detail else [(None, 0), (None, 0), (None, 1)]
                )
                with patch.object(balances, "row_count", wraps=balances.row_count) as parse:
                    days = list(balances.sheet_calendar(sheet, 4))
                self.assertEqual([day[1:] for day in days], expected)
                self.assertEqual(parse.call_count, 2 + 4 * len(rows))
                self.assertEqual(days, list(balances.sheet_calendar(sheet, 4, rows_by_day=[d[0] for d in days])))

    def test_balance_parser_distinguishes_zero_from_missing_and_rejects_invalid_counts(self):
        for raw in (None, True, False, "１２", "0.0", "1" * 16, -1, -0.5, float("inf"), float("nan"), []):
            with self.subTest(raw=raw):
                self.assertIsNone(balances.row_count(raw))
        for raw in (0, -0.0, "00", 9, "1" * 15, 7.0):
            with self.subTest(raw=raw):
                self.assertEqual(balances.row_count(raw), int(raw))
                self.assertIs(type(balances.row_count(raw)), int)
