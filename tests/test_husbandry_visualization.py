"""The chart payload uses all eligible rows and the same cutoff as the detailed sheets."""

import unittest
from unittest.mock import patch

from server_app.domains.husbandry import service
from server_app.domains.husbandry.reports import build_report
from tests.test_husbandry_reports import sheet


def total(report, period, facility="all"):
    return next(row for row in report["sections"][0]["rows"] if row["period"] == period and row["facility"] == facility)


class ReportChartTests(unittest.TestCase):
    def test_full_scope_before_paging_excludes_other_rooms_and_comparison_month(self):
        rows = [
            sheet(str(i), cages=1, roomId=str(i), roomName="饲养间" + str(i), iacuc="X" + str(i)) for i in range(55)
        ]
        rows.extend([sheet("other", cages=800, facility="bioisland"), sheet("prev", "2025-12", cages=500)])
        with (
            patch.object(service, "today", return_value="2026-01-09"),
            patch.object(service, "arrivals", return_value=[]),
            patch.object(service.repo, "rooms", return_value={}),
            patch.object(service.repo, "sheets", return_value=rows),
            patch.object(service, "ledger", side_effect=lambda entry, *_: entry),
        ):
            options = dict(period="2026-01", section="rooms", facility="zhujiang")
            first = service.snapshot(None, options)
            second = service.snapshot(None, {**options, "page": 2})
            scoped = service.snapshot(None, {**options, "roomId": "53", "iacuc": "x53"})
            export = service.snapshot(None, {**options, "version": first["version"]}, export=True)
        self.assertEqual(len(first["sections"][1]["rows"]), 50)
        self.assertEqual(len(second["sections"][1]["rows"]), 5)
        self.assertEqual(first["charts"], second["charts"])
        self.assertNotIn("charts", export)
        self.assertEqual(len(export["sections"][1]["rows"]), 55)
        chart = first["charts"]
        self.assertEqual(len(chart["rooms"]), 55)
        self.assertEqual(chart["species"][0]["cages"], 55)
        self.assertEqual(chart["islandSpecies"], [])
        self.assertEqual(len(chart["days"]), 9)
        self.assertEqual([r["date"] for r in chart["days"] if r["dateType"]], ["2026-01-02", "2026-01-09"])
        self.assertEqual(sum(r["cages"] for r in chart["days"]), total(export, "2026-01", "zhujiang")["cageDays"])
        self.assertEqual(scoped["charts"]["rooms"][0]["name"], "饲养间53")
        self.assertEqual(len(scoped["charts"]["rooms"]), 1)

    def test_missing_and_zero_have_distinct_points_and_friday_month_end_is_unique(self):
        row = sheet("one", "2026-07", cages=0)
        row["days"][0]["cages"] = None
        chart = build_report("2026-07", [row], [], "2026-08-01", {}, include_charts=True)["charts"]
        self.assertIsNone(chart["days"][0]["cages"])
        self.assertEqual(chart["days"][1]["cages"], 0)
        self.assertEqual(chart["rooms"][0]["cages"], 0)
        self.assertEqual([r["dateType"] for r in chart["days"] if r["dateType"]], ["周五"] * 4 + ["周五、月末"])
        self.assertEqual(chart["before"]["recordedAvgCages"], 0)

    def test_before_and_after_use_daily_values_and_only_latest_month_for_stock(self):
        rabbit = sheet("rabbit", "2026-02", facility="bioisland", species="兔", cages=7, animals=7)
        for i, day in enumerate(rabbit["days"]):
            day.update(originalCages=2, derivedCages=7, cageConflict=(i == 0))
        pig = sheet("pig", "2026-02", roomId="GP", facility="bioisland", species="豚鼠", cages=None, animals=5)
        rows = [sheet("jan", cages=3), rabbit, pig]
        report = build_report("2026", rows, [], "2026-02-01", {}, include_charts=True)
        chart = report["charts"]
        self.assertEqual(chart["days"], [])
        self.assertEqual(chart["conflicts"], 1)
        self.assertEqual(chart["derivedCages"], 7)
        self.assertEqual(chart["before"], {"cages": 2, "cageDays": 95, "recordedAvgCages": 3, "recordedMaxCages": 3})
        self.assertEqual(total(report, "2026")["cageDays"], 100)
        self.assertEqual(len(chart["species"]), 2)
        self.assertEqual(chart["islandSpecies"][0]["cages"], 7)
        self.assertIsNone(chart["islandSpecies"][1]["cages"])
        self.assertEqual(chart["islandSpecies"][1]["registered"], 5)
        self.assertEqual(chart["islandSpecies"][1]["missingCages"], 1)
        self.assertIn("生物岛豚鼠期末笼数待补", total(report, "2026")["status"])
        daily = next(section["rows"] for section in report["sections"] if section["key"] == "daily")
        self.assertIn("豚鼠笼数待补", next(day for day in daily if day["species"] == "豚鼠")["status"])
        empty = build_report("2026", rows, [], "2026-03-01", {}, include_charts=True)["charts"]
        self.assertIsNone(empty["derivedCages"])
        self.assertIsNone(empty["before"]["cages"])
        self.assertEqual(empty["rooms"], [])
