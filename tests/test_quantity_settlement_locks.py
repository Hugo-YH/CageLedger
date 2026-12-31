import json
import sqlite3
import unittest
from contextlib import closing

from server_app.domains.quantity.facade import quantity_sheet_presentation
from server_app.domains.workflow.constants import FROZEN_WORKFLOW_STATUSES
from server_app.legacy import initialize_schema
from server_app.repositories.workflow_documents import protected_quantity_sheet_ids
from tests.test_billing_candidates import seed_quantity_sheet


class QuantitySettlementLockTests(unittest.TestCase):
    def setUp(self):
        self.conn = self.enterContext(closing(sqlite3.connect(":memory:")))
        self.conn.row_factory = sqlite3.Row
        initialize_schema(self.conn)

    def workflow(
        self,
        identity,
        pi,
        *,
        source=None,
        iacucs=(),
        month="2026-10",
        status="statement_sent",
        source_type="pi_merged_quantity_sheet",
    ):
        version = "version-" + identity if source is not None else None
        self.conn.execute(
            "INSERT INTO billing_workflows VALUES(?,?,?,?,?,?,?,?,?,?)",
            (
                identity,
                identity,
                "pi::" + pi,
                month,
                source_type,
                status,
                version,
                1,
                "v1",
                json.dumps({"pi": pi, "iacucs": iacucs}),
            ),
        )
        if version:
            self.conn.execute(
                "INSERT INTO billing_statement_versions VALUES(?,?,?,?,?,?,?,?,?)",
                (version, identity, 1, "active", status, "v1", None, None, json.dumps({"statement": source})),
            )

    def locks(self, ids):
        return protected_quantity_sheet_ids(self.conn, FROZEN_WORKFLOW_STATUSES, sheet_ids=ids)

    def test_batch_and_single_sheet_match_explicit_and_legacy_lock_membership(self):
        for identity, pi, iacuc in (
            ("explicit", "different PI", "Z1"),
            ("7", "different PI", "Z2"),
            ("8", "different PI", "Z2"),
            ("old-singular", "different PI", "Z3"),
            ("same-pi-unlisted", "with explicit IDs", "Z4"),
            ("legacy-matching", "history", "Z5"),
            ("legacy-other-iacuc", "history", "Z6"),
            ("legacy-any-iacuc", "history with no version", "Z7"),
            ("draft", "generated", "Z8"),
            ("other-month", "earlier", "Z9"),
        ):
            seed_quantity_sheet(self.conn, identity, "2026-10", pi, iacuc)
        self.workflow("explicit-workflow", "with explicit IDs", source={"sourceIds": ["explicit", 7, "8"]})
        self.workflow(
            "singular-workflow", "other scope", source={"sourceId": "old-singular"}, source_type="quantity_sheet"
        )
        self.workflow("legacy-workflow", "history", source={"sourceIds": []}, iacucs=("Z5",))
        self.workflow("missing-version-workflow", "history with no version")
        self.workflow("draft-workflow", "generated", source={"sourceIds": ["draft"]}, status="statement_generated")
        self.workflow("earlier-workflow", "earlier", source={"sourceIds": ["other-month"]}, month="2026-09")
        ids = [row[0] for row in self.conn.execute("SELECT id FROM quantity_sheets")]
        expected = {"explicit", "8", "old-singular", "legacy-matching", "legacy-any-iacuc"}
        self.assertEqual(self.locks(ids), expected)
        self.assertEqual(self.locks(None), expected)
        self.assertEqual(set().union(*(self.locks([identity]) for identity in ids)), expected)
        page = quantity_sheet_presentation(self.conn, [{"id": identity} for identity in ids])
        self.assertEqual({sheet["id"] for sheet in page if sheet["lockedForSettlement"]}, expected)

    def test_current_version_replacement_status_and_rollback_preserve_batch_membership(self):
        ids = ["previous", "replacement", "old", "different", "0", "1", "7"]
        for n, identity in enumerate(ids):
            seed_quantity_sheet(self.conn, identity, "2026-10", "history" if identity == "old" else "PI", f"Z{n}")
        self.workflow("main", "history", source={"sourceIds": ["previous", "previous", 7, False]})
        self.workflow("other", "other", source={"sourceId": "different"})
        self.conn.commit()

        def compare():
            batch = self.locks(ids)
            self.assertEqual(self.locks(None), batch)
            self.assertEqual(batch, set().union(*(self.locks([key]) for key in ids)))
            return batch

        self.assertEqual(compare(), {"previous", "different"})
        self.conn.execute(
            """INSERT INTO billing_statement_versions VALUES
           ('v2','main',2,'active','statement_sent','v2',NULL,NULL,?)""",
            (json.dumps({"statement": {"sourceIds": ["replacement"], "sourceId": "previous"}}),),
        )
        self.conn.execute("UPDATE billing_workflows SET current_version_id='v2' WHERE id='main'")
        self.assertEqual(compare(), {"previous", "replacement", "different"})
        self.conn.execute(
            "UPDATE billing_statement_versions SET payload=? WHERE id='v2'",
            (json.dumps({"statement": {"sourceId": "replacement"}}),),
        )
        self.assertEqual(compare(), {"replacement", "different"})
        self.conn.execute("UPDATE billing_workflows SET workflow_status='statement_generated' WHERE id='main'")
        self.assertEqual(compare(), {"different"})
        self.conn.execute(
            "UPDATE billing_workflows SET workflow_status='statement_sent',current_version_id='version-other' WHERE id='main'"
        )
        self.assertEqual(compare(), {"old", "different"})
        self.conn.rollback()
        self.assertEqual(compare(), {"previous", "different"})
        self.conn.execute("UPDATE billing_statement_versions SET payload='invalid-json' WHERE workflow_id='main'")
        with self.assertRaises(sqlite3.OperationalError):
            self.locks(ids)
        with self.assertRaises(sqlite3.OperationalError):
            self.locks(None)

    def test_batch_uses_less_sqlite_work_than_repeated_single_sheet_reads(self):
        ids = [f"sheet-{index}" for index in range(20)]
        for index, identity in enumerate(ids):
            seed_quantity_sheet(self.conn, identity, "2026-10", f"PI {index}", f"Z{index}")
        for index in range(100):
            source = {"sourceIds": [ids[index]]} if index < len(ids) else {"sourceIds": [f"other-{index}"]}
            self.workflow(f"issued-{index}", f"PI {index}", source=source)

        def work(query):
            ticks = 0

            def progress():
                nonlocal ticks
                ticks += 1
                return 0

            self.conn.set_progress_handler(progress, 100)
            try:
                self.assertEqual(query(), set(ids))
            finally:
                self.conn.set_progress_handler(None, 0)
            return ticks

        repeated = work(lambda: set().union(*(self.locks([identity]) for identity in ids)))
        batch = work(lambda: self.locks(ids))
        self.assertLess(batch * 2, repeated, (batch, repeated))
        self.assertLess(work(lambda: self.locks(None)) * 2, repeated)
