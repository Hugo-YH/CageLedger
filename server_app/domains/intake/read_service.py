"""Bounded, authorized intake detail reads shared by edit and batch-print clients."""

import json

from server_app.domains.intake.arrival_rounds import current_issue, tracks_arrivals
from server_app.domains.intake.reporting import project_batches
from server_app.domains.intake.repository import get_batch_payload
from server_app.shared.concurrency import StaleWriteError

PRINT_FIELDS = (
    "id",
    "updatedAt",
    "intakePurpose",
    "status",
    "finalCardCount",
    "pi",
    "owner",
    "batchNo",
    "iacuc",
    "supplier",
    "strainStandard",
    "strainRaw",
    "specification",
    "intakeDate",
    "endDate",
    "roomName",
    "quantity",
)
PRINT_CARD_FIELDS = ("id", "qrId", "suggestedQuantity")
STATISTICS_FIELDS = (
    "batchNo",
    "iacuc",
    "intakeDate",
    "roomName",
    "intakePurpose",
    "quantity",
    "finalCardCount",
    "strainStandard",
    "strainRaw",
    "updatedAt",
)


def print_projection(item):
    result = {key: item[key] for key in PRINT_FIELDS if key in item}
    cards = item.get("cards", [])
    if tracks_arrivals(item):
        if item.get("status") == "received":
            raise ValueError("该预约已经全部接收，没有剩余笼卡")
        cards = current_issue(item)
        result.update(quantity=item["remainingQuantity"], finalCardCount=len(cards))
    result["cards"] = [{key: card[key] for key in PRINT_CARD_FIELDS if key in card} for card in cards]
    return result


def read_batch(conn, actor, identity):
    if not actor or not actor.get("id"):
        raise PermissionError("请先登录")
    # Intake read access is shared by signed-in roles, like the legacy state projection.
    item = get_batch_payload(conn, identity)
    if not item:
        raise LookupError("记录不存在")
    return item


def print_data(conn, actor, body):
    if not actor or not actor.get("id"):
        raise PermissionError("请先登录")
    ids = body.get("ids") if isinstance(body, dict) else None
    if (
        not isinstance(ids, list)
        or not ids
        or len(ids) > 200
        or any(not isinstance(i, str) or not i or len(i) > 200 for i in ids)
        or len(set(ids)) != len(ids)
    ):
        raise ValueError("请提供1至200个不重复的批次编号")
    rows = conn.execute(
        f"SELECT id,payload FROM intake_batches WHERE id IN ({','.join('?' for _ in ids)})", ids
    ).fetchall()
    items = {row["id"]: json.loads(row["payload"]) for row in rows}
    if len(items) != len(ids):
        raise LookupError("部分批次已不存在，请刷新列表后重试")
    versions = body.get("expectedVersions")
    if versions is not None:
        if (
            not isinstance(versions, dict)
            or set(versions) != set(ids)
            or any(not isinstance(v, str) for v in versions.values())
        ):
            raise ValueError("请提供所选批次的版本")
        if any(str(items[i].get("updatedAt") or "") != versions[i] for i in ids):
            raise StaleWriteError("所选批次已更新，请刷新列表后重新核对打印内容")
    return {"items": [print_projection(items[i]) for i in ids]}


def statistics_data(conn, actor, body):
    if not actor or not actor.get("id"):
        raise PermissionError("请先登录")
    ids = body.get("ids") if isinstance(body, dict) else None
    if (
        not isinstance(ids, list)
        or not ids
        or any(not isinstance(identity, str) or not identity or len(identity) > 200 for identity in ids)
        or len(set(ids)) != len(ids)
    ):
        raise ValueError("请提供不重复的批次编号")
    versions = body.get("expectedVersions")
    if (
        not isinstance(versions, dict)
        or set(versions) != set(ids)
        or any(not isinstance(version, str) for version in versions.values())
    ):
        raise ValueError("请提供所选批次的版本")

    fields = ",".join(f"'$.{field}'" for field in STATISTICS_FIELDS)
    rows = conn.execute(
        f"""SELECT b.id, json_extract(b.payload, {fields}) AS values_json
        FROM json_each(?) selected JOIN intake_batches b ON b.id=selected.value
        ORDER BY selected.key""",
        (json.dumps(ids),),
    ).fetchall()
    if len(rows) != len(ids):
        raise LookupError("部分批次已不存在，请刷新列表后重试")
    items = [
        {"id": row["id"], **dict(zip(STATISTICS_FIELDS, json.loads(row["values_json"]), strict=True))} for row in rows
    ]
    if any(str(item["updatedAt"] or "") != versions[item["id"]] for item in items):
        raise StaleWriteError("所选批次已更新，请刷新列表后重新勾选统计")
    return {
        "items": [
            {
                "id": item["id"],
                "batchNo": item["batchNo"] or "",
                "intakeDate": item["intakeDate"] or "",
                "roomName": item["roomName"] or "",
                "intakePurpose": "direct_sampling" if item["intakePurpose"] == "direct_sampling" else "housing",
                "quantity": item["quantity"],
                "finalCardCount": item["finalCardCount"],
                "reporting": item["reporting"],
            }
            for item in project_batches(conn, items)
        ]
    }
