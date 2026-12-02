"""Resolve room and displayed-row references inside the current account's read scope."""

import json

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
            hint["resultPage"] = {"dataset": json.loads(ref.request_json)["dataset"], "rows": len(ref.record_keys)}
            if "row" in record:
                hint["resultPage"]["selectedRow"] = _row(record["row"], ref)
    return hint


def _row(index, ref):
    if type(index) is not int or not 1 <= index <= len(ref.record_keys):
        raise QueryError("这条记录不在所选结果页，请重新选择。")
    return index


def record_answer(actor, record, plan, room_id, database_path):
    if not isinstance(plan, dict) or plan.keys() - {"row", "select"} or not plan.get("select") or not record:
        raise QueryError("请指出要追问的记录和要查看的信息。")
    with authorized_snapshot(actor, database_path=database_path) as (conn, check, access):
        ref = read_reference(record["token"], access)
        index = _row(plan.get("row", record.get("row")), ref)
        if "row" in record and record["row"] != index:
            raise QueryError("问题中的行号与所选记录不同，请重新选择。")
        name = json.loads(ref.request_json)["dataset"]
        filters = [
            {"field": field, "op": "isNull"} if value is None else {"field": field, "op": "eq", "value": value}
            for field, value in zip(DATASETS[name].key, ref.record_keys[index - 1], strict=True)
        ]
        request = {"dataset": name, "select": plan["select"], "filters": filters, "limit": 1}
        query = Query(in_room(request, room_id), visible_catalog(DATASETS, access))
        result = query.execute(conn, check, {})
        if not result["rows"]:
            return {"answer": "当前可查范围内已找不到这条记录，请刷新原查询。", "results": []}
        record_result(result, [ref.record_keys[index - 1]], access)
        return {"answer": f"所选结果页第 {index} 条记录", "results": [result]}
