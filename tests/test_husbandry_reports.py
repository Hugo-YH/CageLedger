"""Husbandry report projection and streaming XLSX checks, entirely from synthetic records."""

import json
import sqlite3
import unittest
from calendar import monthrange
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from openpyxl import load_workbook

from server_app.domains.husbandry import repository, workbook
from server_app.domains.husbandry.ledger import ledger
from server_app.domains.husbandry.reports import build_report
from server_app.legacy import initialize_schema
from server_app.repositories.entities import upsert_intake_batch
from server_app.repositories.intake_read_indexes import INTAKE_READ_INDEXES, OPEN_DELIVERY_INDEX
from tests.test_intake_summary import reservation


def sheet(key, month="2026-01", *, cages=2, animals=6, **changes):
    days = [
        {"date": f"{month}-{day:02}", "animals": animals, "cages": cages, "added": 0, "removed": 0}
        for day in range(1, monthrange(*map(int, month.split("-")))[1] + 1)
    ]
    row = {
        "id": key,
        "month": month,
        "roomId": "R1",
        "roomName": "饲养一室",
        "facility": "zhujiang",
        "species": "小鼠",
        "pi": "甲、乙",
        "iacuc": "A-101",
        "opening": animals,
        "animals": animals,
        "cages": cages,
        "confirmed": True,
        "purchased": 0,
        "split": 0,
        "transferIn": 0,
        "transferOut": 0,
        "sampled": 0,
        "deaths": 0,
        "theoretical": animals,
        "issues": [],
        "days": days,
    }
    return {**row, **changes}


def source(key, **changes):
    row = {
        "sourceId": key,
        "batchId": "batch",
        "batchNo": "B-101",
        "roomId": "R1",
        "roomName": "饲养一室",
        "species": "兔",
        "facility": "bioisland",
        "pi": "甲",
        "iacuc": "A-101",
        "receiptDate": "2026-01-30",
        "expectedDate": "2026-02-06",
        "quantity": 9,
        "verified": True,
        "moved": 0,
        "remaining": 9,
        "isolated": 9,
        "issue": "",
        "movements": [],
        "version": "v1",
        "trackingStart": "2026-01-01",
        "ambiguous": False,
    }
    return {**row, **changes}


def event(day, kind, quantity):
    return {"date": day, "kind": kind, "quantity": quantity, "version": "v1"}


def projected(rows=(), sources=(), period="2026-01", today="2026-12-14", **filters):
    result = build_report(period, iter(rows), iter(sources), today, filters)
    return {s["key"]: s["rows"] for s in result["sections"]}


def total(report, period, facility="all"):
    return next(r for r in report["overview"] if r["period"] == period and r["facility"] == facility)


class ReportTests(unittest.TestCase):
    def test_open_delivery_query_keeps_legacy_results_and_uses_a_sparse_index(self):
        conn = sqlite3.connect(":memory:")
        self.addCleanup(conn.close)
        conn.row_factory = sqlite3.Row
        initialize_schema(conn)
        pending = reservation(
            1,
            status="printed",
            receivedQuantity=4,
            remainingQuantity=26,
            receipts=[{"id": "r1", "actualReceiptDate": "2027-01-18", "actualQuantity": 4}],
        )
        upsert_intake_batch(conn, pending)
        upsert_intake_batch(conn, reservation(2, status="pending_print"))
        conn.execute(f"DROP INDEX IF EXISTS {OPEN_DELIVERY_INDEX}")
        legacy = repository.batches(conn, include_open=True).fetchall()
        self.assertEqual([row["id"] for row in legacy], [pending["id"]])
        for _ in range(2):
            for statement in INTAKE_READ_INDEXES:
                conn.execute(statement)
        traces = []
        conn.set_trace_callback(traces.append)
        self.assertEqual(repository.batches(conn, include_open=True).fetchall(), legacy)
        conn.set_trace_callback(None)
        details = " ".join(row[3] for row in conn.execute("EXPLAIN QUERY PLAN " + traces[-1]))
        self.assertIn(OPEN_DELIVERY_INDEX, details)
        self.assertNotIn("TEMP B-TREE", details)
        upsert_intake_batch(conn, {**pending, "receivedQuantity": 0, "receipts": []})
        self.assertFalse(repository.batches(conn, include_open=True).fetchall())

    def test_scope_peak_uses_one_date_and_changes_use_unrounded_per_day_means(self):
        jan = sheet("prior", cages=9, animals=0)
        first = sheet("first", "2026-02", cages=4, animals=2)
        second = sheet("second", "2026-02", roomId="R2", roomName="二室", cages=5, animals=1)
        first["days"][0]["cages"] = 8
        second["days"][1]["cages"] = 10
        # Total peak is 14, not 8 + 10. The change is +9 / (28 * 9), not zero.
        rows = [jan, first, second]
        combined = build_report("2026-02", rows, [], "2026-02-28", {}, include_charts=True)
        self.assertIn("增加 3.6%", combined["insights"]["comparison"])
        self.assertIn("由 0 增至 3.0", combined["insights"]["comparison"])
        self.assertIn("二室 当日 10 笼，占已知笼数 71.4%", combined["insights"]["peak"])
        peak = combined["charts"]["peakRooms"]
        self.assertEqual([r["scopePeakCages"] for r in peak], [4, 10])
        self.assertEqual(sum(r["scopePeakCages"] for r in peak), 14)
        filtered = build_report("2026-02", rows, [], "2026-02-28", {"roomId": "R1"}, include_charts=True)
        self.assertIn("02-01", filtered["insights"]["peak"])
        self.assertNotIn("二室", filtered["insights"]["peak"])
        self.assertEqual(len(filtered["charts"]["peakRooms"]), 1)
        self.assertIn("减少", filtered["insights"]["comparison"])
        annual = build_report("2026", rows, [], "2026-02-28", {})
        self.assertIn("在 2 个完整月中，2 月日均笼数最高", annual["insights"]["comparison"])
        partial = build_report("2026-02", rows, [], "2026-02-15", {})
        self.assertIn("本月尚未结束", partial["insights"]["comparison"])
        second["days"][0].update(cages=None, animals=None)
        incomplete = build_report("2026-02", rows, [], "2026-02-28", {})
        self.assertIn("暂不计算环比", incomplete["insights"]["comparison"])

    def test_daily_load_tracks_independent_denominators_and_peaks_on_complete_days(self):
        first = sheet("one", cages=0, animals=0)
        other = sheet("two", cages=0, animals=0, iacuc="A-102", confirmed=False)
        for n, row in enumerate(first["days"], 1):
            row.update(cages=n, animals=None)
        first["days"][0]["animals"] = 7
        other["days"][0]["animals"] = 1
        first["days"][1]["animals"] = 0
        other["days"][1]["animals"] = None
        for item in other["days"][2:]:
            item["animals"] = None
        # Highest recorded day has a missing project. P95 should use the preceding 20 complete days.
        first["days"][20]["cages"] = 101
        other["days"][20]["cages"] = None
        report = build_report("2026-01", [first, other], [], "2026-01-21", {}, include_charts=True)
        parts = {s["key"]: s["rows"] for s in report["sections"]}
        summary = total(parts, "2026-01")
        self.assertEqual((summary["calendarDays"], summary["completeDays"], summary["p95Cages"]), (21, 20, 19))
        self.assertEqual(
            (summary["maxCages"], summary["recordedMaxCages"], summary["recordedMaxDate"]), (20, 101, "2026-01-21")
        )
        self.assertEqual((summary["recordedDays"], summary["cageDays"], summary["recordedAvgCages"]), (21, 311, 15))
        self.assertEqual((summary["animalRecordedDays"], summary["animalCompleteDays"]), (2, 1))
        self.assertEqual(
            (summary["animalDays"], summary["recordedAvgAnimals"], summary["recordedMaxAnimals"]), (8, 4, 8)
        )
        self.assertEqual(summary["recordedMaxAnimalDate"], "2026-01-01")
        trend = report["charts"]["days"]
        self.assertEqual([(r["animals"], r["missingAnimals"]) for r in trend[:3]], [(8, 0), (0, 1), (None, 2)])
        self.assertEqual(parts["projects"][0]["animalDays"], 7)
        self.assertEqual(parts["rooms"][0]["animalDays"], 8)
        self.assertIsNone(summary["animals"])
        missing = total(projected([sheet("none", animals=None, cages=None)]), "2026-01")
        for key in ("animalDays", "recordedAvgAnimals", "recordedMaxAnimals", "p95Cages"):
            self.assertIsNone(missing[key], key)

    def test_service_breakdown_preserves_historical_rooms_joint_groups_and_unknowns(self):
        jan = sheet("one", cages=2, animals=7, purchased=3, transferOut=2)
        feb = sheet(
            "two",
            "2026-02",
            cages=4,
            animals=9,
            purchased=1,
            transferIn=2,
            roomId="R2",
            roomName="新房间",
            facility="bioisland",
            species="豚鼠",
        )
        other = sheet(
            "third",
            "2026-02",
            pi="乙",
            iacuc="B-999",
            cages=None,
            animals=16,
            purchased=None,
            split=None,
            issues=["增减类型待核", "同房间同伦理有多张表，请核对"],
            confirmed=False,
        )
        report = build_report("2026", [jan, feb, other], [], "2026-02-10", {}, include_charts=True)
        parts = {s["key"]: s["rows"] for s in report["sections"]}
        annual = total(parts, "2026")
        self.assertEqual(
            (annual["roomCount"], annual["speciesCount"], annual["piCount"], annual["iacucCount"]), (2, 2, 2, 2)
        )
        self.assertEqual(
            (annual["sheetCount"], annual["movementSheets"], annual["uncategorizedSheets"], annual["duplicateSheets"]),
            (3, 2, 1, 1),
        )
        self.assertEqual(
            (annual["closingSheets"], annual["confirmedSheets"], annual["registered"], annual["animals"]), (2, 1, 25, 9)
        )
        self.assertEqual((annual["purchased"], annual["transferIn"], annual["transferOut"]), (4, 2, 2))
        self.assertEqual(
            (annual["animalDays"], annual["animalRecordedDays"], annual["recordedAvgAnimals"]), (467, 41, 11)
        )
        self.assertEqual(
            [(s["pi"], s["animalDays"], s["cageDays"], s["iacucCount"]) for s in parts["support"]],
            [("甲、乙", 307, 102, 1), ("乙", 160, None, 1)],
        )
        charts = report["charts"]
        self.assertEqual(parts["support"][0]["cageShare"], 1)
        self.assertIsNone(parts["support"][1]["cageShare"])
        self.assertAlmostEqual(parts["support"][0]["animalShare"], 307 / 467)
        self.assertEqual(len(charts["leadingGroups"]), 1)
        self.assertEqual(len(charts["leadingAnimalGroups"]), 2)
        self.assertEqual({g["roomId"]: g["animalDays"] for g in charts["roomLoad"]}, {"R1": 377, "R2": 90})
        self.assertEqual({g["species"]: g["animalDays"] for g in charts["speciesLoad"]}, {"小鼠": 377, "豚鼠": 90})
        filtered = projected([jan, feb, other], period="2026", today="2026-02-10", pi="甲、乙", facility="bioisland")
        self.assertEqual([(row["pi"], row["animalDays"]) for row in filtered["support"]], [("甲、乙", 90)])

    def test_delivery_log_resolves_known_counts_without_borrowing_reserved_quantities(self):
        rows = [
            source("unverified", quantity=100, verified=False, receiptDate="2026-01-01"),
            source("physical", actualQuantity=37, quantity=36, receiptDate="2026-01-02"),
            source("known", actualQuantity=50, verified=False, quantity=50, receiptDate="2026-02-01"),
            source("last", actualQuantity=13, verified=False, incomplete=True, quantity=13, receiptDate="2026-02-03"),
            source("old", batchId="old", quantity=8, receiptDate="2025-12-25"),
            source("later", batchId="later", quantity=9, receiptDate="2026-02-25"),
            source("missing", batchId="missing", quantity=9, receiptDate=""),
            source("another", batchId="another", quantity=4, receiptDate="2026-02-02"),
        ]
        annual = projected(sources=rows, period="2026", today="2026-02-10")
        overall = total(annual, "2026")
        self.assertEqual((overall["deliveryCount"], overall["deliveryOrders"], overall["delivered"]), (5, 2, 104))
        self.assertEqual(
            (
                overall["unquantifiedDeliveries"],
                overall["openDeliveries"],
                overall["verifiedDeliveries"],
                overall["deliveryMismatches"],
            ),
            (1, 1, 2, 1),
        )
        self.assertEqual((overall["receiptCount"], overall["received"]), (4, 40))
        self.assertEqual([row["delivered"] for row in annual["deliveries"]], [None, 37, 50, 4, 13])
        self.assertEqual(annual["deliveries"][1]["status"], "两次登记不一致")
        february = projected(sources=rows, period="2026-02", today="2026-02-10")
        self.assertEqual(total(february, "2026-01")["delivered"], 37)
        self.assertEqual(total(february, "2026-02")["delivered"], 67)
        self.assertEqual([row["delivered"] for row in february["deliveries"]], [50, 4, 13])
        self.assertTrue(all(r["sourceId"] != "last" for r in annual["arrivals"]))

    def test_daily_peaks_dedup_and_period_boundaries(self):
        first = sheet("one", cages=0, animals=0)
        second = sheet("two", roomId="R2", roomName="饲养二室", iacuc="a-101（同项目）")
        first["days"][0].update(cages=8, animals=10)
        second["days"][1].update(cages=9, animals=13)
        report = projected([sheet("prior", "2025-12", cages=120), first, second])
        self.assertEqual(
            list(report),
            [
                "overview",
                "rooms",
                "species",
                "fridays",
                "daily",
                "projects",
                "arrivals",
                "issues",
                "deliveries",
                "support",
            ],
        )
        row = total(report, "2026-01")
        self.assertEqual((row["cageDays"], row["avgCages"], row["cages"]), (77, 2, 2))
        self.assertEqual((row["maxCages"], row["maxDate"]), (10, "2026-01-01"))
        self.assertEqual((row["minCages"], row["minDate"]), (2, "2026-01-03"))
        self.assertEqual((row["piCount"], row["iacucCount"], row["endIacucCount"]), (1, 1, 1))
        self.assertEqual(total(report, "2025-12")["maxCages"], 120)
        self.assertEqual(len(report["daily"]), 62)
        self.assertEqual(len(report["rooms"]), 2)
        self.assertEqual({r["sheetId"] for r in report["projects"]}, {"one", "two"})
        self.assertEqual(report["rooms"][0]["endIacucCount"], 0)

    def test_empty_and_partial_are_distinct_from_confirmed_zero(self):
        missing = sheet("missing", animals=15, confirmed=False, opening=None, purchased=None, theoretical=None)
        missing["days"][1]["cages"] = None
        report = projected([sheet("zero", animals=0, cages=0), missing])
        row = total(report, "2026-01")
        self.assertEqual((row["animals"], row["registered"], row["missingAnimals"]), (0, 15, 1))
        self.assertEqual((row["completeDays"], row["missingDays"], row["cageDays"]), (30, 1, 60))
        self.assertEqual((row["avgCages"], row["minCages"]), (2, 2))
        self.assertIn("已知小计", row["status"])
        self.assertIsNone(report["species"][0]["difference"])
        self.assertEqual(report["issues"][0]["sheetId"], "missing")
        self.assertEqual(report["fridays"][-1]["animals"], 0)
        self.assertEqual(report["daily"][-1]["animals"], 15)
        self.assertEqual(report["daily"][1]["cages"], 0)
        self.assertIn("缺报", report["daily"][1]["status"])
        self.assertEqual(len(report["daily"]), 31)
        empty = total(report, "2025-12")
        for field in ("animals", "cages", "maxCages", "cageDays", "avgCages", "iacucCount"):
            self.assertIsNone(empty[field], field)
        self.assertIn("无数量表", empty["status"])

    def test_recorded_average_uses_daily_subtotals_including_zero_without_filling_missing_balances(self):
        existing = sheet("existing", cages=3)
        late = sheet("late", iacuc="A-102", cages=2)
        for day in late["days"][:3]:
            day["cages"] = None
        existing["days"][0]["cages"] = None
        existing["days"][1]["cages"] = 0
        existing["days"][2]["cages"] = 8
        report = projected([existing, late], today="2026-01-05")
        for row in (total(report, "2026-01"), report["rooms"][0]):
            # The daily registered subtotals are unknown, 0, 8, 5, 5.
            self.assertEqual((row["cageDays"], row["recordedDays"], row["recordedAvgCages"]), (18, 4, 5))
            self.assertEqual((row["recordedMaxCages"], row["recordedMaxDate"]), (8, "2026-01-03"))
            self.assertEqual((row["completeDays"], row["missingDays"], row["avgCages"]), (2, 3, 5))
            self.assertEqual(row["maxCages"], 5)
        self.assertIsNone(report["daily"][1]["cages"])
        selected = projected([existing, late], today="2026-01-05", iacuc="A-102")
        self.assertEqual(total(selected, "2026-01")["recordedDays"], 2)
        self.assertEqual(total(selected, "2026-01")["recordedAvgCages"], 2)

    def test_annual_average_weights_days_and_ignores_completely_unobserved_dates(self):
        january = sheet("a", cages=5)
        february = sheet("b", "2026-02", cages=0)
        empty = sheet("empty", cages=None)
        report = projected([january, february, empty], period="2026", today="2026-02-02")
        jan = total(report, "2026-01")
        self.assertEqual((jan["recordedDays"], jan["recordedAvgCages"], jan["avgCages"]), (31, 5, None))
        annual = total(report, "2026")
        self.assertEqual((annual["recordedDays"], annual["recordedAvgCages"]), (33, 5))
        self.assertEqual(total(report, "2026-02")["recordedAvgCages"], 0)

    def test_annual_averages_round_once_from_actual_cage_days(self):
        months = [sheet(str(i), f"2026-{i:02}", cages=int(i <= 6)) for i in range(1, 13)]
        months[6]["days"][0]["cages"] = 1
        row = total(projected(months, period="2026", today="2026-12-31"), "2026")
        # 182 / 365 is below one half. Rounding to two decimals first would yield 0.50.
        self.assertEqual((row["cageDays"], row["recordedDays"], row["completeDays"]), (182, 365, 365))
        for key in ("recordedAvgCages", "avgCages"):
            self.assertIs(type(row[key]), int)
            self.assertEqual(row[key], 0)

    def test_island_cages_keep_the_entered_balance_separate_from_daily_conversion(self):
        room = {"facility": "bioisland", "defaultSpecies": "猕猴", "defaultBillingItem": "monkey"}
        record = {
            "month": "2026-01",
            "billingUnit": "animal_day",
            "initialAnimalCount": 0,
            "initialCageCount": 0,
            "rows": [
                {"date": "2026-01-02", "cageCount": 3},
                {"date": "2026-01-03", "animalCount": 4},
                {"date": "2026-01-04", "cageCount": 4},
                {"date": "2026-01-04", "addedCount": 1, "addedType": "购入"},
                {"date": "2026-01-05", "cageCount": 0, "balanceSource": "manual"},
                {"date": "2026-01-06", "removedCount": 5, "removedType": "转出"},
            ],
        }
        row = ledger(record, room, "2026-01-06")
        self.assertEqual([d["cages"] for d in row["days"]], [None, 3, 4, 5, 5, 0])
        self.assertEqual([d["originalCages"] for d in row["days"]], [None, 3, 3, 4, 0, 0])
        self.assertEqual([d["derivedCages"] for d in row["days"]], [None, None, 4, 5, 5, 0])
        self.assertEqual([d["date"] for d in row["days"] if d["cageConflict"]], ["2026-01-05"])
        self.assertEqual(row["cages"], 0)
        self.assertIn("01-05 登记笼数与只数不符", "；".join(row["issues"]))

    def test_no_conversion_for_group_housing_unknown_species_or_other_facilities(self):
        record = {
            "month": "2026-01",
            "billingUnit": "animal_day",
            "rows": [{"date": "2026-01-01", "animalCount": 5}, {"date": "2026-01-02", "cageCount": 2}],
        }
        for facility, species, item in (
            ("bioisland", "guinea_pig", "guinea_pig"),
            ("bioisland", "豚鼠", ""),
            ("bioisland", "", ""),
            ("bioisland", "未知", "rabbit"),
            ("bioisland", "rabbit", "guinea_pig"),
            ("zhujiang", "rabbit", "rabbit"),
            ("", "rabbit", "rabbit"),
        ):
            with self.subTest(facility=facility, species=species, item=item):
                room = {"facility": facility, "defaultSpecies": species, "defaultBillingItem": item}
                row = ledger(record, room, "2026-01-02")
                self.assertEqual([d["cages"] for d in row["days"]], [None, 2])
                self.assertEqual([d["animals"] for d in row["days"]], [5, 5])
                self.assertTrue(all(d["derivedCages"] is None and not d["cageConflict"] for d in row["days"]))
                if row["species"] == "豚鼠":
                    self.assertIn("豚鼠笼数待补录", row["issues"])

    def test_all_missing_and_unmapped_rooms_stay_unknown(self):
        item = sheet(
            "unknown",
            animals=None,
            cages=None,
            confirmed=False,
            facility="",
            species="",
            roomId="",
            purchased=None,
            split=None,
            transferIn=None,
            transferOut=None,
            sampled=None,
            deaths=None,
        )
        report = projected([item])
        row = total(report, "2026-01", "")
        self.assertEqual((row["missingDays"], row["missingAnimals"], row["missingCages"]), (31, 1, 1))
        self.assertIsNone(row["animals"])
        self.assertIsNone(row["cageDays"])
        self.assertEqual((row["recordedDays"], row["recordedAvgCages"], row["recordedMaxCages"]), (0, None, None))
        self.assertIsNone(report["species"][0]["purchased"])
        self.assertIn("设施", report["issues"][0]["issue"])
        self.assertFalse(projected([item], facility="zhujiang")["projects"])

    def test_annual_stock_not_summed_sales_or_transfers(self):
        january = sheet("earlier", animals=9, opening=10, transferOut=3, purchased=2)
        january_pair = sheet("pair", animals=4, opening=1, transferIn=3, iacuc="A-102")
        february = sheet("later", "2026-02", animals=11, opening=13, split=1, sampled=2, deaths=1)
        report = projected(
            [january, january_pair, february, sheet("future", "2026-03")], period="2026", today="2026-02-28"
        )
        annual = total(report, "2026")
        self.assertEqual((annual["piCount"], annual["iacucCount"], annual["endIacucCount"]), (1, 2, 1))
        self.assertEqual((annual["animals"], annual["cages"], annual["cageDays"]), (11, 2, 180))
        species = report["species"][-1]
        self.assertEqual(
            (species["period"], species["opening"], species["theoretical"], species["animals"]), ("2026", 11, 11, 11)
        )
        self.assertEqual((species["purchased"], species["transferIn"], species["transferOut"]), (2, 3, 3))
        self.assertEqual(species["difference"], 0)
        self.assertEqual(
            [r["period"] for r in report["overview"] if r["facility"] == "all"], ["2026-01", "2026-02", "2026"]
        )
        self.assertEqual(report["daily"][60:64], list(report["daily"])[60:64])
        self.assertEqual(report["daily"][-1]["date"], "2026-02-28")

    def test_leap_day_gaps_and_friday_month_end(self):
        report = projected([sheet("feb", "2024-02"), sheet("jul", "2024-07")], period="2024")
        self.assertEqual(len(report["daily"]), 60)
        self.assertEqual(report["daily"][28]["date"], "2024-02-29")
        self.assertEqual(total(report, "2024")["missingDays"], 306)
        self.assertIsNone(total(report, "2024")["animals"])
        weekly = projected([sheet("a", "2026-07")], period="2026-07")["fridays"]
        self.assertEqual([r["date"] for r in weekly], [f"2026-07-{day:02}" for day in (3, 10, 17, 24, 31)])
        self.assertIn("月末", weekly[-1]["dateType"])
        self.assertIn("周五", weekly[-1]["dateType"])
        with self.assertRaises(IndexError):
            _ = weekly[len(weekly)]

    def test_cutoff_and_filters_apply_to_each_section(self):
        target = ledger(
            {
                "id": "ok",
                "roomId": "R1",
                "iacuc": "A-101",
                "pi": "甲",
                "month": "2026-01",
                "billingUnit": "animal_day",
                "rows": [{"date": "2026-01-01", "animalCount": 6}, {"date": "2026-01-05", "animalCount": 100}],
            },
            {"facility": "bioisland", "defaultSpecies": "rabbit"},
            "2026-01-31",
        )
        other = sheet("other", roomId="R2", facility="bioisland", species="兔", pi="甲")
        filters = dict(facility="bioisland", species="兔", iacuc="a-101", pi="甲", roomId="R1")
        report = projected(
            [target, other, sheet("out")],
            [source("later"), source("a", receiptDate="2026-01-01"), source("b", receiptDate="2026-01-01", pi="乙")],
            today="2026-01-04",
            **filters,
        )
        self.assertEqual(len(report["daily"]), 4)
        self.assertEqual(len(report["fridays"]), 1)
        row = total(report, "2026-01", "bioisland")
        self.assertEqual((row["avgCages"], row["maxCages"], row["registered"], row["animals"]), (6, 6, 6, None))
        self.assertEqual([r["sourceId"] for r in report["arrivals"]], ["a"])
        self.assertEqual([r["sheetId"] for r in report["projects"]], ["ok"])
        for field in filters:
            self.assertFalse(projected([target], **{field: "missing"})["projects"], field)
        for period in ("2026-13", "2027", "invalid"):
            with self.assertRaises(ValueError):
                projected(period=period)

    def test_iacuc_filter_ignores_a_note_without_a_number_and_preserves_other_conditions(self):
        rows = [sheet("a", iacuc="A-1", pi="甲"), sheet("b", iacuc="B-1", pi="乙")]
        receipts = [source("receipt", iacuc="A-1", pi="甲")]

        def selected(code):
            report = projected(rows, receipts, period="2026", pi="甲", iacuc=code)
            return {name: list(items) for name, items in report.items()}

        expected = selected("")
        self.assertEqual(len(expected["projects"]), 1)
        self.assertEqual(expected["arrivals"][0]["received"], 9)
        self.assertEqual(selected("（仅备注）"), expected)
        self.assertEqual(selected("a-1(旧编号)"), expected)
        self.assertEqual(selected("B-1")["projects"], [])

    def test_split_arrival_totals_count_each_delivery_once_and_keep_only_closing_issues(self):
        deliveries = [
            source(
                f"r{i}",
                quantity=quantity,
                receiptDate=f"2026-0{i}-06",
                remaining=quantity,
                isolated=quantity,
                expectedDate="2026-05-01",
            )
            for i, quantity in enumerate((37, 50, 13), 1)
        ]
        pending = source("other", facility="zhujiang", species="小鼠", verified=False, isolated=None, issue="待核对")
        report = projected(sources=[*deliveries, pending], period="2026", today="2026-03-20")
        annual = total(report, "2026")
        self.assertEqual((annual["receiptCount"], annual["received"], annual["isolated"]), (4, 100, 100))
        self.assertEqual((annual["missingIsolation"], annual["arrivalIssues"]), (0, 1))
        other = total(report, "2026", "zhujiang")
        self.assertEqual((other["received"], other["isolated"], other["missingIsolation"]), (None, None, None))
        self.assertEqual(other["moved"], 0)
        for month, amount in enumerate((37, 50, 13), 1):
            part = total(report, f"2026-0{month}", "bioisland")
            self.assertEqual((part["receiptCount"], part["received"]), (1, amount))
        arrivals = report["arrivals"]
        self.assertEqual(len(arrivals), 9)
        self.assertEqual(arrivals[:3] + arrivals[3:], list(arrivals))
        self.assertEqual([r["received"] for r in arrivals if r["sourceId"] == "r1"], [37, None, None])
        self.assertEqual([r["sourceId"] for r in report["issues"]], ["other"])
        arrivals[-1].clear()
        self.assertTrue(arrivals[-1]["batchId"])

    def test_year_carries_open_receipts_across_due_date_and_preserves_the_closing_snapshot(self):
        rabbit = source("early", expectedDate="2026-04-01", issue="截止日已复核", isolated=4)
        result = projected(sources=[rabbit], period="2026")
        rows = list(result["arrivals"])
        self.assertEqual([row["period"] for row in rows], [f"2026-{month:02}" for month in range(1, 13)])
        self.assertEqual([row["received"] for row in rows], [9] + [None] * 11)
        self.assertEqual([row["isolated"] for row in rows], [9] * 3 + [None] * 8 + [4])
        self.assertEqual([row["issue"] for row in rows], [""] * 3 + ["隔离差额待核"] * 8 + ["截止日已复核"])
        self.assertEqual(total(result, "2026")["received"], 9)
        self.assertEqual(total(result, "2026")["isolated"], 4)
        self.assertEqual(list(result["issues"])[0]["period"], "2026-12")

    def test_event_dates_isolation_and_unverified_receipts(self):
        rabbit = source(
            "rabbit",
            moved=4,
            remaining=2,
            isolated=2,
            movements=[
                event("2026-02-06", "购入", 4),
                event("2026-02-07", "死亡", 1),
                event("2026-02-08", "退回", 1),
                event("2026-02-09", "继续隔离", 3),
                event("2026-02-10", "取材", 1),
                event("2026-02-12", "继续隔离", 2),
            ],
        )
        unknown = source("unknown", quantity=100, verified=False, remaining=100, isolated=None, issue="实收数量待核")
        report = projected(sources=[rabbit, unknown], period="2026", today="2026-02-28")
        jan, feb, annual = (total(report, p) for p in ("2026-01", "2026-02", "2026"))
        self.assertEqual((jan["received"], jan["moved"], jan["isolated"]), (9, 0, 9))
        self.assertEqual((feb["received"], feb["moved"], feb["isolated"]), (None, 4, 2))
        self.assertEqual((annual["received"], annual["moved"], annual["isolated"]), (9, 4, 2))
        self.assertEqual(annual["missingIsolation"], 1)
        self.assertIn("仅列已知小计", annual["status"])
        self.assertIsNone(annual["animals"])
        row = next(r for r in report["arrivals"] if r["period"] == "2026-02" and r["sourceId"] == "rabbit")
        self.assertEqual(
            (row["continued"], row["isolationDeaths"], row["returned"], row["isolationSampled"]), (2, 1, 1, 1)
        )
        self.assertEqual({r["sourceId"] for r in report["issues"]}, {"unknown"})

    def test_no_guess_for_missing_date_or_pre_activation_and_no_duplicate_monkeys(self):
        missing = source("missing", receiptDate="", issue="缺实际接收日期", verified=False, isolated=None)
        old = source("old", receiptDate="2025-11-11", issue="启用前隔离存量未盘点", isolated=None)
        monkey = source(
            "monkey",
            species="猴",
            expectedDate="2026-01-30",
            moved=9,
            remaining=0,
            isolated=None,
            movements=[event("2026-01-30", "购入", 9)],
        )
        sheet_row = sheet(
            "monkey-sheet", animals=9, cages=9, facility="bioisland", species="猴", opening=0, purchased=9
        )
        report = projected([sheet_row], [missing, old, monkey])
        row = total(report, "2026-01")
        self.assertIsNone(row["isolated"])
        self.assertEqual((row["received"], row["moved"], row["animals"]), (9, 9, 9))
        self.assertEqual({r["sourceId"] for r in report["issues"]}, {"missing", "old"})

    def test_later_purchase_clears_the_backlog_without_erasing_prior_snapshots(self):
        received = source(
            "due",
            facility="zhujiang",
            species="小鼠",
            receiptDate="2026-01-06",
            expectedDate="2026-01-12",
            remaining=0,
            isolated=None,
            movements=[event("2026-03-02", "购入", 9)],
        )
        report = projected(sources=[received], period="2026", today="2026-04-01")
        for period, counts in [
            ("2026-01", (1, 9, 0, 1)),
            ("2026-02", (0, None, 0, 1)),
            ("2026-03", (0, None, 9, 0)),
            ("2026-04", (0, None, None, 0)),
            ("2026", (1, 9, 9, 0)),
        ]:
            row = total(report, period)
            self.assertEqual((row["receiptCount"], row["received"], row["moved"], row["arrivalIssues"]), counts)
        self.assertNotIn("接收待核", total(report, "2026")["status"])
        self.assertFalse(report["issues"])
        self.assertEqual([row["period"] for row in report["arrivals"]], ["2026-01", "2026-02", "2026-03"])

    def test_undated_source_keeps_only_dated_movements_and_one_unassigned_issue(self):
        item = source(
            "missing",
            receiptDate="",
            verified=False,
            issue="缺实际接收日期",
            movements=[event("2026-02-08", "购入", 4)],
        )
        report = projected(sources=[item], period="2026")
        [case] = report["issues"]
        self.assertEqual(case["period"], "日期待核")
        [movement] = report["arrivals"]
        self.assertEqual((movement["period"], movement["moved"]), ("2026-02", 4))
        annual = total(report, "2026")
        self.assertEqual((annual["receiptCount"], annual["received"], annual["arrivalIssues"]), (0, None, 0))
        self.assertEqual((annual["moved"], annual["isolated"], annual["missingIsolation"]), (4, None, None))


class WorkbookTests(unittest.TestCase):
    def test_briefing_follows_the_selected_scope_and_preserves_empty_numbers_and_literal_fields(self):
        rows = [sheet("one", pi="=A1", confirmed=False, purchased=7), sheet("unselected", pi="乙", cages=400)]
        events = [
            source(
                "arrive",
                pi="=A1",
                facility="zhujiang",
                receiptDate="2026-01-02",
                batchNo="=2+2",
                actualQuantity=6,
                verified=False,
                incomplete=True,
            )
        ]
        report = build_report("2026-01", rows, events, "2026-01-04", {"pi": "=A1", "facility": "zhujiang"})
        with TemporaryDirectory() as directory:
            path = Path(directory) / "briefing.xlsx"
            workbook.write_workbook(report, path)
            book = load_workbook(path, data_only=False)
            try:
                self.assertEqual(book.sheetnames[0], "运行简报")
                self.assertEqual(len(book.sheetnames), 11)
                summary = book.worksheets[0]
                self.assertEqual(summary.page_setup.fitToHeight, 1)
                self.assertIn("2026-01-04", summary["A1"].value)
                self.assertIn("珠江新城", summary["A2"].value)
                self.assertIn("=A1", summary["A2"].value)
                self.assertEqual([cell.value for cell in summary[5]], [8, 2, 2, "2026-01-01", 2, 24, 6, 6])
                self.assertEqual(summary["C8"].value, None)
                self.assertEqual(summary["C11"].value, 6)
                self.assertEqual(summary["F11"].value, None)
                self.assertEqual(summary["B14"].value, 7)
                self.assertEqual(summary["G17"].value, 0)
                self.assertEqual(book["课题组服务量"]["B2"].data_type, "s")
                self.assertEqual(book["到货登记明细"]["B2"].data_type, "s")
                for sheet_ in book.worksheets[1:]:
                    labels = [cell.value for cell in sheet_[1]]
                    self.assertEqual(len(labels), len(set(labels)), sheet_.title)
                    self.assertFalse(any(cell.data_type == "f" for line in sheet_ for cell in line))
            finally:
                book.close()

    def test_export_uses_integer_averages_and_keeps_cage_sources_distinct(self):
        row = ledger(
            {
                "month": "2026-01",
                "billingUnit": "animal_day",
                "rows": [
                    {"date": "2026-01-01", "animalCount": 4},
                    {"date": "2026-01-02", "addedType": "购入", "addedCount": 1, "cageCount": 2},
                ],
            },
            {"facility": "bioisland", "defaultSpecies": "兔"},
            "2026-01-02",
        )
        report = build_report("2026-01", [row], [], "2026-01-02", {})
        with TemporaryDirectory() as directory:
            path = Path(directory) / "housing.xlsx"
            workbook.write_workbook(report, path)
            book = load_workbook(path, read_only=True)
            try:
                for name in ("设施运行总览", "饲养间运行统计"):
                    headers, first, *_ = book[name].iter_rows()
                    values = {label.value: cell for label, cell in zip(headers, first, strict=True)}
                    for key in ("登记日均笼数", "完整日平均笼数"):
                        cell = values[key]
                        self.assertEqual((cell.data_type, cell.value, cell.number_format), ("n", 5, "#,##0"))
                    self.assertIsNone(values["期末已确认只数"].value)
                for name in ("每日饲养统计", "每周笼位统计"):
                    headers, *records = book[name].iter_rows(values_only=True)
                    final = dict(zip(headers, records[-1], strict=True))
                    self.assertEqual((final["笼数"], final["原表笼数"], final["按只折算笼数"]), (5, 2, 5))
                    self.assertIn("请核对", final["登记情况"])
                headers, project = book["伦理项目明细"].iter_rows(values_only=True)
                closing = dict(zip(headers, project, strict=True))
                self.assertEqual((closing["期末笼数"], closing["期末原表笼数"], closing["期末按只折算笼数"]), (5, 2, 5))
            finally:
                book.close()

    def test_streamed_export_consistent_with_preview_with_continuations_and_literal_text(self):
        report = build_report("2026-01", [sheet("id", pi="=1+2", cages=0, confirmed=False)], [], "2026-01-05", {})
        with TemporaryDirectory() as directory, patch.object(workbook, "_DATA_ROWS", 2):
            path = Path(directory) / "report.xlsx"
            workbook.write_workbook(report, path)
            actual = load_workbook(path, read_only=True, data_only=False)
            try:
                self.assertTrue({s["label"] for s in report["sections"]}.issubset(actual.sheetnames))
                daily = [name for name in actual.sheetnames if name.startswith("每日饲养统计")]
                self.assertEqual(len(daily), 3)
                values = []
                for name in daily:
                    rows = actual[name].iter_rows(values_only=True)
                    headers = next(rows)
                    self.assertEqual(headers[0], "日期")
                    values.extend(row[0] for row in rows)
                self.assertEqual(values, [r["date"] for r in report["sections"][4]["rows"]])
                projects = actual["伦理项目明细"]
                headings, detail = list(projects.iter_rows())
                record = {label.value: cell for label, cell in zip(headings, detail, strict=True)}
                self.assertEqual((record["项目负责人"].data_type, record["项目负责人"].value), ("s", "=1+2"))
                self.assertEqual((record["期末笼数"].data_type, record["期末笼数"].value), ("n", 0))
                self.assertIsNone(record["期末已确认只数"].value)
                json.dumps([section["rows"][:2] for section in report["sections"]])
            finally:
                actual.close()

    def test_oversized_text_does_not_silently_truncate(self):
        report = build_report("2026-01", [sheet("a", pi="甲" * 32768)], [], "2026-01-05", {})
        with TemporaryDirectory() as directory, self.assertRaisesRegex(ValueError, "超长文本"):
            workbook.write_workbook(report, Path(directory) / "too-long.xlsx")
