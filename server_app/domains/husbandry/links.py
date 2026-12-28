"""Purchase allocation and isolation dispositions share the quantity write transaction."""

from collections import Counter

from server_app.domains.administration import audit_event, write_audit_events
from server_app.domains.reception.dates import valid_date
from server_app.shared import clean_text, new_id, now_iso
from server_app.shared.concurrency import StaleWriteError, begin_write, require_exact_version
from server_app.shared.quantity_balances import movement_field, row_count

from . import repository as repo
from .arrivals import arrivals, norm, today
from .ledger import fill_single_housing_cages, review


def _purchases(conn, sheet, raw, as_of):
    links = {}
    for entry in raw["rows"]:
        if entry.get("purchase"):
            if not row_count(entry.get("addedCount")):
                raise ValueError("请填写实际购入只数或取消关联")
            links[clean_text(entry.get("id"))] = entry["purchase"]
    if not links:
        return
    if movement_field(sheet) != "animalCount" or len({r["id"] for r in sheet["rows"]}) != len(sheet["rows"]):
        raise ValueError("关联购入需要开启动物数量并使用独立明细行")
    sources = {s["sourceId"]: s for s in arrivals(conn, as_of, iacuc=norm(sheet["iacuc"]), exclude=sheet["id"])}
    used = Counter()
    for row in sheet["rows"]:
        link = links.pop(row["id"], None)
        if not link:
            continue
        if not isinstance(link, dict):
            raise ValueError("购入批次无效")
        sid = clean_text(link.get("sourceId"))
        source = sources.get(sid)
        if (
            not source
            or not source["roomId"]
            or not source["expectedDate"]
            or sheet["roomId"] != source["roomId"]
            or source["ambiguous"]
        ):
            raise StaleWriteError("接收批次或房间归属已变更，请重新选择购入来源")
        require_exact_version(source["version"], link.get("version"), "接收信息已更新，请重新选择购入来源")
        if not source["receiptDate"] or not source["receiptDate"] <= row["date"] <= as_of:
            raise ValueError("购入日须在接收日和今天之间")
        qty = row_count(row["addedCount"])
        if row["addedType"] != "购入" or not qty or row.get("transferSourceSheetId") or row.get("transferInFromIacuc"):
            raise ValueError("请填写实际购入只数或取消关联")
        used[sid] += qty
        if source["remaining"] is None or used[sid] > source["remaining"]:
            raise StaleWriteError("购入只数超过批次可分配量，请核对接收登记和其他数量表")
        row["purchase"] = {
            k: source[k]
            for k in (
                "sourceId",
                "batchId",
                "batchNo",
                "version",
                "receiptDate",
                "expectedDate",
                "quantity",
                "verified",
            )
        }
    if links:
        raise ValueError("购入明细行标识无效")


def prepare(conn, sheet, payload, room, actor, now, previous=None, *, preview=False):
    raw = payload.get("sheet", payload)
    request = raw.get("husbandry", {})
    if not isinstance(request, dict):
        raise ValueError("请核对月末确认信息")
    old = previous or {}
    if old.get("husbandry") and not preview:
        require_exact_version(old["updatedAt"], payload.get("expectedUpdatedAt"), "数量统计表已更新，请重新打开")
    if any(r.get("purchase") for r in old.get("rows", [])) and "husbandry" not in raw:
        raise StaleWriteError("请刷新页面后再修改已关联接收批次的统计表")
    if old and movement_field(old) != movement_field(sheet):
        before = {r["id"] for r in old["rows"] if r.get("addedCount") or r.get("removedCount")}
        if any(r["id"] in before and (r.get("addedCount") or r.get("removedCount")) for r in sheet["rows"]):
            raise ValueError("计数单位不同，切换计数单位前请清除原单位增减行，避免把笼数与只数混用")
    as_of = today()
    if any(r.get("purchase") for r in raw.get("rows", [])):
        _purchases(conn, sheet, raw, as_of)
    fill_single_housing_cages(sheet, room)
    summary = review(sheet, room, as_of)
    if preview:
        return summary
    if "husbandry" not in raw and not old.get("husbandry") and not any(r.get("purchase") for r in sheet["rows"]):
        return None
    ignored = request.get("ignoredPurchases", [])
    if not isinstance(ignored, list) or not all(isinstance(k, str) and len(k) == 64 for k in ignored):
        raise ValueError("忽略批次无效")
    confirmed = request.get("confirm") is True
    if confirmed:
        require_exact_version(summary["token"], request.get("token"), "结余已变化，请重新核对后确认")
        if not summary["canConfirm"]:
            raise ValueError("请在月末核对只数后确认")
    sheet["husbandry"] = {
        "ignoredPurchases": sorted(set(ignored)),
        "at": now,
        "actorId": actor["id"],
        "actor": actor.get("displayName", ""),
        "status": "confirmed" if confirmed else ("pending" if summary["monthEnd"] else "current"),
        "animals": summary["animals"],
        "cages": summary["cages"],
        "theoretical": summary["theoretical"],
    }
    return summary


def isolation(conn, body, actor):
    begin_write(conn)
    as_of = today()
    source = next((s for s in arrivals(conn, as_of) if s["sourceId"] == body.get("sourceId")), None)
    if not source or not source["canReview"]:
        raise StaleWriteError("没有可核对的隔离差额，请刷新报表")
    require_exact_version(source["revision"], body.get("revision"), "隔离记录已变化，请刷新报表")
    kind = body.get("kind")
    qty = row_count(body.get("quantity"))
    day = valid_date(body.get("date"))
    notes = clean_text(body.get("notes"))
    last = max([source["receiptDate"], *(r["date"] for r in source["movements"])])
    if not last <= day <= as_of:
        raise ValueError(f"日期须在 {last} 和今天之间")
    if kind not in ("死亡", "退回", "取材", "继续隔离", "其他") or (kind == "其他" and not notes):
        raise ValueError("请选择隔离去向，其他去向请填写说明")
    if not qty or qty > source["remaining"] or (kind == "继续隔离" and qty != source["remaining"]):
        raise ValueError("请核对剩余只数，继续隔离需确认全部余量")
    event = {
        "id": new_id("isolation"),
        "date": day,
        "quantity": qty,
        "kind": kind,
        "notes": notes,
        "actorId": actor["id"],
        "sourceId": source["sourceId"],
        "batchId": source["batchId"],
        "version": source["version"],
        "at": now_iso(),
    }
    repo.record_event(conn, event)
    write_audit_events(
        conn,
        [
            audit_event(
                actor,
                "husbandry.isolation",
                "intake_batch",
                source["batchId"],
                f"{actor['displayName']} 核对 {source['batchNo']} 隔离兔，{kind} {qty} 只",
                [],
                event["at"],
                None,
                event,
            )
        ],
    )
    return {"id": event["id"]}
