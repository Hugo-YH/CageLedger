"""Cold query plans, invalid legacy data, and first-match financial semantics."""

import sqlite3
import unittest

from server_app.domains.billing.unified_candidates import list_candidates
from server_app.domains.technical_services import repository
from server_app.repositories.billing_candidates import (
    QUANTITY_SETTLEMENT_CALCULATION_VERSION,
    billing_candidate_snapshot_registry_needs_sync,
    sync_billing_candidate_snapshot_registry,
)
from server_app.repositories.billing_workflows import list_billing_workflow_filter_options
from tests import test_billing_workflows as workflows
from tests.test_billing_candidates import seed_quantity_sheet


class BillingReadIndexTests(unittest.TestCase):
    def setUp(self):
        self.fixture = workflows.BillingWorkflowListTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.tearDown)
        self.conn = self.fixture.conn
        self.statements = []
        self.conn.set_trace_callback(self.statements.append)

    def plan(self, needle):
        query = next(stmt for stmt in reversed(self.statements) if needle in stmt)
        return "\n".join(row[3] for row in self.conn.execute("EXPLAIN QUERY PLAN " + query))

    def test_tracking_pages_hydrate_only_selected_rowids_and_facets_use_index(self):
        for n in range(15):
            self.fixture._insert_workflow(
                f"w{n}", f"v{n}", "2026-11", f"pi{n}", f"person{n % 3}", f"Z{n}", n % 2, "statement_sent"
            )
        for key, index, expected in (
            ("", "idx_billing_tracking_month", ["w12", "w11", "w10"]),
            ("totalAmount", "idx_billing_tracking_amount", ["w9", "w7", "w5"]),
        ):
            result = self.fixture._list(sortKey=key, sortDir="desc", limit=3, offset=2)
            self.assertEqual([row["id"] for row in result["items"]], expected)
            plan = self.plan("WITH page AS MATERIALIZED")
            self.assertIn(index, plan)
            self.assertIn("SEARCH billing_workflows USING INTEGER PRIMARY KEY", plan)
        for key in ("manager", "pi"):
            options = list_billing_workflow_filter_options(self.conn, {}, key)
            self.assertEqual(sum(item["count"] for item in options), 15)
            self.assertIn("idx_billing_tracking_" + key, self.plan("AS label, COUNT(*)"))
        self.conn.execute("UPDATE billing_workflows SET payload='not json' WHERE id='w4'")
        with self.assertRaises(sqlite3.OperationalError):
            list_billing_workflow_filter_options(self.conn, {}, "manager")
        with self.assertRaises(sqlite3.OperationalError):
            self.fixture._list(sortKey="totalAmount")

    def test_registry_probe_handles_empty_current_and_one_old_fingerprint(self):
        def check(marker=QUANTITY_SETTLEMENT_CALCULATION_VERSION):
            return billing_candidate_snapshot_registry_needs_sync(self.conn, "quantity_sheet", marker)

        self.assertTrue(check())
        for n in range(3):
            seed_quantity_sheet(self.conn, f"s{n}", "2026-11", f"pi{n}", f"Z{n}")
        sync_billing_candidate_snapshot_registry(self.conn, "quantity_sheet", "now")
        self.assertFalse(check())
        self.assertIn("idx_billing_registry_old", self.plan("SELECT NOT EXISTS"))
        self.conn.execute("UPDATE billing_candidate_snapshots SET source_fingerprint='older' WHERE pi='pi2'")
        self.assertTrue(check())
        self.assertFalse(check(""))
        self.assertTrue(check("different-marker"))

    def test_only_page_workflows_are_joined_without_duplicating_scopes(self):
        seed_quantity_sheet(self.conn, "sheet", "2026-11", "name", "Z1", "乙")
        seed_quantity_sheet(self.conn, "two", "2026-11", "name", "Z2", "甲")
        for key in ("first", "another"):
            self.fixture._insert_workflow(
                key,
                key + "-version",
                "2026-11",
                key,
                "manager",
                "pi::name",
                100,
                "statement_generated",
                source_type="pi_merged_quantity_sheet",
            )
        result = list_candidates(
            self.conn, workflows.ADMIN, {"columnFilters": {}, "limit": 1}, lambda *_: {"totalAmount": 45}
        )
        self.assertEqual(result["page"]["total"], 1)
        self.assertEqual(result["items"][0]["workflowId"], "first")
        self.assertEqual(result["items"][0]["manager"], "乙、甲")
        plan = self.plan("WITH page AS MATERIALIZED")
        self.assertIn("MATERIALIZE page", plan)
        self.assertIn("idx_billing_workflows_feeding_scope", plan)

    def test_protected_sources_fall_back_for_duplicate_keys_and_missing_current_versions(self):
        self.fixture._insert_workflow(
            "service",
            "sv",
            "2026-11",
            "name",
            "person",
            "Z1",
            70,
            "statement_sent",
            source_type=repository.SOURCE_TYPE,
            statement_fields={"sourceIds": ["original"]},
        )
        self.assertEqual(repository.protected_ids(self.conn), {"original"})
        self.assertIn("idx_billing_active_sources", self.plan("AS source_ids"))
        for raw in (
            '{"statement":{"sourceIds":["old"],"sourceIds":["latest"]}}',
            '{"statement":{"sourceIds":["old"]},"statement":{"sourceIds":["latest"]}}',
            '{"statement":{"sourceIds":["latest"]}}'.encode("utf-16"),
        ):
            self.conn.execute("UPDATE billing_statement_versions SET payload=? WHERE id='sv'", (raw,))
            self.assertEqual(repository.protected_ids(self.conn), {"latest"})
        self.conn.execute("UPDATE billing_statement_versions SET version_status='voided' WHERE id='sv'")
        with self.assertRaisesRegex(ValueError, "版本缺失"):
            repository.protected_ids(self.conn)
