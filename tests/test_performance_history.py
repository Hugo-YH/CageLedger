import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from server_app.domains.administration import performance_history as history
from server_app.domains.administration.performance_history import _counter_interval, _history_item
from server_app.persistence.system_schema import initialize_system_schema


class PerformanceHistoryTests(unittest.TestCase):
    def test_busy_sampler_releases_connection_and_preserves_one_interval(self):
        performance = {
            "requests": {"total": 7, "slow": 1, "p95Ms": 10},
            "database": {"operations": 3, "slowOperations": 0, "lockErrors": 0, "p95Ms": 11},
            "cache": {"hits": 1, "misses": 1, "expirations": 0, "evictions": 0, "hitRate": 0.5},
            "pdf": {"jobs": {"active": 0}},
        }
        environment = {"performance": performance, "database": {"sizeBytes": 100}}
        with (
            tempfile.TemporaryDirectory() as folder,
            patch.object(history, "DB_PATH", Path(folder) / "isolated.sqlite"),
            patch.object(history, "_PREVIOUS_PERFORMANCE", {"requests": {"total": 2}}) as previous,
            closing(sqlite3.connect(history.DB_PATH)) as writer,
            patch.object(history._SAMPLER_STOP_EVENT, "wait") as wait,
        ):
            initialize_system_schema(writer)
            writer.commit()
            writer.execute("BEGIN IMMEDIATE")
            wait.return_value = False
            with self.assertRaises(sqlite3.OperationalError) as busy:
                history._capture(environment)
            self.assertEqual(busy.exception.sqlite_errorcode, sqlite3.SQLITE_BUSY)
            self.assertEqual(wait.call_count, 2)
            self.assertIs(history._PREVIOUS_PERFORMANCE, previous)
            wait.side_effect = lambda _delay: writer.rollback()
            history._capture(environment)
            items = history.list_performance_history(1)["items"]
            self.assertEqual([item["requestCount"] for item in items], [5])
            self.assertIs(history._PREVIOUS_PERFORMANCE, performance)

    def test_idle_business_stages_do_not_repeat_and_next_sample_keeps_process_totals(self):
        core = {"response.encode": {"operations": 2, "p95Ms": 1}}
        business = {"occupancy.persist": {"operations": 3, "p95Ms": 5}}
        first = {"stages": core | business}
        self.assertEqual(history._sample_stages(first, None), first["stages"])
        self.assertEqual(history._sample_stages(first, first), core)
        new = {"stages": core | {"occupancy.persist": {"operations": 4, "p95Ms": 5}}}
        self.assertEqual(history._sample_stages(new, first), new["stages"])
        self.assertEqual(history._sample_stages(first, {}), first["stages"])
        self.assertEqual(history._sample_stages({}, new), {})

    def test_counter_interval_uses_increment_since_previous_sample(self):
        current = {"requests": {"total": 17, "slow": 3}}
        previous = {"requests": {"total": 11, "slow": 1}}
        self.assertEqual(
            _counter_interval(current["requests"], previous, "requests", "total", "slow"), {"total": 6, "slow": 2}
        )

    def test_counter_interval_never_records_a_negative_value_after_restart(self):
        current = {"requests": {"total": 2}}
        previous = {"requests": {"total": 11}}
        self.assertEqual(_counter_interval(current["requests"], previous, "requests", "total"), {"total": 0})

    def test_history_item_does_not_expose_internal_payload(self):
        item = _history_item(
            {
                "observedAt": "2026-08-24T01:00:00+00:00",
                "intervalSeconds": 300,
                "appVersion": "1.0.21",
                "processStartedAt": "2026-08-24T00:00:00+00:00",
                "metrics": {
                    "requests": {"total": 9, "slow": 1},
                    "database": {"operations": 30, "lockErrors": 0},
                    "requestP95Ms": 120.0,
                    "databaseP95Ms": 20.0,
                    "cacheHitRate": 0.9,
                    "pdf": {"activeJobs": 0},
                    "databaseSizeBytes": 1024,
                },
            }
        )
        self.assertEqual(item["requestCount"], 9)
        self.assertNotIn("metrics", item)
