"""Resolve unqualified per-entity record counts over authorized to-one relationships."""

import re

# Language aliases describe business objects. Catalog relations and display fields,
# including their availability, determine whether those objects can actually join.
_OBJECTS = {
    "rooms": ("饲养间", "饲养房", "房间"),
    "racks": ("笼架", "架子"),
    "slots": ("笼位",),
    "placement_tasks": ("进驻任务", "入房任务", "进房任务", "入驻任务"),
    "inspections": ("巡检记录", "巡查记录"),
    "inspection_findings": ("巡检异常", "异常记录"),
    "quantity_sheets": ("数量统计表", "数量表"),
    "intake_receipts": ("接收记录", "收货记录"),
    "intake_batches": ("预约批次",),
    "quarantine_batches": ("检疫批次",),
    "quarantine_tests": ("检测记录",),
    "quarantine_reports": ("检测报告", "检疫报告"),
    "feedback": ("反馈", "工单"),
    "feedback_comments": ("反馈评论", "评论"),
}

_COUNT = re.compile(r"(?:多少|几)(?:个|项|架|台|条|次|份|张|套|排|笔)?|数量|总数|个数|条数|台数|架数")
_GROUP = re.compile(r"分组|按|每(?:一)?(?:个|间|台|组|张)?|逐(?:个|间)?|各自|分别|各(?:个|间)?")
_LABEL = re.compile(r"(?:的)?(?:名称|名字|名(?!单))")
_NEUTRAL = re.compile(
    r"我(?:当前)?(?:可见|能看见|能看到|可以看到)|(?:当前)?可见范围|授权范围|可见|全部|所有|"
    r"列出|列一下|看一下|看看|帮我|请问|请|给我|比较|对比|显示|统计|汇总|查询|核对|计算|整理|"
    r"合计|总计|共计|一共|共有|有|下|在|里|中|的|把|将|目前|现在|当前|按|为|是|都|哪些|多少|"
    r"\s|[？?，,。：:]"
)


# Only conditions with an established stored meaning can be consumed by the fast path.
_STATUS = {
    "slots": ((r"可用|空闲|空(?=笼位)", "available", "eq", True),),
    "placement_tasks": (
        (r"待(?:分配或已预留|进驻|入驻|入房)", "status", "in", ["pending", "reserved"]),
        (r"已(?:经)?(?:进驻|入驻|入房)", "actualMoveInDate", "notNull", None),
    ),
    "inspection_findings": ((r"待复查|等复查", "status", "eq", "pending_recheck"),),
    "quarantine_batches": ((r"已(?:经)?整批完成", "completed", "eq", True),),
}


def _state_filters(source, words):
    conditions = []
    for pattern, field, op, value in _STATUS.get(source, ()):
        if re.search(pattern, words):
            words = re.sub(pattern, "", words)
            conditions.append({"field": field, "op": op, **({"value": value} if value is not None else {})})
    return words, conditions


def _synonyms(names):
    return re.compile("|".join(re.escape(name) for name in sorted(set(names), key=len, reverse=True)))


def grouped_object_count(question, catalog):
    if not _COUNT.search(question) or not _GROUP.search(question):
        return None
    visible = {item["id"]: item for item in catalog["datasets"]}
    plans = []
    for source, source_words in _OBJECTS.items():
        base = visible.get(source)
        subject = _synonyms(source_words)
        if not base or not subject.search(question):
            continue
        words, filters = _state_filters(source, question)
        words = subject.sub("", words)
        if len(filters) > 1:
            continue
        for link in base.get("relations", ()):
            target = link["dataset"]
            label = link.get("displayField")
            if not label or link["many"] or target not in visible or target not in _OBJECTS:
                continue
            dimension = _synonyms(_OBJECTS[target])
            if not dimension.search(words):
                continue
            named_dimension = re.compile(f"(?:{dimension.pattern}){_LABEL.pattern}")
            by_label = bool(named_dimension.search(words))
            remainder = dimension.sub("", named_dimension.sub("", words))
            rest = _COUNT.sub("", _GROUP.sub("", remainder))
            if _NEUTRAL.sub("", rest):
                continue  # The question includes a filter, a second measure or another target.
            groups = [label]
            if not by_label:
                # Two visible rooms/racks can have identical names. Per-entity counts
                # need the identity as well; "按名称" explicitly groups equal names.
                if "id" not in {field["key"] for field in visible[target]["fields"]}:
                    continue
                groups = [f"{link['key']}.id", label]
            plans.append(
                {
                    "queries": [
                        {
                            "dataset": source,
                            "groupBy": groups,
                            "metrics": [{"op": "count", "as": "records"}],
                            **({"filters": filters} if filters else {}),
                        }
                    ]
                }
            )
    return plans[0] if len(plans) == 1 else None
