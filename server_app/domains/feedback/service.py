"""Authenticated local feedback commands; no network access in transactions."""

import hashlib
import json
import re
from uuid import uuid4

from server_app.config import CAGELEDGER_FEEDBACK_REPOSITORY_ID, CAGELEDGER_GITEA_TOKEN, CAGELEDGER_REPOSITORY_URL
from server_app.domains.administration.audit import audit_event, write_audit_events
from server_app.shared import now_iso

from . import repository as repo
from .diagnostics import validate as validate_diagnostics
from .gitea import repository_identity, repository_settings

KINDS = {"bug", "suggestion", "question"}
STATUSES = {"pending", "in_progress", "verification", "resolved", "closed", "conflict", "deleted"}


def admin(user):
    if user.get("role") != "admin":
        raise PermissionError("仅管理员可管理反馈同步")


def text(value, limit, required=False):
    if not isinstance(value, str) or len(value) > limit or "\x00" in value:
        raise ValueError("反馈字段格式或长度无效")
    value = value.strip()
    if required and not value:
        raise ValueError("请填写必填内容")
    return value


def request_id(body):
    value = text(body.get("requestId", ""), 100, True)
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", value):
        raise ValueError("请求标识无效")
    return value


def digest(value):
    return hashlib.sha256(repo.encode(value).encode()).hexdigest()


def author(user):
    return {"id": user["id"], "name": user.get("displayName") or user.get("username", "")}


def audit(conn, user, action, feedback_id, before=None, after=None):
    write_audit_events(
        conn,
        [
            audit_event(
                user, f"feedback.{action}", "feedback", feedback_id, "帮助与反馈操作", [], now_iso(), before, after
            )
        ],
    )


def issue_url(row):
    if (
        CAGELEDGER_FEEDBACK_REPOSITORY_ID
        and row["issue_number"]
        and row["repository"] == repository_identity(CAGELEDGER_REPOSITORY_URL, CAGELEDGER_FEEDBACK_REPOSITORY_ID)
    ):
        try:
            repository_settings(CAGELEDGER_REPOSITORY_URL, CAGELEDGER_FEEDBACK_REPOSITORY_ID)
        except ValueError:
            return row["issue_url"]
        return f"{repository_identity(CAGELEDGER_REPOSITORY_URL)}/issues/{row['issue_number']}"
    return row["issue_url"]


def present(conn, row, user, metadata=None, *, summary=False):
    require_active(row)
    if metadata is None:
        state, error = repo.sync_state(conn, row["id"], bool(CAGELEDGER_GITEA_TOKEN))
        counts = conn.execute(
            "SELECT COUNT(*) total, COALESCE(MAX(actor_id=?),0) encountered FROM feedback_encounters WHERE feedback_id=?",
            (user["id"], row["id"]),
        ).fetchone()
    else:
        (state, error), counts = metadata
    return {
        "id": row["id"],
        "number": row["number"],
        "title": row["title"],
        "kind": row["kind"],
        "module": row["module"],
        "status": row["status"],
        "syncStatus": state,
        "createdBy": json.loads(row["author"]),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "version": row["version"],
        "source": row["source"],
        **(
            {}
            if summary
            else {
                "description": row["description"],
                "environment": {
                    key: value
                    for key, value in json.loads(row["environment"]).items()
                    if key not in {"diagnostics", "assistantContext"}
                },
                "importMetadata": json.loads(row["import_metadata"]),
            }
        ),
        "encounterCount": counts["total"],
        "encountered": bool(counts["encountered"]),
        "assignees": json.loads(row["assignees"]),
        "fixVersion": row["fix_version"],
        "lastSyncedAt": row["last_synced_at"],
        "issueNumber": row["issue_number"],
        "issueUrl": issue_url(row) if user.get("role") == "admin" else "",
        "syncError": error if user.get("role") == "admin" else "",
    }


def list_page(conn, user, params):
    page = repo.list_page(conn, user, params, bool(CAGELEDGER_GITEA_TOKEN))
    metadata = repo.page_metadata(conn, page["items"], user["id"], bool(CAGELEDGER_GITEA_TOKEN))
    return {
        **page,
        "items": [
            present(conn, row, user, metadata[row["id"]], summary=params.get("view") == "summary")
            for row in page["items"]
        ],
    }


def filter_options(conn, user, params):
    return repo.filter_options(conn, user, params, bool(CAGELEDGER_GITEA_TOKEN))


def attachment(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "mime": row["mime"],
        "size": row["size"],
        "url": "/api/feedback/attachments/" + row["id"],
    }


def comment(conn, row, attachments=None):
    if attachments is None:
        attachments = conn.execute(
            "SELECT * FROM feedback_attachments WHERE comment_id=? AND visible=1 ORDER BY rowid", (row["id"],)
        ).fetchall()
    return {
        "id": row["id"],
        "body": row["remote_body"] if row["remote_body"] is not None else row["body"],
        "author": json.loads(row["author"]),
        "source": row["source"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "attachments": [attachment(item) for item in attachments],
    }


def detail(conn, user, feedback_id):
    row = repo.get(conn, feedback_id)
    require_active(row)
    comments = conn.execute(
        "SELECT * FROM feedback_comments WHERE feedback_id=? AND visible=1 ORDER BY created_at,id", (feedback_id,)
    ).fetchall()
    attachments = conn.execute(
        "SELECT * FROM feedback_attachments WHERE feedback_id=? AND visible=1 ORDER BY rowid", (feedback_id,)
    ).fetchall()
    by_comment = {}
    for item in attachments:
        by_comment.setdefault(item["comment_id"], []).append(item)
    _queue_refresh_if_stale(conn, row)
    environment = json.loads(row["environment"])
    assistant_context = (
        environment.get("assistantContext") if row["actor_id"] == user["id"] or user.get("role") == "admin" else None
    )
    return {
        "item": present(conn, row, user),
        "comments": [comment(conn, item, by_comment.get(item["id"], [])) for item in comments],
        "attachments": [attachment(item) for item in by_comment.get(None, [])],
        "diagnostics": environment.get("diagnostics"),
        **({"assistantContext": assistant_context} if assistant_context else {}),
    }


def create(conn, user, body):
    identity = request_id(body)
    kind = body.get("kind")
    if kind not in KINDS:
        raise ValueError("请选择反馈类型")
    raw_environment = body.get("environment", {})
    if not isinstance(raw_environment, dict):
        raise ValueError("环境信息格式无效")
    environment = {key: text(raw_environment.get(key, ""), 500) for key in ("appVersion", "build", "page", "browser")}
    # Never persist URLs or their query strings from the client context.
    if any("://" in environment[key] or "?" in environment[key] for key in ("page", "browser")):
        raise ValueError("环境信息不能包含网址或查询参数")
    if "assistantRequestId" in raw_environment:
        reference = raw_environment["assistantRequestId"]
        if (
            environment["page"] != "assistant"
            or not isinstance(reference, str)
            or not re.fullmatch(r"[0-9a-f]{16}", reference)
        ):
            raise ValueError("助手查询编号无效")
        environment["assistantRequestId"] = reference
    assistant_context = body.get("assistantContext")
    if assistant_context is not None:
        assistant_context = text(
            assistant_context.strip() if isinstance(assistant_context, str) else assistant_context, 4000
        )
        if assistant_context and environment["page"] != "assistant":
            raise ValueError("仅助手页面反馈可附带助手上下文")
    diagnostics = validate_diagnostics(body.get("diagnostics"))
    if diagnostics is not None:
        environment["diagnostics"] = diagnostics
    content = {
        "title": text(body.get("title", ""), 200, True),
        "kind": kind,
        "module": text(body.get("module", ""), 100, True),
        "description": text(body.get("description", ""), 20000, True),
        "environment": environment,
    }
    stored_environment = {**environment, "assistantContext": assistant_context} if assistant_context else environment
    signature = digest({**content, "environment": stored_environment})
    conn.execute("BEGIN IMMEDIATE")
    existing = conn.execute(
        "SELECT * FROM feedback WHERE actor_id=? AND request_id=?", (user["id"], identity)
    ).fetchone()
    if existing:
        if existing["request_hash"] != signature:
            raise ValueError("同一请求标识不能用于不同反馈")
        return present(conn, existing, user)
    feedback_id, at = str(uuid4()), now_iso()
    conn.execute(
        """INSERT INTO feedback(id,actor_id,request_id,request_hash,title,kind,module,description,author,
           environment,created_at,updated_at,repository) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            feedback_id,
            user["id"],
            identity,
            signature,
            content["title"],
            kind,
            content["module"],
            content["description"],
            repo.encode(author(user)),
            repo.encode(stored_environment),
            at,
            at,
            repository_identity(CAGELEDGER_REPOSITORY_URL, CAGELEDGER_FEEDBACK_REPOSITORY_ID),
        ),
    )
    repo.enqueue(conn, feedback_id, "create")
    audit(conn, user, "created", feedback_id, after=content)
    return present(conn, repo.get(conn, feedback_id), user)


def require_active(row):
    if row["status"] == "deleted":
        raise LookupError("反馈已删除")


def supplement(conn, user, feedback_id, body):
    identity, message = request_id(body), text(body.get("body", ""), 20000, True)
    if message.startswith("【内部】"):
        raise ValueError("系统内补充公开展示，请勿使用内部评论标记")
    signature = digest(message)
    conn.execute("BEGIN IMMEDIATE")
    require_active(repo.get(conn, feedback_id))
    row = conn.execute(
        "SELECT * FROM feedback_comments WHERE feedback_id=? AND actor_id=? AND request_id=?",
        (feedback_id, user["id"], identity),
    ).fetchone()
    if row:
        if row["request_hash"] != signature:
            raise ValueError("同一请求标识不能用于不同补充")
        return comment(conn, row)
    comment_id, at = str(uuid4()), now_iso()
    conn.execute(
        """INSERT INTO feedback_comments(id,feedback_id,actor_id,request_id,request_hash,body,author,source,
           created_at,updated_at) VALUES(?,?,?,?,?,?,?,'local',?,?)""",
        (comment_id, feedback_id, user["id"], identity, signature, message, repo.encode(author(user)), at, at),
    )
    repo.enqueue(conn, feedback_id, "comment", comment_id)
    conn.execute("UPDATE feedback SET updated_at=?,version=version+1 WHERE id=?", (at, feedback_id))
    audit(conn, user, "supplemented", feedback_id, after={"commentId": comment_id, "body": message})
    return comment(conn, conn.execute("SELECT * FROM feedback_comments WHERE id=?", (comment_id,)).fetchone())


def encounter(conn, user, feedback_id, body):
    selected = body.get("encountered")
    if not isinstance(selected, bool):
        raise ValueError("遇到状态必须是布尔值")
    conn.execute("BEGIN IMMEDIATE")
    repo.get(conn, feedback_id)
    require_active(repo.get(conn, feedback_id))
    if selected:
        changed = conn.execute(
            "INSERT OR IGNORE INTO feedback_encounters VALUES(?,?,?)", (feedback_id, user["id"], now_iso())
        ).rowcount
    else:
        changed = conn.execute(
            "DELETE FROM feedback_encounters WHERE feedback_id=? AND actor_id=?", (feedback_id, user["id"])
        ).rowcount
    if changed:
        repo.enqueue(conn, feedback_id, "encounters")
        audit(conn, user, "encountered", feedback_id, after={"encountered": selected})
    return present(conn, repo.get(conn, feedback_id), user)


def queue_refresh(conn, feedback_id):
    row = repo.get(conn, feedback_id)
    require_active(row)
    return {"queued": _queue_refresh_if_stale(conn, row)}


def _queue_refresh_if_stale(conn, row):
    import time
    from datetime import datetime

    if not row["issue_number"]:
        return False
    try:
        at = datetime.fromisoformat(row["last_synced_at"]).timestamp()
    except ValueError:
        at = 0
    if (
        time.time() - at <= 60
        or conn.execute(
            "SELECT 1 FROM feedback_tasks WHERE kind='refresh' AND entity_id=? AND state!='done'", (row["id"],)
        ).fetchone()
    ):
        return False
    return repo.queue_refresh(conn, row["id"], row["last_synced_at"])


def retry(conn, user, feedback_id):
    from . import worker

    admin(user)
    conn.execute("BEGIN IMMEDIATE")
    require_active(repo.get(conn, feedback_id))
    conn.execute(
        "UPDATE feedback_tasks SET state='pending',due_at=0,error='' WHERE feedback_id=? AND state NOT IN ('done','working')",
        (feedback_id,),
    )
    audit(conn, user, "retry", feedback_id)
    queue_refresh(conn, feedback_id)
    worker.resume()
    return {"queued": True}


def integration(conn, user):
    from . import worker

    admin(user)
    pending = conn.execute("SELECT COUNT(*) FROM feedback_tasks WHERE state!='done'").fetchone()[0]
    errors = conn.execute("SELECT COUNT(*) FROM feedback_tasks WHERE error!=''").fetchone()[0]
    row = conn.execute("SELECT error FROM feedback_tasks WHERE error!='' ORDER BY id DESC LIMIT 1").fetchone()
    return {
        "configured": bool(CAGELEDGER_GITEA_TOKEN),
        "repository": CAGELEDGER_REPOSITORY_URL,
        "pending": pending,
        "errors": errors,
        "lastError": row[0] if row else "",
        **worker.health(),
    }
