"""Versioned, synthetic query examples for nearby administrative intents."""

import unicodedata
from dataclasses import dataclass

EXAMPLE_VERSION = 1
MAX_EXAMPLES = 3


@dataclass(frozen=True)
class PlannerExample:
    question: str
    phrases: tuple[str, ...]
    basis: str
    query: dict
    related: tuple[str, ...] = ()


ADMIN_EXAMPLES = (
    PlannerExample(
        "各模块收到了多少条站内反馈？",
        ("反馈", "用户意见", "反馈单", "报错工单", "站内吐槽"),
        "一条反馈计一次，按登记模块分组；评论和同样遇到的登记另查。",
        {"dataset": "feedback", "groupBy": ["module"], "metrics": [{"op": "count", "as": "records"}]},
    ),
    PlannerExample(
        "有人留过言的反馈有多少条？",
        ("有留言的反馈", "有人留过言", "有回复的工单", "有评论的反馈", "被评论过", "回过帖的"),
        "从反馈数记录，用评论关联判断是否存在可见评论；一条反馈有几条评论都只算一次。",
        {
            "dataset": "feedback",
            "whereRelated": [{"relation": "comments"}],
            "metrics": [{"op": "count", "as": "records"}],
        },
        ("feedback_comments",),
    ),
    PlannerExample(
        "站内第 42 号反馈有多少条留言？",
        ("评论", "留言", "回帖", "跟帖", "回复了几条", "回复数"),
        "每条可见评论计一次。编号是关联反馈的站内编号；评论正文未列入查询目录。",
        {
            "dataset": "feedback_comments",
            "filters": [{"field": "feedback.number", "op": "eq", "value": 42}],
            "metrics": [{"op": "count", "as": "comments"}],
        },
        ("feedback",),
    ),
    PlannerExample(
        "站内第 42 号反馈有多少人点了「我也遇到」？",
        ("也遇到", "碰到同样", "碰上同样", "遇到人数", "遇到过", "受影响账号", "受影响的账号", "同样问题"),
        "读对应反馈的登记人数。每条反馈内按账号去重；目录不提供登记人员名单或跨反馈去重人数。",
        {
            "dataset": "feedback_encounters",
            "filters": [{"field": "feedback.number", "op": "eq", "value": 42}],
            "select": ["count"],
        },
        ("feedback",),
    ),
    PlannerExample(
        "列出被停用的站内账号姓名。",
        ("账号", "帐号", "账户", "号被停", "禁用", "停用了", "哪些停用", "关停"),
        "按当前是否启用的布尔值筛选，显示姓名取 displayName；账号状态不能证明使用或登录情况。",
        {
            "dataset": "system_users",
            "filters": [{"field": "active", "op": "eq", "value": False}],
            "select": ["displayName"],
        },
    ),
    PlannerExample(
        "现在启用的系统管理员账号有几个？",
        ("系统管理员", "管理员账号", "站内账号", "账号启用", "号还开着", "能登录的账号", "启用中"),
        "同时限定角色和当前启用状态；默认包含所有角色时请省略角色筛选。",
        {
            "dataset": "system_users",
            "filters": [
                {"field": "role", "op": "eq", "value": "admin"},
                {"field": "active", "op": "eq", "value": True},
            ],
            "metrics": [{"op": "count", "as": "accounts"}],
        },
    ),
    PlannerExample(
        "后台有过哪些操作？给我动作和时间。",
        ("操作日志", "操作留痕", "操作记录", "后台动过", "后台有过哪些操作", "审计记录"),
        "已登记操作事件的动作取 action，时间取 at；一行是一条操作事件。",
        {"dataset": "audit_events", "select": ["action", "at"]},
    ),
)


def retrieve_query_examples(question, available):
    """Rank literal phrasing matches without reading data or changing query authorization."""
    text = "".join(unicodedata.normalize("NFKC", question).casefold().split())
    matches = []
    for example in ADMIN_EXAMPLES:
        if example.query["dataset"] not in available or any(name not in available for name in example.related):
            continue
        lengths = [len(phrase) for phrase in example.phrases if phrase in text]
        if lengths:
            matches.append(((max(lengths), sum(lengths)), example))
    matches.sort(key=lambda match: match[0], reverse=True)
    return [example for _, example in matches]
