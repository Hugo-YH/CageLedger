"""Give a retry the failed query's schema and an actionable, value-free diagnosis."""

from .answer_shape import PlanMismatch
from .query import METRICS

# Only repeat compiler diagnostics with fixed wording. Other errors may contain
# a local label, user input or an internal identifier.
_DIAGNOSTICS = frozenset(
    (
        "查询尚未覆盖提问中的全部日期范围",
        "房间筛选与已确认的房间范围冲突",
        "实际接收期间须按逐次接收的实际到货日期核对",
        "查询使用的日期与提问所指业务事件不同",
        "日期条件无法唯一对应所问的业务期间",
        "请在查询中选择能核对所问期间的业务日期字段",
        "日期筛选与已确认的业务日历范围不一致",
        "月份汇总无法核对这段日期，请使用逐日明细",
        "月份汇总无法按单日界线筛选，请使用逐日明细",
        "查询字段未登记",
        "查询关联未登记",
        "一对多关联可用于筛选，查询明细时请从关联数据集发起",
        "汇总查询使用分组和统计指标指定输出字段",
        "汇总查询只能按结果列排序",
        "字段不支持该筛选运算",
        "字段不支持该统计运算",
        "统计指标或列名称无效",
    )
)


class QueryRepair(Exception):
    def __init__(self, code, plan=None):
        self.code, self.plan = code, plan


def _items(query, key):
    items = query.get(key)
    return items[:16] if isinstance(items, list) else []


def repair_context(hint, error, plan, catalog):
    context = {**hint, "repairReason": error.code}
    cause = str(error.__cause__)
    if isinstance(error, PlanMismatch):
        context["repairAdvice"] = str(error)
    elif cause in _DIAGNOSTICS:
        context["repairAdvice"] = cause
    if isinstance(plan, dict) and error.code == "scope" and isinstance(intent := plan.get("intent"), dict):
        if intent.get("kind") in ("record_chain", "period_comparison"):
            context["rejectedIntent"] = intent["kind"]
            context["repairAdvice"] = (
                "站内流程未能确认该意图的对象、期间或筛选。请核对用户明确给出的条件。"
                "若相同流程无法表达，改用目录中的 queries 和 answerShape，保留每个筛选并指明所问字段。"
            )
    schemas = {s["id"]: s for s in catalog["datasets"]}
    rejected = []
    for query in _items(plan if isinstance(plan, dict) else {}, "queries")[:4]:
        if (
            not isinstance(query, dict)
            or not isinstance(dataset := query.get("dataset"), str)
            or dataset not in schemas
        ):
            continue
        schema = schemas[dataset]
        fields = {f["key"] for f in schema["fields"]}
        for link in schema["relations"]:
            if not link["many"] and (target := schemas.get(link["dataset"])):
                fields.update(f"{link['key']}.{f['key']}" for f in target["fields"])
        shape = {"dataset": dataset}
        for key in ("select", "groupBy", "filters", "metrics"):
            columns = []
            for item in _items(query, key):
                field = item.get("field") if isinstance(item, dict) else item
                known = isinstance(field, str) and field in fields
                if key == "metrics" and isinstance(item, dict):
                    op = item.get("op")
                    if isinstance(op, str) and op in METRICS:
                        columns.append({"op": op, **({"field": field} if known else {})})
                elif known:
                    columns.append(field)
            if columns:
                shape[key] = columns
        rejected.append(shape)
    if rejected:
        context["rejectedQuerySchema"] = rejected
    return context
