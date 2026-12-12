"""Feedback local persistence and outbox integration tests."""

import copy
import json
import shutil
import sqlite3
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock, patch
from uuid import uuid4

from server_app.domains.administration import system
from server_app.domains.feedback import files, service, sync, worker
from server_app.domains.feedback import repository as repo
from server_app.domains.feedback.gitea import AUTH_ERROR, RemoteError
from server_app.shared.sqlite import ClosingConnection
from tests.feedback_fixtures import ACTOR, ADMIN, REPOSITORY, FeedbackFixture, screenshot, submission
from tests.feedback_fixtures import FakeGitea as FakeGitea


class FeedbackTests(FeedbackFixture, unittest.TestCase):
    def create(self, body=None, actor=ACTOR):
        with self.connect() as conn:
            return service.create(conn, actor, body or submission())

    def run_worker(self):
        for _ in range(20):
            if not worker.run_once(self.connect, self.client, self.root):
                return
        self.fail("worker failed to drain bounded mock outbox")

    def make_due(self):
        with self.connect() as conn:
            conn.execute("UPDATE feedback_tasks SET due_at=0 WHERE state='pending'")

    def detail(self, feedback_id):
        with self.connect() as conn:
            return service.detail(conn, ACTOR, feedback_id)

    def refresh(self, feedback_id):
        with self.connect() as conn:
            repo.enqueue(conn, feedback_id, "refresh")
        self.run_worker()

    def test_idempotent_submission_and_conflicting_payload(self):
        body = submission()
        first = self.create(body)
        self.assertEqual(self.create(body)["id"], first["id"])
        with self.assertRaises(ValueError):
            self.create({**body, "title": "另一个标题"})
        with self.connect() as conn:
            repo.ensure_schema(conn)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM feedback").fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0], 1)

    def test_concurrent_duplicate_submission_creates_one_row(self):
        body = submission()
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.create(body), range(8)))
        self.assertEqual(len({item["id"] for item in results}), 1)

    def test_diagnostics_survive_storage_and_sync_without_expanding_list_payloads(self):
        snapshot = {
            "schemaVersion": 1,
            "capturedAt": 1000000,
            "windowSeconds": 300,
            "events": [
                {
                    "at": 999999,
                    "kind": "request",
                    "page": "billing",
                    "method": "GET",
                    "route": "/api/quantity-sheets/:id",
                    "status": 500,
                    "durationMs": 30,
                    "requestId": "0123456789abcdef",
                }
            ],
        }
        body = submission(diagnostics=snapshot)
        item = self.create(body)
        self.assertEqual(self.create(copy.deepcopy(body))["id"], item["id"])
        self.assertNotIn("diagnostics", item["environment"])
        self.assertEqual(self.detail(item["id"])["diagnostics"], snapshot)
        with self.connect() as conn:
            repo.ensure_schema(conn)
            self.assertNotIn("diagnostics", service.list_page(conn, ACTOR, {})["items"][0]["environment"])
            self.assertEqual(json.loads(repo.get(conn, item["id"])["environment"])["diagnostics"], snapshot)
        self.run_worker()
        remote_body = self.client.issues[0]["body"]
        self.assertIn("诊断信息（用户选择附带）", remote_body)
        self.assertEqual(json.loads(remote_body.split("```json\n")[1].split("\n```")[0]), snapshot)

    def test_omitted_diagnostics_keep_legacy_replays_and_remote_body_compatible(self):
        body = submission()
        item = self.create(body)
        self.assertEqual(self.create({**body, "diagnostics": None})["id"], item["id"])
        self.assertIsNone(self.detail(item["id"])["diagnostics"])
        self.run_worker()
        self.assertNotIn("诊断信息", self.client.issues[0]["body"])

    def test_assistant_feedback_keeps_the_query_reference_in_local_detail(self):
        reference = "0123456789abcdef"
        body = submission(environment={"page": "assistant", "assistantRequestId": reference})
        item = self.create(body)
        self.assertEqual(self.create(body)["id"], item["id"])
        detail = self.detail(item["id"])
        self.assertEqual(detail["item"]["environment"]["assistantRequestId"], reference)
        self.assertIsNone(detail["diagnostics"])
        self.run_worker()
        self.assertNotIn(reference, self.client.issues[0]["body"])
        for environment in (
            {"page": "assistant", "assistantRequestId": "https://example.test"},
            {"page": "feedback", "assistantRequestId": reference},
        ):
            with self.subTest(environment=environment), self.assertRaisesRegex(ValueError, "助手查询编号无效"):
                self.create(submission(environment=environment))

    def test_assistant_context_is_private_to_author_and_admin_detail(self):
        context = "用户：查登记情况\n助手：这次查询还没能核实答案。"
        body = submission(environment={"page": "assistant"}, assistantContext=f" {context}\n ")
        item = self.create(body)
        self.assertNotIn("assistantContext", item)
        self.assertNotIn("assistantContext", item["environment"])
        self.assertEqual(self.create({**body, "assistantContext": context})["id"], item["id"])
        with self.assertRaisesRegex(ValueError, "同一请求标识"):
            self.create({**body, "assistantContext": "不同的上下文"})

        other = {**ACTOR, "id": "other"}
        with self.connect() as conn:
            self.assertEqual(json.loads(repo.get(conn, item["id"])["environment"])["assistantContext"], context)
            for actor in (ACTOR, ADMIN, other):
                with self.subTest(actor=actor["id"]):
                    detail = service.detail(conn, actor, item["id"])
                    if actor == other:
                        self.assertNotIn("assistantContext", detail)
                    else:
                        self.assertEqual(detail["assistantContext"], context)
                    self.assertNotIn("assistantContext", detail["item"]["environment"])
                    listed = service.list_page(conn, actor, {})["items"][0]
                    self.assertNotIn("assistantContext", listed)
                    self.assertNotIn("assistantContext", listed["environment"])

        self.run_worker()
        self.assertNotIn("assistantContext", self.client.issues[0]["body"])
        self.assertNotIn(context, self.client.issues[0]["body"])
        with self.connect() as conn:
            for event in conn.execute("SELECT payload FROM audit_events WHERE entity_id=?", (item["id"],)):
                self.assertNotIn("assistantContext", event["payload"])
                self.assertNotIn(context, event["payload"])

    def test_assistant_context_rejects_invalid_values_and_omits_blank_values(self):
        for page, context in (("feedback", "上下文"), ("assistant", "字" * 4001), ("assistant", 12)):
            with self.subTest(page=page, context_type=type(context)), self.assertRaises(ValueError):
                self.create(submission(environment={"page": page}, assistantContext=context))

        body = submission(environment={"page": "assistant"})
        item = self.create(body)
        for context in (None, " \n "):
            self.assertEqual(self.create({**body, "assistantContext": context})["id"], item["id"])
        self.assertNotIn("assistantContext", self.detail(item["id"]))

    def test_diagnostics_reject_sensitive_or_unbounded_fields_before_writing(self):
        snapshot = {"schemaVersion": 1, "capturedAt": 1000000, "windowSeconds": 300, "events": []}
        invalid = [
            {**snapshot, "token": "SECRET"},
            {**snapshot, "schemaVersion": True},
            {
                **snapshot,
                "events": [
                    {
                        "at": 999999,
                        "page": "billing",
                        "kind": "error",
                        "errorType": "TypeError",
                        "source": "runtime",
                        "message": "SECRET",
                    }
                ],
            },
            {
                **snapshot,
                "events": [
                    {
                        "at": 999999,
                        "page": "billing",
                        "kind": "request",
                        "method": "GET",
                        "route": "/api/quantity-sheets/SECRET?token=SECRET",
                        "status": 500,
                        "durationMs": 3,
                    }
                ],
            },
            {**snapshot, "events": [{"at": 999999, "page": "SECRET", "kind": "navigation"}]},
            {**snapshot, "events": [{"at": 600000, "page": "billing", "kind": "navigation"}]},
            {**snapshot, "events": [{"at": 999999, "page": "billing", "kind": "navigation"}] * 51},
        ]
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(ValueError) as raised:
                self.create(submission(diagnostics=value))
            self.assertNotIn("SECRET", str(raised.exception))
        with self.connect() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM feedback").fetchone()[0], 0)

    def test_pagination_filters_and_everyone_can_view(self):
        for title in ("需要帮助", "%特殊_文本", "建议功能"):
            self.create(submission(title=title))
        with self.connect() as conn:
            page = service.list_page(conn, ADMIN, {"limit": "1", "offset": "1"})
            self.assertEqual(page["total"], 3)
            self.assertEqual(len(page["items"]), 1)
            self.assertEqual(service.list_page(conn, ADMIN, {"mine": "1"})["total"], 0)
            self.assertEqual(service.list_page(conn, ACTOR, {"keyword": "%特殊_"})["total"], 1)

    def test_header_filters_cover_all_pages_and_exclude_own_column(self):
        first = self.create(submission(title="早期反馈", module="巡检", kind="bug"))
        second = self.create(submission(title="近期反馈", module="巡检", kind="question"), ADMIN)
        self.create(submission(title="其他模块", module="结算", kind="suggestion"))
        removed = self.create(submission(title="已删除", module="删除专用"))
        with self.connect() as conn:
            conn.execute("UPDATE feedback SET status='deleted' WHERE id=?", (removed["id"],))
            params = {
                "columnFilters": json.dumps({"module": ["巡检"], "kind": ["bug", "question"]}),
                "limit": "1",
                "offset": "1",
                "sortKey": "number",
                "sortDir": "asc",
            }
            page = service.list_page(conn, ACTOR, params)
            self.assertEqual(page["total"], 2)
            self.assertEqual(page["items"][0]["id"], second["id"])
            options = service.filter_options(conn, ACTOR, {**params, "column": "module"})["items"]
            self.assertEqual(options, [{"value": "巡检", "label": "巡检", "count": 2}])
            options = service.filter_options(conn, ACTOR, {"column": "module"})["items"]
            self.assertEqual({row["value"] for row in options}, {"巡检", "结算"})
            params["columnFilters"] = json.dumps({"module": ["巡检"], "author": [ACTOR["id"]]})
            self.assertEqual(service.list_page(conn, ACTOR, params)["total"], 1)
            params["offset"] = "0"
            self.assertEqual(service.list_page(conn, ACTOR, params)["items"][0]["id"], first["id"])
            authors = service.filter_options(conn, ACTOR, {**params, "column": "author"})["items"]
            self.assertEqual({row["value"] for row in authors}, {ACTOR["id"], ADMIN["id"]})

    def test_header_sync_filter_matches_presented_state(self):
        item = self.create()
        with self.connect() as conn:
            for state, error, uncertain in [
                ("pending", "", 0),
                ("working", "", 0),
                ("pending", "断网", 0),
                ("blocked", "无权限", 0),
                ("blocked", "待核对", 1),
                ("done", "旧错误", 1),
            ]:
                conn.execute(
                    "UPDATE feedback_tasks SET state=?,error=?,uncertain=? WHERE feedback_id=?",
                    (state, error, uncertain, item["id"]),
                )
                for configured in (True, False):
                    with patch.object(service, "CAGELEDGER_GITEA_TOKEN", "mock-token" if configured else ""):
                        expected = repo.sync_state(conn, item["id"], configured)[0]
                        options = service.filter_options(conn, ACTOR, {"column": "syncStatus"})["items"]
                        self.assertEqual(options[0]["value"], expected)
                        page = service.list_page(conn, ACTOR, {"columnFilters": json.dumps({"syncStatus": [expected]})})
                        self.assertEqual(page["items"][0]["syncStatus"], expected)
            conn.commit()
            service.encounter(conn, ADMIN, item["id"], {"encountered": True})
            self.assertEqual(
                service.filter_options(conn, ACTOR, {"column": "encounterCount"})["items"][0]["value"], "1"
            )

    def test_header_filter_and_sort_reject_invalid_input(self):
        self.create()
        with self.connect() as conn:
            for filters in [
                "[]",
                "invalid",
                json.dumps({"unknown": []}),
                json.dumps({"module": "巡检"}),
                json.dumps({"module": [1]}),
                json.dumps({"module": ["巡检"] * 101}),
            ]:
                with self.assertRaises(ValueError):
                    service.list_page(conn, ACTOR, {"columnFilters": filters})
            for params in [{"sortKey": "number;DROP TABLE feedback"}, {"sortDir": "invalid"}]:
                with self.assertRaises(ValueError):
                    service.list_page(conn, ACTOR, params)
            with self.assertRaises(ValueError):
                service.filter_options(conn, ACTOR, {"column": "invalid"})
            page = service.list_page(conn, ACTOR, {"columnFilters": json.dumps({"title": ["' OR 1=1 --"]})})
            self.assertEqual(page["total"], 0)

    def test_list_metadata_matches_detail_projection_and_preserves_task_precedence(self):
        items = [self.create(submission(title=f"混合同步状态 {index}")) for index in range(8)]
        with self.connect() as conn:
            for index, item in enumerate(items):
                conn.execute("DELETE FROM feedback_tasks WHERE feedback_id=?", (item["id"],))
                states = [
                    [],
                    [("done", "旧错误", 1)],
                    [("pending", "", 0)],
                    [("working", "", 0), ("pending", "稍后错误", 0)],
                    [("pending", "先前错误", 0), ("blocked", "无权限", 0)],
                    [("blocked", "先核对", 1), ("blocked", "后错误", 0)],
                    [("blocked", "先错误", 0), ("blocked", "后核对", 1)],
                    [("done", "旧错误", 1), ("working", "", 0)],
                ][index]
                for ordinal, (state, error, uncertain) in enumerate(states):
                    conn.execute(
                        "INSERT INTO feedback_tasks(feedback_id,kind,entity_id,state,error,uncertain) VALUES(?,?,?,?,?,?)",
                        (item["id"], f"task-{ordinal}", item["id"], state, error, uncertain),
                    )
                for actor in [ACTOR, ADMIN][: index % 3]:
                    conn.execute("INSERT INTO feedback_encounters VALUES(?,?,?)", (item["id"], actor["id"], "test"))
            conn.commit()
            configured_states = ["synced", "synced", "pending", "error", "error", "uncertain", "error", "pending"]
            configured_errors = ["", "", "", "稍后错误", "无权限", "先核对", "先错误", ""]
            for configured in (True, False):
                with patch.object(service, "CAGELEDGER_GITEA_TOKEN", "mock-token" if configured else ""):
                    for user in (ACTOR, ADMIN, {**ACTOR, "id": "unrelated"}):
                        expected = [
                            service.present(conn, row, user)
                            for row in repo.list_page(conn, user, {}, configured)["items"]
                        ]
                        changes = conn.total_changes
                        for _ in range(2):
                            page = service.list_page(conn, user, {})
                            self.assertEqual(page["items"], expected)
                            self.assertEqual(conn.total_changes, changes)
                        by_id = {row["id"]: row for row in page["items"]}
                        for index, item in enumerate(items):
                            state = configured_states[index] if configured or index < 2 else "unconfigured"
                            self.assertEqual(by_id[item["id"]]["syncStatus"], state)
                            error = (
                                configured_errors[index]
                                if configured
                                else ("" if index < 2 else "未配置共享 Gitea Token，反馈已留档")
                            )
                            self.assertEqual(by_id[item["id"]]["syncError"], error if user["role"] == "admin" else "")
                        if not configured:
                            self.assertEqual(page["items"][-1]["syncStatus"], "synced")
                        if user["role"] != "admin":
                            self.assertTrue(
                                all(item["syncError"] == "" and item["issueUrl"] == "" for item in page["items"])
                            )

    def test_list_sql_budget_is_bounded_by_page_and_empty_pages_skip_metadata(self):
        for index in range(105):
            self.create(submission(title=f"批量列表 {index}"))
        with self.connect() as conn:
            for limit, offset, count in [(1, 0, 1), (20, 0, 20), (100, 0, 100), (200, 100, 5), (20, 105, 0)]:
                statements = []
                conn.set_trace_callback(statements.append)
                try:
                    page = service.list_page(conn, ACTOR, {"limit": str(limit), "offset": str(offset)})
                finally:
                    conn.set_trace_callback(None)
                self.assertEqual(len(page["items"]), count)
                self.assertEqual(page["total"], 105)
                self.assertEqual(len(statements), 4 if count else 2)

    def test_list_observes_remote_deletion_after_pagination(self):
        item = self.create()
        with self.connect() as conn:
            page = repo.list_page(conn, ACTOR, {}, True)
            with self.connect() as writer:
                writer.execute("UPDATE feedback SET status='deleted' WHERE id=?", (item["id"],))
                writer.execute(
                    "UPDATE feedback_tasks SET state='done',error='',uncertain=0 WHERE feedback_id=?", (item["id"],)
                )
            expected = service.present(conn, page["items"][0], ACTOR)
            with patch.object(repo, "list_page", return_value=page):
                actual = service.list_page(conn, ACTOR, {})["items"][0]
            self.assertEqual(actual, expected)
            self.assertEqual(actual["syncStatus"], "removed")

    def test_environment_does_not_accept_query_urls(self):
        with self.assertRaises(ValueError):
            self.create(submission(environment={"page": "https://host/app?token=secret"}))

    def test_append_and_encounter_are_idempotent_and_audited(self):
        item = self.create()
        body = {"requestId": str(uuid4()), "body": "我补充一下"}
        with self.connect() as conn:
            first = service.supplement(conn, ADMIN, item["id"], body)
        with self.connect() as conn:
            self.assertEqual(first["id"], service.supplement(conn, ADMIN, item["id"], body)["id"])
        for _ in range(2):
            with self.connect() as conn:
                self.assertEqual(service.encounter(conn, ADMIN, item["id"], {"encountered": True})["encounterCount"], 1)
        with self.connect() as conn:
            self.assertEqual(service.encounter(conn, ADMIN, item["id"], {"encountered": False})["encounterCount"], 0)
            self.assertEqual(repo.get(conn, item["id"])["description"], "详细描述")
        self.run_worker()
        self.assertEqual(len(self.client.issues), 1)
        self.assertEqual(len(self.detail(item["id"])["comments"]), 1)
        self.assertEqual(sum(sync.marker("encounters", item["id"]) in row["body"] for row in self.client.comments), 1)

    def test_no_token_keeps_local_record_and_admin_actions_guarded(self):
        with patch.object(service, "CAGELEDGER_GITEA_TOKEN", ""):
            item = self.create()
            self.assertEqual(item["syncStatus"], "unconfigured")
            with self.connect() as conn:
                with self.assertRaises(PermissionError):
                    service.integration(conn, ACTOR)
        with self.connect() as conn:
            with self.assertRaises(PermissionError):
                service.retry(conn, ACTOR, item["id"])

    def test_actual_screenshot_validation_limit_idempotency_and_ownership(self):
        item = self.create()
        identity = {"requestId": str(uuid4())}
        with self.connect() as conn:
            uploaded = files.upload(conn, ACTOR, item["id"], identity, "图片.png", screenshot(), self.root)
        with self.connect() as conn:
            self.assertEqual(
                files.upload(conn, ACTOR, item["id"], identity, "图片.png", screenshot(), self.root)["id"],
                uploaded["id"],
            )
        with self.connect() as conn:
            with self.assertRaises(PermissionError):
                files.upload(conn, ADMIN, item["id"], {"requestId": str(uuid4())}, "test.png", screenshot(), self.root)
        for _ in range(4):
            with self.connect() as conn:
                files.upload(conn, ACTOR, item["id"], {"requestId": str(uuid4())}, "test.png", screenshot(), self.root)
        with self.connect() as conn:
            with self.assertRaises(ValueError):
                files.upload(conn, ACTOR, item["id"], {"requestId": str(uuid4())}, "six.png", screenshot(), self.root)
        for invalid in (b"not png", b"x" * (files.MAX_BYTES + 1), screenshot()[:-8]):
            with self.subTest(size=len(invalid)), self.assertRaises(ValueError):
                files.validate(invalid)

    def test_issue_timeout_reconciles_without_duplicate_and_restore_keeps_binding(self):
        item = self.create()
        self.client.after_post = lambda: (_ for _ in ()).throw(RemoteError("timeout", uncertain=True))
        self.run_worker()
        self.assertEqual(len(self.client.issues), 1)
        self.make_due()
        self.run_worker()
        self.assertEqual(self.detail(item["id"])["item"]["issueNumber"], 1)
        self.assertEqual(len(self.client.issues), 1)
        with self.connect() as conn:
            uploaded = files.upload(
                conn, ACTOR, item["id"], {"requestId": str(uuid4())}, "restore.png", screenshot(), self.root
            )
            stored = files.accessible(conn, uploaded["id"])["storage_name"]
        self.run_worker()
        backup = self.root / "backup.sqlite"
        file_backup = self.root / "backup-files"
        file_backup.mkdir()
        shutil.copy2(self.root / stored, file_backup / stored)
        with self.connect() as conn, sqlite3.connect(backup, factory=ClosingConnection) as target:
            conn.backup(target)
        (self.root / stored).unlink()
        shutil.copy2(backup, self.db)
        shutil.copy2(file_backup / stored, self.root / stored)
        with self.connect() as conn:
            repo.ensure_schema(conn)
            worker.recover(conn)
            restored = files.accessible(conn, uploaded["id"])
            self.assertEqual((self.root / restored["storage_name"]).read_bytes(), screenshot())
        self.run_worker()
        self.assertEqual(len(self.client.issues), 1)

    def test_unconfirmed_creation_never_blindly_reposts(self):
        item = self.create()
        self.client.fail = RemoteError("unknown timeout", uncertain=True)
        self.run_worker()
        self.make_due()
        self.run_worker()
        with self.connect() as conn:
            self.assertEqual(repo.sync_state(conn, item["id"])[0], "uncertain")
            service.retry(conn, ADMIN, item["id"])
        self.run_worker()
        self.assertFalse(self.client.issues)
        self.assertEqual(sum(method == "POST" for method, _, _ in self.client.calls), 1)

    def test_confirmed_connection_failure_retries_after_network_returns(self):
        item = self.create()
        self.client.fail = RemoteError("connection refused", uncertain=False)
        self.run_worker()
        self.assertFalse(self.client.issues)
        self.make_due()
        self.run_worker()
        self.assertEqual(self.detail(item["id"])["item"]["issueNumber"], 1)

    def test_poll_logging_is_quiet_until_visible_remote_content_changes(self):
        item = self.create()
        with patch.object(worker, "emit_event") as log:
            self.run_worker()
        self.assertEqual([call.args[0] for call in log.call_args_list], ["feedback_remote_sync_completed"])
        with self.connect() as conn:
            audits = conn.execute("SELECT count(*) FROM audit_events").fetchone()[0]
        with patch.object(worker, "emit_event") as log:
            self.refresh(item["id"])
        log.assert_not_called()
        with self.connect() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM audit_events").fetchone()[0], audits)

        comment = {"id": 42, "body": "comment-one", "updated_at": "2026-11-02", "user": {"login": "dev"}}
        self.client.comments.append(comment)
        changes = (
            lambda: self.client.issues[0].update(state="closed"),
            lambda: comment.update(body="comment-two"),
            lambda: self.client.assets.update({"/issues/comments/42/assets": [{"id": 7, "name": "x.png", "size": 8}]}),
            lambda: self.client.assets.clear(),
            lambda: self.client.comments.clear(),
        )
        for change in changes:
            change()
            with patch.object(worker, "emit_event") as log:
                self.refresh(item["id"])
            self.assertEqual([call.args[0] for call in log.call_args_list], ["feedback_remote_sync_completed"])
            with patch.object(worker, "emit_event") as log:
                self.refresh(item["id"])
            log.assert_not_called()

    def test_failed_poll_logs_its_stage_and_recovery_even_without_projection_changes(self):
        item = self.create()
        self.run_worker()
        with self.connect() as conn:
            repo.enqueue(conn, item["id"], "refresh")
        self.client.fail = RemoteError("private-remote-url-key", uncertain=False)
        with patch.object(worker, "emit_event") as log:
            self.run_worker()
        log.assert_called_once()
        self.assertEqual(log.call_args.args[0], "feedback_remote_sync_failed")
        self.assertEqual(log.call_args.kwargs["stage"], "refresh")
        self.assertTrue(log.call_args.kwargs["rate_limit"])
        self.make_due()
        with patch.object(worker, "emit_event") as log:
            self.run_worker()
        self.assertEqual([call.args[0] for call in log.call_args_list], ["feedback_remote_sync_recovered"])
        with self.connect() as conn:
            task = conn.execute("SELECT * FROM feedback_tasks WHERE kind='refresh'").fetchone()
        self.assertEqual((task["state"], task["attempts"], task["error"]), ("done", 0, ""))

    def test_refresh_502_respects_jittered_backoff_and_preserves_local_content(self):
        item = self.create()
        self.run_worker()
        with self.connect() as conn:
            repo.enqueue(conn, item["id"], "refresh")
        self.client.fail = RemoteError("upstream", http_status=502, category="remote_http")
        with (
            patch.object(worker.time, "time", return_value=100),
            patch.object(worker.random, "uniform", return_value=24) as jitter,
        ):
            self.assertTrue(worker.run_once(self.connect, self.client, self.root))
            self.assertFalse(worker.run_once(self.connect, self.client, self.root))
            jitter.assert_called_once_with(22.5, 30)
        with self.connect() as conn:
            task = conn.execute("SELECT state,due_at,attempts FROM feedback_tasks WHERE kind='refresh'").fetchone()
            self.assertEqual(tuple(task), ("pending", 124, 1))
        with patch.object(worker.time, "time", return_value=124):
            self.run_worker()
        self.assertEqual(self.detail(item["id"])["item"]["description"], "详细描述")
        self.assertEqual(len(self.client.issues), 1)

    def test_refresh_outage_defers_other_reads_but_create_and_recovery_still_work(self):
        items = [self.create() for _ in range(4)]
        self.run_worker()
        with self.connect() as conn:
            for item in items:
                repo.enqueue(conn, item["id"], "refresh")
        schedule = worker.RefreshSchedule()
        with patch.object(worker.time, "monotonic", return_value=100):
            for _ in range(2):
                self.client.fail = RemoteError("timeout", category="network_timeout")
                self.assertTrue(worker.run_once(self.connect, self.client, self.root, schedule))
            self.assertEqual(schedule.retry_at, 130)
            self.assertFalse(worker.run_once(self.connect, self.client, self.root, schedule))
            self.assertEqual(schedule.idle_seconds, 30)
            extra = self.create()
            self.assertTrue(worker.run_once(self.connect, self.client, self.root, schedule))
            self.assertTrue(self.detail(extra["id"])["item"]["issueNumber"])
            self.assertFalse(worker.run_once(self.connect, self.client, self.root, schedule))
        with patch.object(worker.time, "monotonic", return_value=130):
            self.assertTrue(worker.run_once(self.connect, self.client, self.root, schedule))
        self.assertEqual(schedule.failures, 0)
        self.make_due()
        self.run_worker()
        with self.connect() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM feedback_tasks WHERE state!='done'").fetchone()[0], 0)

    def test_idle_worker_wait_respects_nearest_retry_and_stop_wakes_it(self):
        schedule = worker.RefreshSchedule()
        self.assertFalse(worker.run_once(self.connect, self.client, self.root, schedule))
        self.assertEqual(schedule.idle_seconds, 30)
        self.create()
        with self.connect() as conn:
            conn.execute("UPDATE feedback_tasks SET due_at=103")
        with patch.object(worker.time, "time", return_value=100):
            self.assertFalse(worker.run_once(self.connect, self.client, self.root, schedule))
        self.assertEqual(schedule.idle_seconds, 3)
        with patch.multiple(worker, _stop=threading.Event(), _wake=threading.Event()):
            worker.stop()
            self.assertTrue(worker._wake.is_set())

    def test_credential_recovery_is_limited_to_the_same_repository(self):
        item, other = self.create(), self.create()
        with self.connect() as conn:
            conn.execute("UPDATE feedback SET repository=? WHERE id=?", (REPOSITORY + "-other", other["id"]))
            conn.execute("UPDATE feedback_tasks SET state='blocked',attempts=1,error=?", (AUTH_ERROR,))
            worker.requeue_configuration_errors(conn, REPOSITORY)
        self.run_worker()
        with self.connect() as conn:
            remaining = conn.execute(
                "SELECT state,attempts,error FROM feedback_tasks WHERE feedback_id=?", (other["id"],)
            ).fetchone()
            self.assertEqual(tuple(remaining), ("blocked", 1, AUTH_ERROR))
        self.assertEqual(self.detail(item["id"])["item"]["issueNumber"], 1)
        self.assertEqual(len(self.client.issues), 1)

    def test_concurrent_claim_respects_durable_ownership_while_remote_post_is_pending(self):
        item = self.create()
        claimed, proceed = threading.Event(), threading.Event()

        def after_post():
            claimed.set()
            self.assertTrue(proceed.wait(5))

        self.client.after_post = after_post
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(worker.run_once, self.connect, self.client, self.root)
            try:
                self.assertTrue(claimed.wait(5))
                with self.connect() as conn:
                    task = conn.execute("SELECT state,uncertain FROM feedback_tasks WHERE kind='create'").fetchone()
                    self.assertEqual(tuple(task), ("working", 1))
                self.assertFalse(pool.submit(worker.run_once, self.connect, self.client, self.root).result(timeout=3))
            finally:
                proceed.set()
            self.assertTrue(first.result(timeout=3))
        self.assertEqual(self.detail(item["id"])["item"]["issueNumber"], 1)
        self.assertEqual(sum(method == "POST" for method, *_ in self.client.calls), 1)

    def test_restart_in_flight_creation_is_reconciled(self):
        item = self.create()
        self.client.issues.append({"number": 7, "body": sync.marker("feedback", item["id"]), "state": "open"})
        with self.connect() as conn:
            conn.execute("UPDATE feedback_tasks SET state='working',uncertain=1 WHERE kind='create'")
            worker.recover(conn)
        worker.run_once(self.connect, self.client, self.root)
        self.assertEqual(self.detail(item["id"])["item"]["issueNumber"], 7)
        self.assertFalse(any(call[0] == "POST" for call in self.client.calls))

    def test_restart_resumes_configuration_blocked_tasks_for_current_repository(self):
        item = self.create()
        other = self.create()
        self.client.issues.append({"number": 7, "body": sync.marker("feedback", item["id"]), "state": "open"})
        with self.connect() as conn:
            conn.execute("UPDATE feedback SET repository=? WHERE id=?", (REPOSITORY + "-other", other["id"]))
            conn.execute(
                "UPDATE feedback_tasks SET state='blocked',uncertain=1,error=?",
                ("共享仓库地址已变更，历史反馈暂停同步；不会向新仓库重复建单",),
            )
        stop = threading.Event()
        with (
            patch.multiple(
                worker,
                connect_db=self.connect,
                FEEDBACK_FILES_PATH=self.root,
                _stop=stop,
                _resume=threading.Event(),
                _health_state="recovering",
                _health_error="",
            ),
            patch.object(worker, "Client", return_value=self.client),
            patch.object(stop, "wait", side_effect=lambda _timeout: stop.set()),
        ):
            worker._run()
        self.assertEqual(self.detail(item["id"])["item"]["issueNumber"], 7)
        self.assertEqual(self.detail(other["id"])["item"]["syncStatus"], "uncertain")
        self.assertFalse(any(call[0] == "POST" for call in self.client.calls))

    def test_repeated_database_locks_in_recovery_keep_worker_running(self):
        item = self.create()
        stop = threading.Event()
        states = []
        original_recover, original_run_once = worker.recover, worker.run_once
        self.client.after_post = stop.set

        def wait(_timeout):
            states.append((worker._health_state, worker._health_error))
            if len(states) > 10:
                stop.set()

        with (
            patch.multiple(
                worker,
                connect_db=self.connect,
                FEEDBACK_FILES_PATH=self.root,
                _stop=stop,
                _resume=threading.Event(),
                _health_state="recovering",
                _health_error="",
            ),
            patch.object(worker, "Client", return_value=self.client),
            patch.object(stop, "wait", side_effect=wait),
            patch.object(worker, "recover") as recovery,
            patch.object(worker, "run_once") as run,
        ):
            calls = 0

            def recover(conn):
                nonlocal calls
                calls += 1
                if calls in {1, 2, 4}:
                    raise sqlite3.OperationalError("database is locked")
                original_recover(conn)

            runs = 0

            def run_once(*args):
                nonlocal runs
                runs += 1
                if runs == 1:
                    raise sqlite3.OperationalError("database is locked")
                return original_run_once(*args)

            recovery.side_effect, run.side_effect = recover, run_once
            worker._run()
            self.assertEqual(worker._health_state, "running")
        self.assertEqual(len(self.client.issues), 1)
        self.assertEqual(self.detail(item["id"])["item"]["issueNumber"], 1)
        self.assertEqual(sum(state == "recovering" for state, _ in states), 4)
        self.assertTrue(all("数据库暂时繁忙" in error for state, error in states if state == "recovering"))

    def test_idle_queue_does_not_acquire_writer_lock(self):
        with self.connect() as writer, self.connect() as reader:
            writer.execute("BEGIN IMMEDIATE")
            reader.execute("PRAGMA busy_timeout=0")
            worker.recover(reader)
            self.assertFalse(worker.run_once(lambda: reader, self.client, self.root))

    def test_resume_restarts_dead_worker_once(self):
        dead, replacement = Mock(), Mock()
        dead.is_alive.return_value = False
        replacement.is_alive.return_value = True
        with (
            patch.multiple(
                worker,
                CAGELEDGER_GITEA_TOKEN="mock-token",
                _thread=dead,
                _stop=threading.Event(),
                _resume=threading.Event(),
                _health_state="running",
                _health_error="",
            ),
            patch.object(worker.threading, "Thread", return_value=replacement) as factory,
        ):
            self.assertEqual(worker.health()["workerState"], "stopped")
            worker.resume()
            worker.resume()
            self.assertEqual(worker.health()["workerState"], "recovering")
            self.assertTrue(worker._resume.is_set())
            factory.assert_called_once()
            replacement.start.assert_called_once()

    def test_integration_reports_stopped_worker_even_without_task_errors(self):
        self.create()
        with (
            patch.multiple(
                worker, CAGELEDGER_GITEA_TOKEN="mock-token", _thread=None, _health_state="running", _health_error=""
            ),
            self.connect() as conn,
        ):
            state = service.integration(conn, ADMIN)
            self.assertEqual(state["workerState"], "stopped")
            self.assertEqual(state["pending"], 1)
            self.assertEqual(state["errors"], 0)
            self.assertIn("同步 Gitea", state["workerError"])

    def test_admin_retry_enqueues_stale_refresh_and_resumes_worker(self):
        item = self.create()
        self.run_worker()
        with self.connect() as conn:
            conn.execute("UPDATE feedback SET last_synced_at='' WHERE id=?", (item["id"],))
        with patch.object(worker, "resume") as resume, self.connect() as conn:
            service.retry(conn, ADMIN, item["id"])
            task = conn.execute("SELECT state FROM feedback_tasks WHERE kind='refresh'").fetchone()
            self.assertEqual(task[0], "pending")
            resume.assert_called_once()
        self.run_worker()
        self.assertEqual(len(self.client.issues), 1)

    def test_comment_and_attachment_timeouts_reconcile(self):
        item = self.create()
        self.run_worker()
        with self.connect() as conn:
            comment = service.supplement(conn, ACTOR, item["id"], {"requestId": str(uuid4()), "body": "补充图片"})
        self.client.after_post = lambda: (_ for _ in ()).throw(RemoteError("timeout", uncertain=True))
        self.run_worker()
        self.make_due()
        self.run_worker()
        with self.connect() as conn:
            files.upload(
                conn,
                ACTOR,
                item["id"],
                {"requestId": str(uuid4()), "commentId": comment["id"]},
                "image.png",
                screenshot(),
                self.root,
            )
        self.client.after_post = lambda: (_ for _ in ()).throw(RemoteError("timeout", uncertain=True))
        self.run_worker()
        self.make_due()
        self.run_worker()
        self.assertEqual(len(self.client.comments), 1)
        self.assertEqual(sum(len(items) for items in self.client.assets.values()), 1)

    def test_repo_change_blocks_old_tasks_without_remote_writes(self):
        item = self.create()
        self.client.repository = REPOSITORY + "-new"
        self.run_worker()
        self.assertFalse(self.client.calls)
        with self.connect() as conn:
            self.assertIn("地址已变更", repo.sync_state(conn, item["id"])[1])

    def test_remote_comments_edits_deletions_internal_assets_and_original_preserved(self):
        item = self.create()
        self.run_worker()
        public = {"id": 10, "body": "公开回复", "user": {"login": "developer"}}
        internal = {"id": 11, "body": " \n【内部】不公开", "user": {"login": "developer"}}
        self.client.comments.extend([public, internal])
        self.client.assets["/issues/comments/10/assets"] = [
            {"id": 9, "name": "image.png", "size": 42, "browser_download_url": REPOSITORY + "/attachments/id"}
        ]
        self.refresh(item["id"])
        detail = self.detail(item["id"])
        self.assertEqual([row["body"] for row in detail["comments"]], ["公开回复"])
        self.assertFalse(any(path == "/issues/comments/11/assets" for _, path, _ in self.client.calls))
        attachment_id = detail["comments"][0]["attachments"][0]["id"]
        public["body"] = "修改公开回复"
        self.refresh(item["id"])
        self.assertEqual(self.detail(item["id"])["comments"][0]["body"], "修改公开回复")
        public["body"] = "【内部】现在改成内部"
        self.refresh(item["id"])
        self.assertFalse(self.detail(item["id"])["comments"])
        with self.connect() as conn:
            with self.assertRaises(LookupError):
                files.accessible(conn, attachment_id)
        public["body"] = "恢复公开"
        self.refresh(item["id"])
        self.client.comments.clear()
        self.refresh(item["id"])
        self.assertFalse(self.detail(item["id"])["comments"])
        self.assertEqual(self.detail(item["id"])["item"]["description"], "详细描述")

    def test_deleted_issue_removes_feedback_from_api_stops_tasks_and_audits(self):
        body = submission()
        item = self.create(body)
        with self.connect() as conn:
            attachment = files.upload(
                conn, ACTOR, item["id"], {"requestId": str(uuid4())}, "local.png", screenshot(), self.root
            )
        self.run_worker()
        with self.connect() as conn:
            local = service.supplement(conn, ACTOR, item["id"], {"requestId": str(uuid4()), "body": "原始补充"})
        self.run_worker()
        self.client.comments.append({"id": 20, "body": "远端回复", "user": {"login": "developer"}})
        self.client.comments[0]["body"] = "远端修改了本地补充"
        self.client.assets["/issues/comments/20/assets"] = [{"id": 9, "name": "remote.png", "size": 42}]
        self.refresh(item["id"])
        remote_attachment = next(row for row in self.detail(item["id"])["comments"] if row["source"] == "gitea")[
            "attachments"
        ][0]["id"]
        # Existing blocked refresh errors must be reconciled by polling, without manual database edits.
        with self.connect() as conn:
            conn.execute("UPDATE feedback_tasks SET state='blocked',error='旧404错误' WHERE kind='refresh'")
            repo.queue_stale(conn, age=-1)
        self.client.issues.clear()
        self.run_worker()
        with self.assertRaisesRegex(LookupError, "反馈已删除"):
            self.detail(item["id"])
        with self.assertRaisesRegex(LookupError, "反馈已删除"):
            self.create(body)
        with self.connect() as conn:
            self.assertEqual(repo.get(conn, item["id"])["status"], "deleted")
            for user in (ACTOR, ADMIN):
                for params in ({}, {"status": "deleted"}, {"mine": "1"}, {"keyword": body["title"]}):
                    self.assertEqual(service.list_page(conn, user, params)["total"], 0)
            for attachment_id in (attachment["id"], remote_attachment):
                with self.assertRaises(LookupError):
                    files.accessible(conn, attachment_id)
            self.assertEqual(service.integration(conn, ADMIN)["errors"], 0)
            payload = conn.execute(
                "SELECT payload FROM audit_events WHERE action='feedback.deleted' ORDER BY rowid DESC LIMIT 1"
            ).fetchone()[0]
            self.assertIn('"deleted"', payload)
            # Keep the request tombstone across restart/migration, so replay cannot recreate an issue.
            repo.ensure_schema(conn)
            repo.queue_stale(conn, age=-1)
            with self.assertRaisesRegex(LookupError, "反馈已删除"):
                service.queue_refresh(conn, item["id"])
        calls = len(self.client.calls)
        self.run_worker()
        self.assertEqual(len(self.client.calls), calls)
        for action in (
            lambda conn: service.supplement(conn, ACTOR, item["id"], {"requestId": str(uuid4()), "body": "新补充"}),
            lambda conn: service.encounter(conn, ACTOR, item["id"], {"encountered": True}),
            lambda conn: files.upload(
                conn, ACTOR, item["id"], {"requestId": str(uuid4())}, "new.png", screenshot(), self.root
            ),
            lambda conn: service.retry(conn, ADMIN, item["id"]),
            lambda conn: service.supplement(
                conn,
                ACTOR,
                item["id"],
                {
                    "requestId": conn.execute(
                        "SELECT request_id FROM feedback_comments WHERE id=?", (local["id"],)
                    ).fetchone()[0],
                    "body": "原始补充",
                },
            ),
        ):
            with self.connect() as conn, self.assertRaisesRegex(LookupError, "反馈已删除"):
                action(conn)

    def test_deleted_issue_during_pending_supplement_cancels_all_outbox_tasks(self):
        item = self.create()
        self.run_worker()
        with self.connect() as conn:
            service.supplement(conn, ACTOR, item["id"], {"requestId": str(uuid4()), "body": "待同步补充"})
        with self.connect() as conn:
            service.encounter(conn, ADMIN, item["id"], {"encountered": True})
        self.client.issues.clear()
        self.run_worker()
        with self.assertRaisesRegex(LookupError, "反馈已删除"):
            self.detail(item["id"])
        with self.connect() as conn:
            self.assertEqual(repo.get(conn, item["id"])["status"], "deleted")
            self.assertEqual(service.list_page(conn, ACTOR, {})["total"], 0)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM feedback_tasks WHERE state!='done'").fetchone()[0], 0)
        self.assertEqual(sum(method == "POST" and path == "/issues" for method, path, _ in self.client.calls), 1)

    def test_resource_404_does_not_mean_issue_deleted_when_issue_still_exists(self):
        item = self.create()
        self.run_worker()
        self.client.fail = RemoteError("附件不存在", permanent=True, http_status=404)
        self.refresh(item["id"])
        self.assertEqual(self.detail(item["id"])["item"]["status"], "pending")
        with self.connect() as conn:
            self.assertEqual(repo.sync_state(conn, item["id"])[0], "error")

    def test_repository_or_issue_list_unavailable_does_not_mark_deleted(self):
        for failing_path in ("", "/issues?state=all&type=issues"):
            with self.subTest(path=failing_path):
                item = self.create()
                self.run_worker()
                self.client.issues.clear()
                original_request, original_pages = self.client.request, self.client.pages

                def request(method, path, body=None, failing_path=failing_path, original_request=original_request):
                    if path == failing_path:
                        raise RemoteError("仓库不可访问", permanent=True, http_status=404)
                    return original_request(method, path, body)

                def pages(path, failing_path=failing_path, original_pages=original_pages):
                    if path == failing_path:
                        raise RemoteError("列表不可访问", permanent=True, http_status=404)
                    return original_pages(path)

                self.client.request, self.client.pages = request, pages
                try:
                    self.refresh(item["id"])
                    self.assertEqual(self.detail(item["id"])["item"]["status"], "pending")
                    with self.connect() as conn:
                        self.assertEqual(repo.sync_state(conn, item["id"])[0], "error")
                finally:
                    self.client.request, self.client.pages = original_request, original_pages

    def test_issue_listing_contradicts_404_so_deletion_is_not_confirmed(self):
        item = self.create()
        self.run_worker()
        original_request = self.client.request

        def request(method, path, body=None):
            if path == "/issues/1":
                raise RemoteError("工单不可访问", permanent=True, http_status=404)
            return original_request(method, path, body)

        self.client.request = request
        self.refresh(item["id"])
        self.assertEqual(self.detail(item["id"])["item"]["status"], "pending")
        with self.connect() as conn:
            self.assertEqual(repo.sync_state(conn, item["id"])[0], "error")

    def test_state_mapping_assignees_milestone_and_reopening(self):
        item = self.create()
        self.run_worker()
        issue = self.client.issues[0]
        cases = [
            ({"state": "open", "labels": []}, "pending"),
            ({"state": "open", "labels": [{"name": "反馈/处理中"}]}, "in_progress"),
            ({"state": "open", "labels": [{"name": "反馈/待验证"}, {"name": "bug"}]}, "verification"),
            ({"state": "closed", "labels": []}, "closed"),
            ({"state": "closed", "labels": [{"name": "反馈/已解决"}]}, "resolved"),
            ({"state": "open", "labels": [{"name": "反馈/已解决"}]}, "pending"),
            ({"state": "open", "labels": [{"name": "反馈/待处理"}, {"name": "反馈/待验证"}]}, "conflict"),
        ]
        for change, expected in cases:
            issue.update(change)
            self.refresh(item["id"])
            self.assertEqual(self.detail(item["id"])["item"]["status"], expected)
        issue.update({"assignees": [{"login": "hugo"}], "milestone": {"title": "1.6.0"}})
        self.refresh(item["id"])
        self.assertEqual(self.detail(item["id"])["item"]["fixVersion"], "1.6.0")
        self.assertEqual(self.detail(item["id"])["item"]["assignees"], ["hugo"])

    def test_network_does_not_hold_write_transaction(self):
        self.create()
        original = self.client.request

        def request(*args):
            with self.connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute("UPDATE feedback SET version=version+1")
            return original(*args)

        self.client.request = request
        self.run_worker()

    def test_auth_failure_stops_requests_until_explicit_admin_retry(self):
        item = self.create()
        original = self.client.request

        def denied(*args):
            self.client.auth_blocked = True
            raise RemoteError("权限不足", permanent=True)

        self.client.request = denied
        self.run_worker()
        self.assertFalse(worker.run_once(self.connect, self.client, self.root))
        with self.connect() as conn:
            self.assertEqual(repo.sync_state(conn, item["id"])[0], "error")
            service.retry(conn, ADMIN, item["id"])
        self.client.auth_blocked = False
        self.client.request = original
        self.run_worker()
        self.assertEqual(len(self.client.issues), 1)

    def test_worker_runs_without_update_check_enablement(self):
        with (
            patch.multiple(worker, CAGELEDGER_GITEA_TOKEN="mock", _thread=None),
            patch.object(worker.threading, "Thread") as thread,
            patch.object(system, "CAGELEDGER_UPDATE_CHECK_ENABLED", False),
        ):
            worker.start()
            thread.return_value.start.assert_called_once()

    def test_new_votes_during_sync_are_not_lost(self):
        item = self.create()
        self.run_worker()
        with self.connect() as conn:
            service.encounter(conn, ACTOR, item["id"], {"encountered": True})

        def add_vote():
            with self.connect() as conn:
                service.encounter(conn, ADMIN, item["id"], {"encountered": True})

        self.client.after_post = add_vote
        self.run_worker()
        statistics = [row for row in self.client.comments if sync.marker("encounters", item["id"]) in row["body"]]
        self.assertEqual(len(statistics), 1)
        self.assertIn("2 人", statistics[0]["body"])
