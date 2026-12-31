"""One serial worker; durable outbox and short transactions around external requests."""

import logging
import random
import sqlite3
import threading
import time

from server_app.config import (
    CAGELEDGER_FEEDBACK_REPOSITORY_ID,
    CAGELEDGER_GITEA_API_URL,
    CAGELEDGER_GITEA_TOKEN,
    CAGELEDGER_REPOSITORY_URL,
    FEEDBACK_FILES_PATH,
)
from server_app.db import connect_db
from server_app.runtime_logging import emit_event, log_context

from . import repository as repo
from . import sync
from .gitea import CONFIGURATION_ERRORS, REPOSITORY_CHANGED, Client, RemoteError

_lock = threading.Lock()
_thread = None
_stop = threading.Event()
_resume = threading.Event()
_wake = threading.Event()
_health_lock = threading.Lock()
_health_state = "recovering"
_health_error = ""


def _set_health(state, error=""):
    global _health_state, _health_error
    with _health_lock:
        _health_state, _health_error = state, error


def health():
    with _lock, _health_lock:
        if not CAGELEDGER_GITEA_TOKEN:
            return {"workerState": "unconfigured", "workerError": ""}
        if _health_state == "blocked" and not _stop.is_set():
            return {"workerState": "blocked", "workerError": _health_error}
        if not _thread or not _thread.is_alive() or _stop.is_set():
            return {
                "workerState": "stopped",
                "workerError": "反馈同步服务已停止，请在反馈详情点击“同步 Gitea”重试",
            }
        return {"workerState": _health_state, "workerError": _health_error}


def recover(conn):
    # A crashed POST remains uncertain. Restart only reconciles its stable remote marker.
    if conn.execute("SELECT 1 FROM feedback_tasks WHERE state='working' LIMIT 1").fetchone():
        conn.execute("UPDATE feedback_tasks SET state='pending',due_at=0 WHERE state='working'")


def requeue_configuration_errors(conn, repository):
    # Requeue work only after its original repository is configured again.
    eligible = """WHERE state='blocked' AND error IN (?,?,?)
                  AND feedback_id IN (SELECT id FROM feedback WHERE repository=? AND status!='deleted')"""
    arguments = (*CONFIGURATION_ERRORS, repository)
    if conn.execute(f"SELECT 1 FROM feedback_tasks {eligible} LIMIT 1", arguments).fetchone():
        conn.execute(f"UPDATE feedback_tasks SET state='pending',due_at=0,error='' {eligible}", arguments)


class RefreshSchedule:
    """Limit outage probes across refresh jobs without delaying queued writes."""

    def __init__(self):
        self.failures = 0
        self.retry_at = 0.0
        self.idle_seconds = 30.0

    def record_failure(self, error):
        if error.category not in {"connection_timeout", "network_timeout", "network"} and not (
            error.http_status and error.http_status >= 500
        ):
            return
        self.failures += 1
        if self.failures >= 2:
            delay = min(300, 30 * 2 ** min(self.failures - 2, 4))
            self.retry_at = time.monotonic() + delay

    def reset(self):
        self.failures = 0
        self.retry_at = 0.0


def run_once(connect, client, root, schedule=None):
    if client.auth_blocked:
        return False
    with log_context(component="feedback", stage="claim"), connect() as conn:
        # An idle queue needs no writer lock. Recheck the task after acquiring the transaction.
        remaining = schedule.retry_at - time.monotonic() if schedule else 0
        eligible = "state='pending'" + (" AND kind!='refresh'" if remaining > 0 else "")
        next_due = conn.execute(f"SELECT MIN(due_at) FROM feedback_tasks WHERE {eligible}").fetchone()[0]
        now = time.time()
        if next_due is None or next_due > now:
            if schedule:
                schedule.idle_seconds = min(30, remaining if remaining > 0 else 30, next_due - now if next_due else 30)
            return False
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            f"""SELECT * FROM feedback_tasks WHERE {eligible} AND due_at<=?
               ORDER BY CASE kind WHEN 'create' THEN 0 WHEN 'comment' THEN 1 WHEN 'asset' THEN 2 ELSE 3 END,id LIMIT 1""",
            (time.time(),),
        ).fetchone()
        if not row:
            return False
        task = dict(row)
        read = repo.sync_metadata if task["kind"] == "refresh" else repo.get
        feedback = read(conn, task["feedback_id"])
        if feedback["repository"] != client.repository:
            conn.execute(
                "UPDATE feedback_tasks SET state='blocked',error=? WHERE id=?",
                (REPOSITORY_CHANGED, task["id"]),
            )
            return True
        entity = None
        if task["kind"] == "comment":
            entity = dict(conn.execute("SELECT * FROM feedback_comments WHERE id=?", (task["entity_id"],)).fetchone())
        elif task["kind"] == "asset":
            entity = dict(
                conn.execute("SELECT * FROM feedback_attachments WHERE id=?", (task["entity_id"],)).fetchone()
            )
            if entity["comment_id"]:
                entity["comment"] = dict(
                    conn.execute("SELECT * FROM feedback_comments WHERE id=?", (entity["comment_id"],)).fetchone()
                )
        elif task["kind"] == "encounters":
            entity = {
                "count": conn.execute(
                    "SELECT COUNT(*) FROM feedback_encounters WHERE feedback_id=?", (feedback["id"],)
                ).fetchone()[0]
            }
        # Save potential uncertainty BEFORE calling POST, covering process death after remote success.
        mutating = task["kind"] in {"create", "comment", "asset", "encounters"}
        conn.execute(
            "UPDATE feedback_tasks SET state='working',started_at=?,uncertain=? WHERE id=?",
            (time.time(), int(mutating or task["uncertain"]), task["id"]),
        )
        conn.commit()
    started = time.perf_counter()
    phase = "remote"
    try:
        try:
            with log_context(component="feedback", operation="feedback_remote_sync", stage=task["kind"]):
                result = sync.perform(client, task, feedback, entity, root)
        except RemoteError as exc:
            if exc.http_status != 404 or not feedback["issue_number"] or not sync.confirmed_deleted(client, feedback):
                raise
            result = {"deleted": True}
        if schedule and task["kind"] == "refresh":
            schedule.reset()
        phase = "persist"
        with log_context(component="feedback", stage="sync_persist", jobId=task["id"]), connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            changed = sync.apply(conn, task, feedback, result)
            conn.execute(
                """UPDATE feedback_tasks SET state=CASE WHEN generation=? OR ? THEN 'done' ELSE 'pending' END,
                   due_at=0,uncertain=0,error='',attempts=0 WHERE id=?""",
                (task["generation"], bool(result.get("deleted")), task["id"]),
            )
            conn.commit()
        fields = {
            "component": "feedback",
            "operation": "feedback_remote_sync",
            "stage": task["kind"],
            "jobId": task["id"],
            "durationMs": round((time.perf_counter() - started) * 1000, 1),
        }
        if changed:
            emit_event("feedback_remote_sync_completed", **fields)
        if task["attempts"]:
            emit_event("feedback_remote_sync_recovered", **fields)
    except Exception as exc:
        emit_event(
            "feedback_remote_sync_failed",
            level=logging.WARNING,
            error=exc,
            rate_limit=True,
            component="feedback",
            operation="feedback_remote_sync",
            stage=task["kind"],
            category=getattr(exc, "category", "") or phase,
            jobId=task["id"],
            durationMs=round((time.perf_counter() - started) * 1000, 1),
        )
        if not isinstance(exc, RemoteError | OSError | ValueError | KeyError | TypeError):
            raise
        if not isinstance(exc, RemoteError):
            exc = RemoteError("同步响应或本地附件无效，请管理员检查", permanent=True, uncertain=mutating)
        if schedule and phase == "remote" and task["kind"] == "refresh" and not exc.permanent:
            schedule.record_failure(exc)
        attempts = task["attempts"] + 1
        delay = min(3600, 15 * 2 ** min(attempts, 8))
        with connect() as conn:
            conn.execute(
                "UPDATE feedback_tasks SET state=?,attempts=?,due_at=?,uncertain=?,error=? WHERE id=?",
                (
                    "blocked" if exc.permanent else "pending",
                    attempts,
                    time.time() + random.uniform(delay * 0.75, delay),
                    int(bool(task["uncertain"] or exc.uncertain)),
                    str(exc),
                    task["id"],
                ),
            )
            if client.auth_blocked:
                conn.execute(
                    """UPDATE feedback_tasks SET state='blocked',error=? WHERE state='pending'
                       AND feedback_id IN (SELECT id FROM feedback WHERE repository=? AND status!='deleted')""",
                    (str(exc), client.repository),
                )
    return True


def _run():
    stage = "initialize"
    try:
        client = Client(
            CAGELEDGER_REPOSITORY_URL,
            CAGELEDGER_GITEA_TOKEN,
            api_url=CAGELEDGER_GITEA_API_URL,
            repository_id=CAGELEDGER_FEEDBACK_REPOSITORY_ID,
            get_attempts=1,
        )
    except ValueError as exc:
        emit_event("feedback_worker_failed", level=logging.ERROR, error=exc, stage=stage, rate_limit=True)
        _set_health("blocked", str(exc))
        return
    last_poll = 0
    needs_recovery = True
    restore_config_blocked_tasks = True
    failed_stage = None
    schedule = RefreshSchedule()
    lock_failures = 0
    while not _stop.is_set():
        try:
            _wake.clear()
            # Recovery belongs to the protected loop too: repeated DB locks must not kill the worker.
            if needs_recovery:
                stage = "recover"
                with connect_db() as conn:
                    recover(conn)
                    if restore_config_blocked_tasks:
                        requeue_configuration_errors(conn, client.repository)
                needs_recovery = False
                restore_config_blocked_tasks = False
            if _resume.is_set():
                client.auth_blocked = False
                schedule.reset()
                _resume.clear()
            if not client.auth_blocked and time.monotonic() - last_poll >= 300:
                stage = "queue_stale"
                with log_context(component="feedback", stage=stage), connect_db() as conn:
                    repo.queue_stale(conn, repository=client.repository)
                last_poll = time.monotonic()
            stage = "claim_or_sync"
            worked = run_once(connect_db, client, FEEDBACK_FILES_PATH, schedule)
            lock_failures = 0
            _set_health(
                "blocked" if client.auth_blocked else "running",
                "Gitea 凭据或工单权限不足，请管理员处理后重试同步" if client.auth_blocked else "",
            )
            if failed_stage is not None:
                emit_event("feedback_worker_recovered", component="feedback", stage=failed_stage)
                failed_stage = None
            if worked:
                _stop.wait(0.2)
            elif not _stop.is_set():
                until_sweep = 300 - (time.monotonic() - last_poll)
                _wake.wait(30 if client.auth_blocked else max(0, min(schedule.idle_seconds, until_sweep)))
        except Exception as exc:
            emit_event("feedback_worker_failed", level=logging.WARNING, error=exc, stage=stage, rate_limit=True)
            failed_stage = stage
            # Never expose raw exceptions, request/response bodies, SQL or credentials.
            needs_recovery = True
            delay = 5
            message = "反馈同步服务暂时受阻，后台正在重试"
            if isinstance(exc, sqlite3.OperationalError) and any(
                word in str(exc).lower() for word in ("locked", "busy")
            ):
                message = "数据库暂时繁忙，反馈同步服务正在重试"
                # Do not repeatedly compete with a long-running import at the
                # same interval. Only the worker sleeps, with no open handle.
                lock_failures = min(lock_failures + 1, 4)
                delay = random.uniform(5, min(30, 5 * 2**lock_failures))
            _set_health("recovering", message)
            _stop.wait(delay)


def start():
    global _thread
    # Update-check enablement deliberately has no effect on feedback synchronization.
    if not CAGELEDGER_GITEA_TOKEN:
        return
    with _lock:
        if _thread and _thread.is_alive():
            return
        _stop.clear()
        _set_health("recovering")
        _thread = threading.Thread(target=_run, name="feedback-gitea", daemon=True)
        _thread.start()


def stop():
    _stop.set()
    _wake.set()


def wake():
    _wake.set()


def resume():
    _resume.set()
    _wake.set()
    start()
