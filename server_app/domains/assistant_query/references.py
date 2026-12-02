"""Resolve room and displayed-row references inside the current account's read scope."""

import json

from .animal_ledger import selected_sheet_balance
from .model import QueryError
from .paging import read_reference
from .query import DATASETS, Query, authorized_snapshot, in_room, record_result
from .read_catalog import visible_catalog


def read_focus(actor, room_id, record, database_path):
    hint = {}
    with authorized_snapshot(actor, database_path=database_path) as (conn, check, access):
        catalog = visible_catalog(DATASETS, access)
        if room_id is not None:
            if not isinstance(room_id, str) or not room_id or len(room_id) > 128:
                raise QueryError("饲养间标识无效")
            rooms = Query(in_room({"dataset": "rooms", "limit": 1}, room_id), catalog).execute(conn, check, {})
            if not rooms["rows"]:
                raise QueryError("所选饲养间不可用，请移除或重新选择饲养间。")
            hint["currentRoom"] = True
        if record is not None:
            if not isinstance(record, dict) or record.keys() - {"token", "row"}:
                raise QueryError("查询记录引用无效")
            ref = read_reference(record.get("token"), access)
            if not ref.record_keys:
                raise QueryError("这组结果不含可追问的明细")
            request = json.loads(ref.request_json)
            hint["resultPage"] = {"dataset": request["dataset"], "rows": len(ref.record_keys)}
            if "balancePeriod" in request:
                hint["resultPage"]["ledgerBalances"] = True
            if "row" in record:
                hint["resultPage"]["selectedRow"] = _row(record["row"], ref)
    return hint


def _row(index, ref):
    if type(index) is not int or not 1 <= index <= len(ref.record_keys):
        raise QueryError("这条记录不在所选结果页，请重新选择。")
    return index


def record_answer(actor, record, plan, room_id, database_path):
    if not isinstance(plan, dict) or not record:
        raise QueryError("请指出要追问的记录和要查看的信息。")
    fields = plan.keys() - {"row"}
    balance = fields == {"countMetric"} and plan["countMetric"] in ("cages", "animals")
    if not balance and (fields != {"select"} or not plan["select"]):
        raise QueryError("请指出要追问的记录和要查看的信息。")
    with authorized_snapshot(actor, database_path=database_path) as (conn, check, access):
        ref = read_reference(record["token"], access)
        index = _row(plan.get("row", record.get("row")), ref)
        if "row" in record and record["row"] != index:
            raise QueryError("问题中的行号与所选记录不同，请重新选择。")
        original = json.loads(ref.request_json)
        name = original["dataset"]
        if balance and (name != "quantity_sheets" or "balancePeriod" not in original):
            raise QueryError("请选择数量统计表结余明细中的一张表。")
        filters = [
            {"field": field, "op": "isNull"} if value is None else {"field": field, "op": "eq", "value": value}
            for field, value in zip(DATASETS[name].key, ref.record_keys[index - 1], strict=True)
        ]
        request = {"dataset": name, "select": ["id"] if balance else plan["select"], "filters": filters, "limit": 1}
        query = Query(in_room(request, room_id), visible_catalog(DATASETS, access))
        result = query.execute(conn, check, {})
        if not result["rows"]:
            return {"answer": "当前可查范围内已找不到这条记录，请刷新原查询。", "results": []}
        period = original.get("balancePeriod")
        if balance:
            row = selected_sheet_balance(conn, result["rows"][0]["id"], period, check)
            if row is None:
                return {"answer": "这张统计表的月份已变更，请重新查询。", "results": []}
            key, unit = ("recordedCages", "笼") if plan["countMetric"] == "cages" else ("recordedAnimals", "只")
            count = row[key]
            amount = f"已登记 {count} {unit}" if count is not None else f"{unit}数待核对"
            answer = f"截至 {period['asOf']}，所选统计表（{row['iacuc']} · {period['month']}）{amount}。"
            if row["note"]:
                answer += row["note"] + "。"
            return {"answer": answer, "results": []}
        record_result(result, [ref.record_keys[index - 1]], access, balance_period=period)
        return {"answer": f"所选结果页第 {index} 条记录", "results": [result]}
