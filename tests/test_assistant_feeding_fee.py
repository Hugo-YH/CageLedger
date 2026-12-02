"""The assistant reads saved feeding fees or uses ordinary live calculation."""

import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

from server_app.domains.assistant_query import conversation, query
from server_app.domains.assistant_query.fee_summary import build_fee_answer
from server_app.domains.assistant_query.feeding_fee import MAX_GROUPS, feeding_fee_rows
from server_app.domains.assistant_query.model import QueryError, QueryLimitError
from server_app.persistence.bootstrap import initialize_schema
from server_app.repositories.infrastructure import insert_room_record


def condition(field, op, value):
    return {"field": field, "op": op, "value": value}


class AssistantFeedingFeeTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        with patch("server_app.persistence.bootstrap.ensure_seed_images"):
            initialize_schema(self.conn)
        self.conn.execute("UPDATE users SET id = 'admin' WHERE role = 'admin'")
        insert_room_record(
            self.conn,
            {
                "id": "mouse",
                "name": "饲养间一",
                "defaultBillingItem": "mouse_standard",
                "billingProfileConfigured": True,
                "billingProfileConfirmed": True,
            },
        )

    def sheet(self, record, month, pi="张三", **changes):
        value = {
            "id": record,
            "month": month,
            "iacuc": "Z" + record,
            "pi": pi,
            "roomId": "mouse",
            "roomName": "饲养间一",
            "initialCageCount": 20,
            "projectStartDate": "2026-01-01",
            "projectEndDate": "2026-12-31",
            "rows": [],
            **changes,
        }
        self.conn.execute(
            "INSERT INTO quantity_sheets(id,month,pi,iacuc,room_id,room_name,updated_at,payload) VALUES (?,?,?,?,?,?,?,?)",
            (record, month, pi, value["iacuc"], "mouse", "饲养间一", "v1", json.dumps(value)),
        )

    def frozen(self, month, pi="张三", *, complete=True, damaged=False):
        statement = {"id": f"statement-{month}", "totalAmount": 12.34, "workflowId": f"workflow-{month}"}
        self.conn.execute(
            """INSERT INTO billing_workflows
                (id,business_key,iacuc,month,source_type,workflow_status,current_version_id,payload)
                VALUES (?,?,'pi',?,'pi_merged_quantity_sheet','statement_locked',?,?)""",
            (f"workflow-{month}", f"bill-{month}", month, f"version-{month}", json.dumps({"pi": pi})),
        )
        self.conn.execute(
            """INSERT INTO billing_statement_versions
                (id,workflow_id,version_no,version_status,workflow_status,generated_at,payload)
                VALUES (?,?,1,'active','statement_locked',?,?)""",
            (
                f"version-{month}",
                f"workflow-{month}",
                month + "-01",
                "{}" if damaged else json.dumps({"id": f"version-{month}", "statement": statement}),
            ),
        )
        line = {"amount": 12.34, "cumulative": 12.34}
        if complete:
            line["iacucBreakdown"] = [{"amount": 14.67, "supportAmount": 2.33, "payableAmount": 12.34}]
        self.conn.execute(
            "INSERT INTO billing_statement_version_lines(id,version_id,line_date,payload) VALUES (?,?,?,?)",
            (f"line-{month}", f"version-{month}", month + "-01", json.dumps(line)),
        )

    def summary(self, *months, person="张三", group=None, cutoff=None, iacuc=None):
        self.conn.commit()
        self.conn.execute("PRAGMA query_only=ON")
        before = self.conn.total_changes
        result = build_fee_answer(
            self.conn,
            months=list(months),
            person=person,
            group=group,
            as_of=date(2026, 12, 2),
            cutoff=cutoff,
            check_deadline=Mock(),
            iacuc=iacuc,
        )
        self.assertEqual(self.conn.total_changes, before)
        return result

    def test_three_months_keep_frozen_and_live_amounts_and_missing_month_separate(self):
        self.frozen("2026-09")
        self.sheet("sep", "2026-09", initialCageCount=999)
        self.sheet("oct", "2026-10")
        self.sheet("other", "2026-11", "张三丰")
        self.conn.execute("INSERT INTO principal_identities VALUES ('张三','pi','v1','{}')")
        self.conn.commit()
        self.conn.execute("PRAGMA query_only=ON")
        before = self.conn.total_changes
        rows = feeding_fee_rows(
            self.conn,
            [
                condition("month", "gte", "2026-09"),
                condition("month", "lte", "2026-11"),
                condition("pi", "person", "张三"),
            ],
            Mock(),
        )
        september, october, november = rows
        self.assertEqual([row["month"] for row in rows], ["2026-09", "2026-10", "2026-11"])
        self.assertEqual(september["status"], "ready")
        self.assertEqual(september["source"], "frozen")
        self.assertEqual(september["statementId"], "statement-2026-09")
        self.assertEqual(september["workflowId"], "workflow-2026-09")
        self.assertEqual(
            [september[field] for field in ("grossAmount", "supportAmount", "payableAmount")], [1467, 233, 1234]
        )
        self.assertEqual((october["status"], october["source"]), ("ready", "live"))
        self.assertGreater(october["supportAmount"], 0)
        self.assertEqual(october["grossAmount"] - october["supportAmount"], october["payableAmount"])
        self.assertEqual((november["status"], november["payableAmount"]), ("no_record", None))
        self.assertEqual(self.conn.total_changes, before)

    def test_one_assistant_turn_returns_monthly_sources_and_exact_three_month_totals(self):
        months = ["2026-09", "2026-10", "2026-11"]
        for month in months:
            self.frozen(month)
        self.conn.commit()
        base = {
            "dataset": "feeding_fee_monthly",
            "filters": [condition("month", "in", months), condition("pi", "person", "张三")],
        }
        plan = {
            "queries": [
                {
                    **base,
                    "select": ["month", "pi", "grossAmount", "supportAmount", "payableAmount", "status", "source"],
                },
                {
                    **base,
                    "groupBy": ["pi"],
                    "metrics": [
                        {"op": "sum", "field": field, "as": alias}
                        for field, alias in (
                            ("grossAmount", "grossTotal"),
                            ("supportAmount", "supportTotal"),
                            ("payableAmount", "payableTotal"),
                        )
                    ],
                },
            ]
        }
        with tempfile.TemporaryDirectory() as temporary:
            database = Path(temporary) / "fees.sqlite"
            with closing(sqlite3.connect(database)) as copy:
                self.conn.backup(copy)
            before = database.read_bytes()
            with (
                patch.object(conversation, "_plan", return_value=plan),
                patch.object(query, "feeding_fee_rows", wraps=feeding_fee_rows) as calculate,
            ):
                answer = conversation.ask(
                    {"id": "admin", "active": True, "role": "admin"},
                    {"question": "张三过去三个月产生多少饲养费？"},
                    database_path=database,
                )
                self.assertEqual(calculate.call_count, 1)
            self.assertEqual(database.read_bytes(), before)
        details, totals = answer["results"]
        self.assertEqual([row["month"] for row in details["rows"]], months)
        self.assertEqual(
            [target["workflowId"] for target in details["targets"]], ["workflow-" + month for month in months]
        )
        self.assertEqual(
            totals["rows"], [{"pi": "张三", "grossTotal": 44.01, "supportTotal": 6.99, "payableTotal": 37.02}]
        )
        self.assertIn("¥44.01", answer["answer"])

    def test_corrupted_or_incomplete_snapshots_preserve_their_own_status(self):
        self.frozen("2026-09", complete=False)
        self.frozen("2026-10", damaged=True)
        self.sheet("sep", "2026-09", initialCageCount=999)
        self.sheet("oct", "2026-10", initialCageCount=999)
        rows = feeding_fee_rows(
            self.conn, [condition("month", "in", ["2026-09", "2026-10"]), condition("pi", "eq", "张三")], Mock()
        )
        self.assertEqual([(r["status"], r["source"]) for r in rows], [("partial", "frozen"), ("error", "frozen")])
        self.assertEqual([r["payableAmount"] for r in rows], [1234, None])
        self.assertEqual([r["grossAmount"] for r in rows], [None, None])
        self.assertEqual([r["supportAmount"] for r in rows], [None, None])

    def test_person_filter_retains_original_financial_group_keys_and_real_zero(self):
        self.sheet("solo", "2026-09", initialCageCount=0)
        self.sheet("joint", "2026-09", "张三、李四")
        self.sheet("different", "2026-09", "张三丰")
        months = condition("month", "in", ["2026-09", "2026-10"])
        filters = [months, condition("pi", "person", "张三")]
        rows = feeding_fee_rows(self.conn, filters, Mock())
        self.assertEqual([(r["month"], r["pi"]) for r in rows], [("2026-09", "张三"), ("2026-09", "张三、李四")])
        self.assertEqual((rows[0]["status"], rows[0]["payableAmount"]), ("ready", 0))
        self.assertEqual(feeding_fee_rows(self.conn, [months, condition("pi", "person", "不存在")], Mock()), [])

    def test_range_and_candidate_limits_and_deadline(self):
        with self.assertRaisesRegex(QueryError, "指定月份"):
            feeding_fee_rows(self.conn, [condition("month", "gte", "2026-10")], Mock())
        with self.assertRaisesRegex(QueryLimitError, "24"):
            feeding_fee_rows(
                self.conn, [condition("month", "gte", "2024-01"), condition("month", "lte", "2026-01")], Mock()
            )
        for number in range(MAX_GROUPS + 1):
            self.sheet(f"scope-{number}", "2026-09", f"PI-{number}")
        with self.assertRaisesRegex(QueryLimitError, str(MAX_GROUPS)):
            feeding_fee_rows(self.conn, [condition("month", "eq", "2026-09")], Mock())
        with self.assertRaisesRegex(QueryLimitError, "限时"):
            feeding_fee_rows(
                self.conn, [condition("month", "eq", "2026-09")], Mock(side_effect=QueryLimitError("限时"))
            )

    def test_typed_summary_keeps_sources_missing_months_and_observed_subtotals(self):
        self.frozen("2026-09")
        self.sheet("oct", "2026-10")
        self.sheet("joint", "2026-11", "张三、李四", initialCageCount=0)
        self.sheet("other", "2026-11", "张三丰")
        result = self.summary("2026-11", "2026-09", "2026-10")
        self.assertEqual(
            result["summary"]["period"],
            {"months": ["2026-09", "2026-10", "2026-11"], "asOf": "2026-12-02", "cutoff": None},
        )
        solo, joint = result["summary"]["groups"]
        self.assertEqual((solo["pi"], joint["pi"]), ("张三", "张三、李四"))
        self.assertEqual(
            solo["coverage"],
            {
                "requestedMonths": 3,
                "recordedMonths": 2,
                "frozenMonths": 1,
                "liveMonths": 1,
                "noRecordMonths": 1,
                "errorMonths": 0,
            },
        )
        self.assertEqual(
            solo["amounts"],
            {
                "grossAmount": {"knownSubtotal": 2804.67, "completeTotal": None, "knownMonths": 2},
                "supportAmount": {"knownSubtotal": 1397.33, "completeTotal": None, "knownMonths": 2},
                "payableAmount": {"knownSubtotal": 1407.34, "completeTotal": None, "knownMonths": 2},
            },
        )
        self.assertEqual([row["status"] for row in solo["rows"]], ["ready", "ready", "no_record"])
        self.assertEqual(joint["rows"][-1]["payableAmount"], 0)
        self.assertEqual(joint["rows"][-1]["status"], "ready")
        self.assertEqual(
            result["results"][0]["targets"][:3],
            [{"view": "workflow-center", "workflowId": "workflow-2026-09"}, {"view": "billing-quantity-saved"}, None],
        )

    def test_typed_summary_keeps_known_payable_when_frozen_breakdown_conflicts_or_is_missing(self):
        self.frozen("2026-09", complete=False)
        self.frozen("2026-10")
        self.frozen("2026-11", complete=False)
        self.conn.execute(
            "UPDATE billing_statement_version_lines SET payload=? WHERE id=?",
            (
                json.dumps({"amount": 12.34, "iacucBreakdown": [{"amount": 99, "supportAmount": 15}]}),
                "line-2026-10",
            ),
        )
        self.conn.execute(
            "UPDATE billing_statement_version_lines SET payload=? WHERE id=?",
            (
                json.dumps({"amount": 0, "cageCount": 10, "iacucBreakdown": []}),
                "line-2026-11",
            ),
        )
        self.conn.execute(
            """UPDATE billing_statement_versions SET payload=json_set(payload, '$.statement.totalAmount', 0)
               WHERE id='version-2026-11'"""
        )
        group = self.summary("2026-09", "2026-10", "2026-11")["summary"]["groups"][0]
        self.assertEqual([row["status"] for row in group["rows"]], ["partial", "partial", "partial"])
        self.assertTrue(all(row["grossAmount"] is None and row["supportAmount"] is None for row in group["rows"]))
        self.assertEqual(
            group["amounts"]["payableAmount"], {"knownSubtotal": 24.68, "completeTotal": 24.68, "knownMonths": 3}
        )

    def test_typed_live_cutoff_ignores_later_days_without_prorating_allowance(self):
        self.sheet(
            "dec",
            "2026-12",
            rows=[{"id": "later", "date": "2026-12-03", "cageCount": 300}],
        )
        result = self.summary("2026-12", cutoff=date(2026, 12, 2))
        group = result["summary"]["groups"][0]
        self.assertEqual(result["summary"]["period"]["cutoff"], "2026-12-02")
        self.assertEqual(
            [group["amounts"][field]["completeTotal"] for field in ("grossAmount", "supportAmount", "payableAmount")],
            [180, 90, 90],
        )

    def test_typed_frozen_cutoff_uses_dated_prefix_or_marks_it_unavailable(self):
        self.frozen("2026-12")
        self.sheet("live", "2026-12", initialCageCount=999)
        cutoff = date(2026, 12, 2)
        missing = self.summary("2026-12", cutoff=cutoff)["summary"]["groups"][0]["rows"][0]
        self.assertEqual((missing["status"], missing["source"], missing["payableAmount"]), ("partial", "frozen", None))
        self.assertIn("逐日", missing["note"])
        self.conn.execute("PRAGMA query_only=OFF")
        for day, charge, cumulative in ((1, 10, 10), (2, 20, 30), (3, 30, 60)):
            line_date = f"2026-12-{day:02d}"
            line = {
                "date": line_date,
                "amount": charge,
                "cumulative": cumulative,
                "iacucBreakdown": [{"amount": charge + 5, "supportAmount": 5, "payableAmount": charge}],
            }
            if day == 1:
                self.conn.execute(
                    "UPDATE billing_statement_version_lines SET payload=? WHERE id='line-2026-12'", (json.dumps(line),)
                )
            else:
                self.conn.execute(
                    "INSERT INTO billing_statement_version_lines(id,version_id,line_date,payload) VALUES (?,?,?,?)",
                    (line_date, "version-2026-12", line_date, json.dumps(line)),
                )
        row = self.summary("2026-12", cutoff=cutoff)["summary"]["groups"][0]["rows"][0]
        self.assertEqual((row["status"], row["source"]), ("ready", "frozen"))
        self.assertEqual([row[field] for field in ("grossAmount", "supportAmount", "payableAmount")], [40, 10, 30])

    def test_typed_iacuc_takes_full_pi_allocation_and_excludes_an_unmatched_group(self):
        self.sheet("1", "2026-09", initialCageCount=8)
        self.sheet("2", "2026-09", initialCageCount=8)
        self.sheet("3", "2026-09", "张三、李四", initialCageCount=8)
        result = self.summary("2026-09", iacuc="Z2（说明）")["summary"]
        self.assertEqual(result["iacuc"], "Z2")
        (group,) = result["groups"]
        self.assertEqual(group["pi"], "张三")
        self.assertEqual(
            [group["amounts"][field]["completeTotal"] for field in ("grossAmount", "supportAmount", "payableAmount")],
            [1080, 270, 810],
        )
        self.assertEqual(self.summary("2026-09", iacuc="Z99")["summary"]["groups"], [])

    def test_typed_iacuc_does_not_assign_frozen_whole_group_payable_to_one_project(self):
        self.frozen("2026-09", complete=False)
        row = self.summary("2026-09", iacuc="Z2")["summary"]["groups"][0]["rows"][0]
        self.assertEqual((row["status"], row["source"], row["payableAmount"]), ("partial", "frozen", None))

    def test_typed_iacuc_reads_a_project_from_the_frozen_daily_breakdown(self):
        self.frozen("2026-09")
        self.sheet("2", "2026-09", initialCageCount=999)
        line = {
            "amount": 12.34,
            "iacucBreakdown": [
                {"iacuc": "Z2", "amount": 10, "supportAmount": 1, "payableAmount": 9},
                {"iacuc": "Z3", "amount": 4.67, "supportAmount": 1.33, "payableAmount": 3.34},
            ],
        }
        self.conn.execute(
            "UPDATE billing_statement_version_lines SET payload=? WHERE id='line-2026-09'", (json.dumps(line),)
        )
        row = self.summary("2026-09", iacuc="Z2")["summary"]["groups"][0]["rows"][0]
        self.assertEqual((row["status"], row["source"]), ("ready", "frozen"))
        self.assertEqual([row[field] for field in ("grossAmount", "supportAmount", "payableAmount")], [10, 1, 9])
        self.assertEqual(self.summary("2026-09", iacuc="Z99")["summary"]["groups"], [])
        self.conn.execute("PRAGMA query_only=OFF")
        self.conn.execute(
            """UPDATE billing_statement_versions SET payload=json_set(payload, '$.statement.totalAmount', 99)
               WHERE id='version-2026-09'"""
        )
        inconsistent = self.summary("2026-09", iacuc="Z2")["summary"]["groups"][0]["rows"][0]
        self.assertEqual(
            (inconsistent["status"], inconsistent["source"], inconsistent["payableAmount"]), ("partial", "frozen", None)
        )


if __name__ == "__main__":
    unittest.main()
