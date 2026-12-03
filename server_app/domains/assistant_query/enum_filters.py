"""Resolve display labels only for catalog fields with an established business vocabulary."""

import re

from server_app.domains.billing.monthly_summary import FACILITY_LABELS
from server_app.domains.data_quality.read_service import CODE_LABELS, ENTITY_LABELS, STATUS_LABELS
from server_app.domains.system_features.service import MODULES

from .catalog import DATASETS
from .model import QueryError

_INSPECTION_MODULES = {
    "basicAssessment": "基础评估",
    "advancedAssessment": "进阶评估",
    "abnormalAnimalAssessment": "异常动物（小鼠）评估",
}
_ENUMS = {
    ("system_features", "id"): MODULES,
    ("system_users", "role"): {"admin": "系统管理员", "room_admin": "房间管理员"},
    ("feedback", "kind"): {"bug": "故障", "suggestion": "功能建议", "question": "使用疑问"},
    ("feedback", "status"): {
        "pending": "待处理",
        "in_progress": "处理中",
        "verification": "待验证",
        "resolved": "已解决",
        "closed": "已关闭",
        "conflict": "状态待确认",
    },
    ("data_quality_issues", "status"): STATUS_LABELS,
    ("inspection_answers", "module"): _INSPECTION_MODULES,
    ("inspection_findings", "module"): _INSPECTION_MODULES,
    ("inspection_catalog_nodes", "module"): _INSPECTION_MODULES,
    ("inspection_findings", "status"): {
        "pending": "待处理",
        "in_progress": "处理中",
        "pending_recheck": "待复查",
        "resolved": "已结案",
    },
    ("inspections", "status"): {"draft": "草稿", "submitted": "已提交"},
    ("occupancies", "status"): {"active": "在用", "reserved": "预留", "ended": "已结束"},
    ("placement_tasks", "status"): {
        "pending": "待分配",
        "reserved": "已预留",
        "active": "已进驻",
        "cancelled": "已取消",
    },
    ("intake_batches", "status"): {
        "draft": "草稿",
        "pending_print": "未打印",
        "pending_receipt": "待接收",
        "printed": "已打印",
        "received": "已接收",
    },
    ("receptions", "registrationStatus"): {
        "confirmed": "来源版本已确认",
        "stale": "来源版本已更新",
        "unconfirmed": "尚未确认",
    },
    ("legacy_reimbursement_claims", "status"): {
        "pending_submission": "待提交",
        "reimbursing": "报销中",
        "completed": "已完成",
        "void": "已作废",
    },
    ("legacy_reimbursement_allocations", "status"): {"draft": "草稿", "confirmed": "已确认", "reversed": "已撤销"},
}
_ALIASES = {
    ("feedback", "kind"): {
        "故障报告": "bug",
        "错误报告": "bug",
        "建议": "suggestion",
        "疑问": "question",
        "使用咨询": "question",
    },
    ("inspection_findings", "status"): {"已关闭": "resolved", "等待复查": "pending_recheck"},
    ("placement_tasks", "status"): {"已入驻": "active"},
    ("receptions", "registrationStatus"): {"已确认": "confirmed", "已过期": "stale", "未确认": "unconfirmed"},
}
# Historical quality scans also support rule and entity identifiers introduced by later versions.
_OPEN_CODES = {("data_quality_issues", "code"): CODE_LABELS, ("data_quality_issues", "entityType"): ENTITY_LABELS}
_OPEN_MODULES = {**MODULES, "assistant": "CageLedger 助手"}
_MODULE_ALIASES = {label.removesuffix("管理"): code for code, label in MODULES.items()}
_MODULE_ALIASES.update({"AI助手": "assistant", "AI 助手": "assistant", "助手": "assistant"})
# Registration is an event; counting registered records does not select a workflow status.
_TOTAL_TOPICS = {"feedback": "反馈|工单", "inspection_findings": "巡检异常|异常发现", "inspections": "巡检"}
_REGISTERED = re.compile(r"登记|录入|留档|收录|记了|记录了|收到了?")
_COUNT = re.compile(r"多少|几条|几次|条数|数量|总数|多少次")
# Prove a broad count by consuming the whole utterance. Unknown qualifiers, negations,
# quoted literal codes and context references keep the proposed status in place.
_COUNT_WORDS = re.compile(
    r"请帮我|麻烦看看|帮我|请问|查一下|看一下|统计一下|统计|查下|看看|站内|全站|系统里|这边|"
    r"目前|现在|截至今天|截至今日|(?:这|本|上|下)(?:个)?(?:月|周|季度|年)|今天|昨天|今年|去年|"
    r"近[一二三四五六七八九十0-9]+(?:天|个月|周)|[0-9]{4}[-年][0-9]{1,2}(?:[-月][0-9]{1,2}日?)?月?|"
    r"模块|类别|类型|全部|所有|各类|一共有|一共|总共|总计|共有|多少|几条|几次|条数|数量|总数|"
    r"登记|录入|留档|收录|记录了|记了|收到|信息|记录|条|次|项|笔|份|有|了|的|里|呢|吗|[？?。，,、\s]"
)
_FEEDBACK_MODULE = ("feedback", "module")


_QUOTES = re.compile(r'「([^」\n]{1,100})」|“([^”\n]{1,100})”|"([^"\n]{1,100})"|‘([^’\n]{1,100})’')


_CODE_FIELD = r"(?:模块\s*(?:标识符?|代码|编码|代号|ID|code|key)|(?<![A-Za-z0-9_])module[\s_-]+(?:ID|code|key))"
_CODE_OPERATOR = r"\s*(?:(?:完全等于|精确匹配|等于|为|是|=|[：:])\s*)?"
_CODE_VALUE = re.compile(
    _CODE_FIELD + _CODE_OPERATOR + r"([A-Za-z0-9_](?:[A-Za-z0-9_./-]{0,78}[A-Za-z0-9_])?)(?![A-Za-z0-9_/-])", re.I
)


def module_code_match(question):
    """An explicit module ID or code is a literal, including an unknown historical code."""
    matches = list(_CODE_VALUE.finditer(question))
    return matches[0] if len(matches) == 1 else None


def module_literal(question):
    """A named code or a quoted field choice specifies the exact stored value."""
    if code := module_code_match(question):
        return code[1]
    hits = list(_QUOTES.finditer(question))
    if len(hits) != 1:
        return None
    match = hits[0]
    before, after = question[: match.start()], question[match.end() :]
    if (
        re.search(r"模块(?:名(?:称)?)?(?:完全|严格|精确)?(?:等于|匹配|为|叫|是)?\s*[:：]?\s*$", before)
        or re.search(_CODE_FIELD + _CODE_OPERATOR + "$", before, re.I)
        or re.match(r"\s*(?:这个|的)?模块", after)
        or re.fullmatch(r"(?:那|那么)?(?:只看|只查|换成|选|按|用)?\s*", before)
        and re.fullmatch(r"\s*(?:的|呢|吧)?[？?。！!]*", after)
    ):
        return next(v for v in match.groups() if v is not None)
    return None


def feedback_calendar_text(question):
    """Protect an exact feedback-module literal, preserving all dates outside it."""
    if not module_literal(question):
        return question
    if code := module_code_match(question):
        # Ignore the characters that are part of the ID, while leaving
        # explicit dates on either side available to calendar grounding.
        if re.search(r"反馈|工单", question) or not question[code.end() :].strip(" 的呢吗？?。"):
            return question[: code.start(1)] + " " * len(code[1]) + question[code.end(1) :]
    prompt = _QUOTES.sub("", question)
    if not re.search(r"反馈|工单", prompt) and not re.fullmatch(
        r"\s*(?:那(?:么)?|只看|只查|请查)?模块名(?:称)?(?:完全|严格|精确)等于\s*[？?。]?\s*", prompt
    ):
        return question
    return _QUOTES.sub(lambda m: " " * len(m[0]), question)


def registered_feedback_module(value):
    return _resolve(_FEEDBACK_MODULE, value, _OPEN_MODULES) or _MODULE_ALIASES.get(value)


def feedback_choices():
    """Return unambiguous spoken labels and codes for narrowing feedback records."""
    terms = {}
    for field, choices in (
        ("kind", _ENUMS[("feedback", "kind")]),
        ("status", _ENUMS[("feedback", "status")]),
        ("module", _OPEN_MODULES),
    ):
        aliases = _MODULE_ALIASES if field == "module" else _ALIASES.get(("feedback", field), {})
        for code, label in choices.items():
            terms.update({code.casefold(): (field, code), label.casefold(): (field, code)})
        terms.update({label.casefold(): (field, code) for label, code in aliases.items()})
    return terms


def metadata(dataset, key):
    if values := _ENUMS.get((dataset, key)):
        return {"enumValues": values}
    if known := _OPEN_CODES.get((dataset, key)):
        return {"knownValues": known}
    if (dataset, key) == _FEEDBACK_MODULE:
        return {"knownModules": _OPEN_MODULES}  # The feedback form also accepts arbitrary module names.
    return {}


def _origin(dataset, path):
    *relations, field = path.split(".")
    for relation in relations:
        dataset = DATASETS[dataset].relations[relation].dataset
    return dataset, field


def display_value(dataset, path, value):
    key = _origin(dataset, path)
    if key == _FEEDBACK_MODULE:
        return _OPEN_MODULES.get(value) or (
            _OPEN_MODULES[_MODULE_ALIASES[value]] if value in _MODULE_ALIASES else value
        )
    return (_ENUMS.get(key) or _OPEN_CODES.get(key, {})).get(value)


def _resolve(key, value, choices):
    if not isinstance(value, str):
        raise QueryError("请使用所选字段的业务选项")
    for code, label in choices.items():
        if value.casefold() == code.casefold() or value == label:
            return code
    return _ALIASES.get(key, {}).get(value)


def _canonical_filter(dataset, condition, question):
    key = _origin(dataset, condition["field"])
    op = condition["op"]
    values = condition.get("value") if op == "in" else [condition.get("value")]
    if op in {"notNull", "isNull"}:
        return [condition]
    if key == _FEEDBACK_MODULE and (
        op in {"eq", "in", "ne"} or op == "contains" and not re.search(r"包含|含有|含字", question)
    ):
        # Historical entries may store the navigation key, current entries often store the page label.
        if op == "eq" and len(values) == 1 and module_literal(question) == values[0]:
            return [condition]
        names = []
        for value in values:
            if code := registered_feedback_module(value):
                names.extend([code, _OPEN_MODULES[code], *(label for label, c in _MODULE_ALIASES.items() if c == code)])
            else:
                names.append(value)
        names = list(dict.fromkeys(names))
        if op == "ne":
            return [{**condition, "value": name} for name in names]
        if len(names) > 1:
            return [{**condition, "op": "in", "value": names}]
        if op == "contains":
            return [{**condition, "op": "eq"}]
        return [condition]
    choices = _ENUMS.get(key)
    if not choices:
        if key in _OPEN_CODES and op in {"eq", "in", "ne"}:
            known = _OPEN_CODES[key]
            by_label = {label: code for code, label in known.items()}
            canonical = [by_label.get(value, value) for value in values]
            return [{**condition, "value": canonical if op == "in" else canonical[0]}]
        if key[1] == "facility" and op in {"eq", "in", "ne"}:
            canonical = [_resolve(key, v.removesuffix("设施"), FACILITY_LABELS) or v for v in values]
            return [{**condition, "value": canonical if op == "in" else canonical[0]}]
        return [condition]
    if op not in {"eq", "in", "ne", "contains"}:
        raise QueryError("业务选项只支持按选项匹配")
    codes = [_resolve(key, v, choices) for v in values]
    if not all(codes):
        raise QueryError(f"请核对{DATASETS[key[0]].fields[key[1]].label}，可选值为{'、'.join(choices.values())}")
    return [{**condition, "op": "eq" if op == "contains" else op, "value": codes if op == "in" else codes[0]}]


def _registration_total(question, request):
    dataset = request["dataset"]
    topic = _TOTAL_TOPICS.get(dataset)
    if not (topic and re.search(topic, question) and _REGISTERED.search(question) and _COUNT.search(question)):
        return False
    remaining = re.sub(topic, "", question)
    if dataset == "feedback":
        names = {
            *_OPEN_MODULES.values(),
            *_MODULE_ALIASES,
            *_ENUMS[("feedback", "kind")].values(),
            *_ALIASES[("feedback", "kind")],
        }
        for name in sorted(names, key=len, reverse=True):
            remaining = remaining.replace(name, "")
    return not _COUNT_WORDS.sub("", remaining)


def normalize_enum_filters(question, request, *, inherited):
    """Called only after structural query validation. The raw read-only DSL keeps its original semantics."""
    dataset = request["dataset"]
    broad = not inherited and _registration_total(question, request)
    transformed = dict(request)
    if "filters" in request:
        filters = []
        for f in request["filters"]:
            canonical = _canonical_filter(dataset, f, question)
            if broad and f["field"] == "status" and f["op"] in {"eq", "in"}:
                continue
            filters.extend(canonical)
        transformed["filters"] = filters
    if "whereRelated" in request:
        related = []
        for entry in request["whereRelated"]:
            child = DATASETS[dataset].relations[entry["relation"]].dataset
            filters = [c for f in entry.get("filters", ()) for c in _canonical_filter(child, f, question)]
            related.append({**entry, "filters": filters})
        transformed["whereRelated"] = related
    return transformed
