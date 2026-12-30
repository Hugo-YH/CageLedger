import gzip
import io
import json
import logging
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from server_app import config, runtime_logging
from server_app.db import ObservedConnection
from server_app.performance import (
    performance_snapshot,
    record_cache,
    record_database_operation,
    record_stage,
    reset_performance_metrics,
)
from server_app.runtime_logging import configure_runtime_logging, emit_event, log_context, shutdown_runtime_logging
from server_app.shared.sqlite import ClosingConnection
from server_app.web import performance_context
from server_app.web.handler import CageLedgerHttpHandler


class RuntimeLoggingTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.console = io.StringIO()
        self.settings = patch.multiple(
            config,
            LOG_DIR=self.root / "logs",
            LOG_PERSISTENCE_ENABLED=True,
            LOG_MAX_BYTES=100_000,
            LOG_FILE_COUNT=3,
        )
        self.settings.start()
        self.addCleanup(self.settings.stop)
        self.stdout = patch.object(sys, "stdout", self.console)
        self.stdout.start()
        self.addCleanup(self.stdout.stop)
        configure_runtime_logging()
        self.addCleanup(shutdown_runtime_logging)
        self.addCleanup(reset_performance_metrics)

    def records(self):
        return [json.loads(line) for line in (config.LOG_DIR / "runtime.jsonl").read_text().splitlines()]

    def test_log_survives_separate_process_recreation_and_keeps_versions(self):
        env = {**os.environ, "CAGELEDGER_DATA_ROOT": str(self.root), "CAGELEDGER_LOG_DIR": str(self.root / "shared")}
        code = (
            "from server_app.runtime_logging import configure_runtime_logging,emit_event;"
            "configure_runtime_logging();emit_event('process_probe')"
        )
        for version in ("test-before", "test-after"):
            subprocess.run(
                [sys.executable, "-c", code],
                env={**env, "CAGELEDGER_APP_VERSION": version},
                cwd=config.ROOT,
                check=True,
                capture_output=True,
                timeout=10,
            )
        records = [json.loads(line) for line in (self.root / "shared" / "runtime.jsonl").read_text().splitlines()]
        probes = [record for record in records if record["event"] == "process_probe"]
        self.assertEqual([record["appVersion"] for record in probes], ["test-before", "test-after"])
        self.assertNotEqual(probes[0]["processId"], probes[1]["processId"])

    def test_rotation_limits_file_count_and_keeps_valid_json(self):
        with patch.object(config, "LOG_MAX_BYTES", 1200):
            configure_runtime_logging()
            for count in range(40):
                emit_event("rotation_probe", count=count)
            handler = next(
                h for h in runtime_logging._HANDLERS if isinstance(h, runtime_logging.SafeRotatingFileHandler)
            )
            self.assertTrue(handler.wait_for_archives())
        paths = list(config.LOG_DIR.glob("runtime.*"))
        self.assertEqual(len(paths), 3)
        for path in paths:
            content = gzip.decompress(path.read_bytes()) if path.suffix == ".gz" else path.read_bytes()
            self.assertLessEqual(len(content), 1200)
            for line in content.decode().splitlines():
                self.assertEqual(json.loads(line)["event"], "rotation_probe")
        self.assertEqual(self.records()[-1]["count"], 39)

    def test_error_omits_exception_message_sql_values_and_local_variables(self):
        secret = "password-token-private-query"
        try:
            raise ValueError(secret)
        except ValueError as error:
            emit_event("redaction_probe", level=logging.ERROR, error=error, sql=secret, token=secret, payload=secret)
        text = (config.LOG_DIR / "runtime.jsonl").read_text()
        self.assertNotIn(secret, text)
        record = self.records()[-1]
        self.assertEqual(record["errorType"], "ValueError")
        self.assertTrue(any(frame["function"].startswith("test_error_") for frame in record["frames"]))
        self.assertTrue(all(set(frame) == {"file", "function", "line"} for frame in record["frames"]))

    def test_actor_correlation_uses_a_process_local_pseudonym(self):
        identifier = "private-test-actor-unique"
        with log_context(actorId=identifier, requestId="one"):
            emit_event("first_actor")
        emit_event("same_actor", actorId=identifier, requestId="two")
        emit_event("other_actor", actorId="private-test-actor-other", requestId="three")
        one, two, three = self.records()[-3:]
        self.assertEqual(one["actorId"], two["actorId"])
        self.assertNotEqual(one["actorId"], three["actorId"])
        self.assertRegex(one["actorId"], r"^[0-9a-f]{16}$")
        self.assertEqual([row["requestId"] for row in (one, two, three)], ["one", "two", "three"])
        self.assertNotIn(identifier, (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_optional_slow_stage_suppresses_fast_completions_but_keeps_failures(self):
        with patch.object(config, "SLOW_DATABASE_THRESHOLD_MS", 10_000), log_context(requestId="sample"):
            with runtime_logging.log_stage("billing_generation", "applications", component="billing", slow_only=True):
                pass
            with (
                self.assertRaises(ValueError),
                runtime_logging.log_stage(
                    "billing_generation", "workflow_snapshot", component="billing", slow_only=True
                ),
            ):
                raise ValueError("private saved record")
        result = [row for row in self.records() if row["event"].startswith("billing_generation_stage_")]
        self.assertEqual(
            [(row["event"], row["stage"], row["requestId"]) for row in result],
            [("billing_generation_stage_failed", "workflow_snapshot", "sample")],
        )
        self.assertNotIn("private saved record", (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_request_context_does_not_leak_to_next_request_or_other_thread(self):
        with log_context(requestId="first", component="http"):
            emit_event("first_request")
            thread = threading.Thread(target=lambda: emit_event("background_probe"), name="background-test")
            thread.start()
            thread.join(timeout=5)
            self.assertFalse(thread.is_alive())
        emit_event("next_request")
        records = {record["event"]: record for record in self.records()}
        self.assertEqual(records["first_request"]["requestId"], "first")
        self.assertNotIn("requestId", records["background_probe"])
        self.assertNotIn("requestId", records["next_request"])

    def test_real_sqlite_lock_is_logged_without_changing_exception_or_metrics(self):
        path = self.root / "isolated.sqlite"
        with sqlite3.connect(path, factory=ClosingConnection) as setup:
            setup.execute("PRAGMA journal_mode=WAL")
            setup.execute("CREATE TABLE probe(value TEXT)")
        writer = sqlite3.connect(path)
        contender = sqlite3.connect(path, factory=ObservedConnection)
        self.addCleanup(writer.close)
        self.addCleanup(contender.close)
        contender.execute("PRAGMA busy_timeout=0")
        writer.execute("BEGIN IMMEDIATE")
        reset_performance_metrics()
        with log_context(requestId="lock-request", method="POST", route="/api/probe"):
            with self.assertRaises(sqlite3.OperationalError):
                contender.execute("INSERT INTO probe VALUES(?)", ("private-bind-value",))
        record = self.records()[-1]
        self.assertEqual(record["event"], "database_lock_error")
        self.assertEqual(record["requestId"], "lock-request")
        self.assertEqual(record["sqliteCode"], sqlite3.SQLITE_BUSY)
        self.assertEqual(record["sqlOperation"], "INSERT")
        self.assertEqual(record["source"], "test_runtime_logging.py")
        self.assertEqual(record["function"], self._testMethodName)
        self.assertGreater(record["line"], 0)
        self.assertTrue(record["frames"])
        self.assertEqual(performance_snapshot()["database"]["lockErrors"], 1)
        self.assertNotIn("private-bind-value", (config.LOG_DIR / "runtime.jsonl").read_text())
        writer.rollback()
        contender.execute("INSERT INTO probe VALUES(?)", ("successful-retry",))
        contender.commit()

    def test_database_failure_keeps_the_sqlite_error_when_frame_access_is_unavailable(self):
        with sqlite3.connect(":memory:", factory=ObservedConnection) as conn:
            with patch("server_app.db.sys") as runtime:
                runtime._getframe.side_effect = PermissionError()
                with self.assertRaises(sqlite3.OperationalError):
                    conn.execute("SELECT * FROM missing_private_table")
        record = self.records()[-1]
        self.assertEqual(record["event"], "database_operation_failed")
        self.assertNotIn("source", record)
        self.assertNotIn("missing_private_table", json.dumps(record))

    def test_repeated_background_errors_are_limited_and_summarized(self):
        with patch.object(runtime_logging.time, "monotonic", side_effect=[0, 1, 2, 61]):
            for _ in range(4):
                emit_event("background_failed", error=ValueError("private"), stage="import", rate_limit=True)
        records = [record for record in self.records() if record["event"] == "background_failed"]
        self.assertEqual(len(records), 2)
        self.assertEqual(records[-1]["suppressedCount"], 2)

    def test_unwritable_directory_keeps_console_logging_and_startup(self):
        invalid = self.root / "not-a-directory"
        invalid.write_text("occupied")
        with patch.object(config, "LOG_DIR", invalid):
            configure_runtime_logging()
            emit_event("still_running")
        records = [json.loads(line) for line in self.console.getvalue().splitlines()]
        self.assertIn("runtime_log_unavailable", [record["event"] for record in records])
        self.assertFalse(
            [record for record in records if record["event"] == "runtime_logging_started"][-1]["persistent"]
        )
        self.assertEqual(records[-1]["event"], "still_running")

    def test_file_write_failure_falls_back_once_without_interrupting_business(self):
        handler = next(h for h in runtime_logging._HANDLERS if isinstance(h, runtime_logging.SafeRotatingFileHandler))
        with patch.object(handler.stream, "write", side_effect=OSError("private filesystem error")):
            emit_event("write_failure_probe")
            emit_event("business_continues")
        self.assertTrue(handler.failed)
        records = [json.loads(line) for line in self.console.getvalue().splitlines()]
        self.assertEqual(sum(record["event"] == "runtime_log_unavailable" for record in records), 1)
        self.assertEqual(sum(record["event"] == "write_failure_probe" for record in records), 1)
        self.assertEqual(records[-1]["event"], "business_continues")
        self.assertNotIn("private filesystem error", self.console.getvalue())

    def test_archive_rename_failure_preserves_existing_file_and_uses_console(self):
        handler = next(h for h in runtime_logging._HANDLERS if isinstance(h, runtime_logging.SafeRotatingFileHandler))
        before = (config.LOG_DIR / "runtime.jsonl").read_bytes()
        with (
            patch.object(handler, "_rollover_needed", return_value=True),
            patch.object(handler, "rotate", side_effect=OSError("private rename failure")),
        ):
            emit_event("rename_failure_probe")
        self.assertEqual((config.LOG_DIR / "runtime.jsonl").read_bytes(), before)
        records = [json.loads(line) for line in self.console.getvalue().splitlines()]
        self.assertEqual(sum(record["event"] == "runtime_log_unavailable" for record in records), 1)
        self.assertEqual(sum(record["event"] == "rename_failure_probe" for record in records), 1)
        self.assertNotIn("private rename failure", self.console.getvalue())

    def test_persistence_can_be_disabled_without_creating_directory(self):
        path = self.root / "disabled"
        with patch.multiple(config, LOG_DIR=path, LOG_PERSISTENCE_ENABLED=False):
            configure_runtime_logging()
            emit_event("console_only")
        self.assertFalse(path.exists())
        self.assertIn('"event":"console_only"', self.console.getvalue())

    def test_persistent_logs_have_one_normal_sink_without_console_duplication(self):
        self.console.seek(0)
        self.console.truncate()
        emit_event("single_sink_probe")
        self.assertEqual(self.records()[-1]["event"], "single_sink_probe")
        self.assertEqual(self.console.getvalue(), "")

    def test_http_failure_and_response_share_request_id_and_omit_url_values(self):
        class ProbeHandler(CageLedgerHttpHandler):
            def do_GET(self):
                raise ValueError("private-exception-body")

        server = ThreadingHTTPServer(("127.0.0.1", 0), ProbeHandler)
        server.daemon_threads = False  # server_close waits for the final request log.
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            connection = HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            connection.request("GET", "/api/probe/private-record?token=private-query")
            response = connection.getresponse()
            self.assertEqual(response.status, 500)
            request_id = response.getheader("X-Request-ID")
            self.assertEqual(json.loads(response.read())["requestId"], request_id)
            connection.close()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)
        records = [record for record in self.records() if record.get("requestId") == request_id]
        self.assertEqual({record["event"] for record in records}, {"request_failed", "http_request"})
        self.assertTrue(all(record["route"] == "/api/other" for record in records))
        self.assertEqual([record for record in records if record["event"] == "http_request"][0]["level"], "ERROR")
        text = (config.LOG_DIR / "runtime.jsonl").read_text()
        for value in ("private-record", "private-query", "private-exception-body"):
            self.assertNotIn(value, text)

    def test_http_recognition_chain_uses_masked_flow_and_fixed_stage_sums_without_leaking_request_fields(self):
        release_upload = threading.Event()

        class Probe(CageLedgerHttpHandler):
            def do_POST(self):
                raw = self.read_raw_body()
                with runtime_logging.log_stage("intake_upload", "validate", component="intake", slow_only=True):
                    record_database_operation(4.2, locked=True)
                    record_stage("database.fetch", 0.7, rows=12)
                    record_cache("hit")
                    record_cache("miss")
                    record_stage("intake_upload.store", 1.1)
                    record_stage("intake_upload.store", 2.2)
                    record_stage(raw.decode(), 99)
                self.send_json({"ok": True})
                if self.path == "/api/intake/recognition-uploads":
                    # Reproduce a request whose response reaches the client before its log is written.
                    release_upload.wait(timeout=5)

            def do_GET(self):
                self.send_json({"ok": True})

        server = ThreadingHTTPServer(("127.0.0.1", 0), Probe)
        server.daemon_threads = False
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        token = "1234abcd" * 4
        secret = "private-query-or-header"
        request_ids = []
        try:
            for method, path, flow in [
                ("POST", "/api/intake/recognition-uploads", token),
                ("POST", "/api/intake/ai-parse", token),
                ("GET", "/api/iacuc-index?q=" + secret, token),
                ("POST", "/api/intake-batches/recognition-preview", token),
                ("GET", "/api/husbandry/report", token),
                ("GET", "/api/iacuc-index", secret),
                ("GET", "/api/iacuc-index", "b" * 32),
            ]:
                connection = HTTPConnection("127.0.0.1", server.server_port, timeout=5)
                headers = {"X-CageLedger-Flow": flow, "X-CageLedger-Elapsed-Ms": "12"}
                connection.request(method, path, secret.encode() if method == "POST" else None, headers)
                response = connection.getresponse()
                self.assertEqual(response.status, 200)
                request_ids.append(response.getheader("X-Request-ID"))
                response.read()
                connection.close()
        finally:
            release_upload.set()
            server.shutdown()
            server.server_close()
            worker.join(timeout=5)
        # A handler writes its log after sending the response, so later requests
        # can finish logging first. Require one record per actual response ID.
        records = [row for row in self.records() if row["event"] == "http_request"]
        self.assertEqual(len(records), 7)
        self.assertNotIn(None, request_ids)
        self.assertEqual(len(set(request_ids)), 7)
        self.assertCountEqual([row["requestId"] for row in records], request_ids)
        by_id = {row["requestId"]: row for row in records}
        requests = [by_id[request_id] for request_id in request_ids]
        self.assertEqual(
            [r["action"] for r in requests[:4]], ["intake.upload", "intake.recognize", "iacuc.search", "intake.review"]
        )
        self.assertEqual(len({r["flowId"] for r in requests[:4]}), 1)
        self.assertTrue(all(r["clientElapsedMs"] == 12 for r in requests[:4]))
        self.assertNotEqual(requests[-1]["flowId"], requests[0]["flowId"])
        for row in requests[4:6]:
            self.assertNotIn("flowId", row)
            self.assertNotIn("clientElapsedMs", row)
        for row in requests:
            if row["method"] == "POST":
                self.assertEqual(row["requestBytes"], len(secret))
                self.assertEqual(row["stageMs"]["intake_upload.store"], 3.3)
                self.assertEqual(
                    (row["sqliteOperations"], row["sqliteMs"], row["fetchedRows"], row["lockErrors"]), (1, 4.2, 12, 1)
                )
                self.assertEqual((row["cacheHits"], row["cacheMisses"]), (1, 1))
                self.assertIn("intake_upload.validate", row["stageMs"])
            else:
                self.assertNotIn("intake_upload.store", row.get("stageMs", {}))
                self.assertNotIn("sqliteMs", row)
                self.assertNotIn("cacheHits", row)
        self.assertEqual(performance_snapshot()["stages"]["intake_upload.store"]["operations"], 6)
        for raw in (secret, token, "b" * 32):
            self.assertNotIn(raw, json.dumps(self.records()))
            self.assertNotIn(raw, json.dumps(performance_snapshot()))

    def test_only_slow_and_5xx_requests_report_thread_deltas_and_missing_counters_are_safe(
        self,
    ):
        class Probe(CageLedgerHttpHandler):
            def do_GET(self):
                self.send_json({}, 500 if self.path.endswith("failure") else 200)

        initial = SimpleNamespace(ru_utime=1.0, ru_stime=2.0, ru_inblock=31, ru_oublock=6, ru_majflt=1)
        final = SimpleNamespace(ru_utime=1.04, ru_stime=2.02, ru_inblock=47, ru_oublock=8, ru_majflt=2)
        for threshold, path, expected, samples in (
            (100000, "/api/audit-events", 200, [initial]),
            (0, "/api/audit-events", 200, [initial, final]),
            (100000, "/api/failure", 500, [initial, final]),
            (0, "/api/audit-events", 200, [OSError()]),
            (0, "/api/audit-events", 200, [initial, OSError()]),
        ):
            with (
                self.subTest(path=path, threshold=threshold),
                patch("server_app.web.handler.SLOW_REQUEST_THRESHOLD_MS", threshold),
                patch.object(performance_context, "RUSAGE_THREAD", 1),
                patch.object(performance_context, "getrusage", side_effect=samples, create=True) as sample,
                ThreadingHTTPServer(("127.0.0.1", 0), Probe) as server,
            ):
                server.daemon_threads = False
                conn = HTTPConnection(*server.server_address, timeout=5)
                try:
                    conn.request("GET", path)
                    server.handle_request()
                    response = conn.getresponse()
                    self.assertEqual(response.status, expected)
                    self.assertEqual(json.loads(response.read()), {})
                finally:
                    conn.close()
            self.assertEqual(sample.call_count, len(samples))
            request = self.records()[-1]
            self.assertEqual(request["event"], "http_request")
            metrics = {k: v for k, v in request.items() if k.startswith("thread") and k != "thread"}
            if expected == 200:
                self.assertEqual(request["action"], "audit.list")
            self.assertEqual(
                metrics,
                dict(
                    threadCpuMs=60.0,
                    threadInBlocks=16,
                    threadOutBlocks=2,
                    threadMajorFaults=1,
                )
                if samples[-1] is final
                else {},
            )
        with patch.object(performance_context, "RUSAGE_THREAD", None):
            self.assertIsNone(performance_context.thread_usage())
            self.assertEqual(performance_context.slow_request_usage(initial), {})

    def test_api_bursts_ignore_probes_and_are_distinct_from_action_idle(self):
        activity = performance_context.api_activity
        with (
            patch.object(performance_context, "_LAST_REQUEST", {}),
            patch.object(performance_context.time, "monotonic", side_effect=[1, 15, 16, 316, 317]),
        ):
            self.assertEqual(activity("GET", "/api/auth/me"), "first")
            self.assertEqual(activity("GET", "/api/receptions"), "resuming")
            self.assertEqual(activity("GET", "/api/infrastructure"), "active")
            self.assertIsNone(activity("GET", "/api/health"))
            self.assertIsNone(activity("GET", "/app"))
            self.assertIsNone(activity("OPTIONS", "/api/intake-batches"))
            self.assertEqual(activity("POST", "/api/intake-batches"), "after_idle")
            self.assertEqual(activity("GET", "/api/receptions"), "resuming")

    def test_intake_and_reception_action_names_never_contain_batch_ids_or_accept_recognition_tokens(self):
        headers = {"X-CageLedger-Flow": "a" * 32, "X-CageLedger-Elapsed-Ms": "100", "Content-Length": "40"}
        paths = {
            ("GET", "/api/intake-batches"): "intake.list",
            ("POST", "/api/intake-batches"): "intake.create",
            ("PUT", "/api/intake-batches/private"): "intake.update",
            ("GET", "/api/intake-batches/summary.docx"): "intake.summary",
            ("POST", "/api/intake-batches/statistics-data"): "intake.statistics",
            ("POST", "/api/intake-batches/print-data"): "intake.print",
            ("POST", "/api/intake-batches/mark-printed"): "intake.mark_printed",
            ("POST", "/api/intake-batches/confirm-receipt"): "intake.receive_many",
            ("POST", "/api/intake-batches/private/confirm-receipt"): "intake.receive",
            ("GET", "/api/receptions/private/registration"): "reception.registration",
            ("PUT", "/api/receptions/private/registration"): "reception.confirm",
            ("POST", "/api/receptions/preview"): "reception.preview",
            ("POST", "/api/receptions/export"): "reception.export",
        }
        with patch.object(performance_context, "_LAST_REQUEST", {}) as seen:
            for (method, path), action in paths.items():
                for word, activity in (("first-id", "first"), ("second-id", "active")):
                    fields = performance_context.request_fields(method, path.replace("private", word), headers)
                    self.assertEqual(fields, {"action": action, "activity": activity, "requestBytes": 40})
            for path in (
                "/api/receptions/id/registration/other",
                "/api/receptions//registration",
                "/api/receptions/preview",
            ):
                self.assertEqual(performance_context.request_fields("GET", path, headers), {})
            self.assertEqual(set(seen), set(paths.values()))

    def test_activity_and_unsupported_flow_headers_stay_bounded(self):
        with (
            patch.object(performance_context, "_LAST_REQUEST", {}),
            patch.object(performance_context.time, "monotonic", side_effect=[1, 2, 302]),
        ):
            results = [
                performance_context.request_fields(
                    "PUT", f"/api/occupancies/private-{i}", {"X-CageLedger-Flow": "a" * 32, "Content-Length": "9" * 30}
                )
                for i in range(3)
            ]
        self.assertEqual(
            results, [{"action": "occupancy.update", "activity": value} for value in ("first", "active", "after_idle")]
        )
        self.assertEqual(performance_context.request_fields("GET", "/api/other/private-id", {}), {})
        self.assertNotIn(
            "clientElapsedMs",
            performance_context.request_fields(
                "GET", "/api/iacuc-index", {"X-CageLedger-Flow": "a" * 32, "X-CageLedger-Elapsed-Ms": "3600001"}
            ),
        )

    def test_background_callback_keeps_request_context_and_error_without_argument_values(self):
        with log_context(requestId="pdf-request", component="http"):
            callback = runtime_logging.bind_log_context(lambda: emit_event("pdf_background_probe"))
        thread = threading.Thread(target=callback, name="pdf-background-test")
        thread.start()
        thread.join(timeout=5)
        record = self.records()[-1]
        self.assertEqual(record["requestId"], "pdf-request")
        self.assertEqual(record["thread"], "pdf-background-test")

    def test_operation_records_wrapped_error_cause_and_preserves_result(self):
        @runtime_logging.log_operation("operation_probe", component="exports")
        def probe(fail=False):
            if fail:
                try:
                    raise OSError("private-child-error")
                except OSError as cause:
                    raise ValueError("private-wrapper-error") from cause
            return "original-result"

        self.assertEqual(probe(), "original-result")
        with self.assertRaisesRegex(ValueError, "private-wrapper-error"):
            probe(True)
        record = self.records()[-1]
        self.assertEqual(record["event"], "operation_probe_failed")
        self.assertEqual(record["causes"], [{"errorType": "OSError"}])
        self.assertNotIn("private-", (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_stage_keeps_duration_request_and_failure_without_content_or_context_leak(self):
        failure = ValueError("private-pdf-text-name-url-key")
        with log_context(requestId="stage-request", component="http"):
            with runtime_logging.log_stage("stage_probe", "parse", component="reception"):
                pass
            with self.assertRaises(ValueError) as raised:
                with runtime_logging.log_stage("stage_probe", "render", component="reception"):
                    raise failure
            emit_event("after_stage")
        self.assertIs(raised.exception, failure)
        completed, failed, after = self.records()[-3:]
        self.assertEqual(completed["event"], "stage_probe_stage_completed")
        self.assertEqual(failed["event"], "stage_probe_stage_failed")
        self.assertEqual(failed["stage"], "render")
        self.assertEqual(failed["errorType"], "ValueError")
        for record in (completed, failed):
            self.assertEqual(record["requestId"], "stage-request")
            self.assertGreaterEqual(record["durationMs"], 0)
        self.assertEqual(after["component"], "http")
        self.assertNotIn("stage", after)
        self.assertNotIn("operation", after)
        self.assertNotIn("private-", (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_uncaught_thread_exception_is_persisted_without_raw_exception_text(self):
        def crash():
            raise RuntimeError("private-thread-error")

        thread = threading.Thread(target=crash, name="unexpected-worker")
        thread.start()
        thread.join(timeout=5)
        record = self.records()[-1]
        self.assertEqual(record["event"], "thread_failed")
        self.assertEqual(record["thread"], "unexpected-worker")
        self.assertNotIn("private-thread-error", (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_ai_timeout_keeps_http_cause_and_omits_credentials_and_prompts(self):
        from server_app.services import ai

        with (
            patch.object(ai, "DEEPSEEK_API_KEY", "private-api-key"),
            patch.object(ai, "_ssl_context", return_value=None),
            patch.object(ai, "urlopen", side_effect=TimeoutError("private-upstream-detail")),
        ):
            with self.assertRaisesRegex(ValueError, "超时"):
                ai.deepseek_chat_json("private-system-prompt", "private-user-prompt")
        record = self.records()[-1]
        self.assertEqual(record["event"], "ai_request_failed")
        self.assertEqual(record["causes"], [{"errorType": "TimeoutError"}])
        self.assertNotIn("private-", (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_word_export_failure_is_logged_without_document_content(self):
        from server_app.domains.quarantine import pdf

        with patch.object(pdf, "libreoffice_binary", side_effect=pdf.PdfRenderError("private-renderer-detail")):
            with self.assertRaises(pdf.PdfRenderError):
                pdf.convert_docx(b"private-document")
        record = self.records()[-1]
        self.assertEqual(record["event"], "word_pdf_conversion_failed")
        self.assertNotIn("private-", (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_pdf_export_worker_error_retains_original_request_id(self):
        from server_app.pdf.cache import PdfExportCache

        cache = PdfExportCache(self.root / "pdf-cache")

        def fail():
            raise OSError("private-export-error")

        with log_context(requestId="original-export-request", component="http"):
            job = cache.enqueue_artifact(
                owner_id="test-owner",
                key="test-cache-key",
                filename="test.pdf",
                content_type="application/pdf",
                render=fail,
            )
        cache._tasks.join()
        record = self.records()[-1]
        self.assertEqual(record["event"], "pdf_export_failed")
        self.assertEqual(record["requestId"], "original-export-request")
        self.assertEqual(record["jobId"], job.id)
        self.assertNotIn("private-export-error", (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_non_lock_sqlite_failure_keeps_code_and_omits_raw_sql(self):
        with sqlite3.connect(":memory:", factory=ObservedConnection) as conn:
            with self.assertRaises(sqlite3.OperationalError):
                conn.execute("SELECT private_column FROM private_missing_table")
        record = self.records()[-1]
        self.assertEqual(record["event"], "database_operation_failed")
        self.assertEqual(record["sqliteName"], "SQLITE_ERROR")
        self.assertEqual(record["sqlOperation"], "SELECT")
        self.assertNotIn("private_column", (config.LOG_DIR / "runtime.jsonl").read_text())

    def test_slow_queries_have_source_fingerprint_without_sql_or_bound_values(self):
        with (
            patch("server_app.db.SLOW_DATABASE_THRESHOLD_MS", 0),
            sqlite3.connect(":memory:", factory=ObservedConnection) as conn,
        ):
            conn.execute("SELECT ? AS private_sql_alias", ("private-bind-credential",)).fetchone()
        record = next(r for r in self.records() if r["event"] == "database_slow_operation")
        self.assertRegex(record["queryId"], r"^[0-9a-f]{16}$")
        self.assertEqual(record["source"], "test_runtime_logging.py")
        self.assertTrue(record["function"].startswith("test_slow_queries"))
        output = (config.LOG_DIR / "runtime.jsonl").read_text()
        self.assertNotIn("private_sql_alias", output)
        self.assertNotIn("private-bind-credential", output)


if __name__ == "__main__":
    unittest.main()
