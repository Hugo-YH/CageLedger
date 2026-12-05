"""Ground a count and/or title list of local feedback tickets in one authorized scope."""

import re
import unicodedata

from .enum_filters import feedback_choices, module_code_match, module_literal
from .grounding import period_filters
from .query_continuity import _authorized_scopes

_TOPIC = re.compile(r"反馈(?:工单)?|工单")
_COUNT = re.compile(
    r"总(?:共|计)?多少|(?<![哪前第])(?:几(?:条|笔|单|项|个)|多少)(?:条|笔|单|项|个)?|总数|条数|数量|数目"
)
_TITLES = re.compile(
    r"标题(?:各是|分别是|是|都叫|叫)?(?:什么|啥)|(?:列(?:出|一下|一列|下)?|给(?:出|我)?|看看|带上|附上|报下|说说|发我|发一下)(?:它们的|这些|对应的|各自的|各条的|各条|具体的|实际的|所有|全部|其|下|个)?标题"
    r"|标题(?:也|都)?(?:列(?:出|一下|一列|下)?|给(?:出|我)?|看看|带上|附上|报下|说说|发我|发一下)|分别(?:是|叫|有)(?:什么|啥|哪[几个些条])|"
    r"哪(?:些|几条|几个|一条)|清单|名单|明细|都?(?:叫|是)(?:些|点儿)?(?:什么|啥)"
)
_CONNECTORS = re.compile(
    r"能不能|可不可以|能否|可否|能再|能|想问问|说下|说一下|给我|帮我|麻烦|请问|请|想知道|想看|想问|告诉我|看一下|查一下|算一下|统计一下|数一数|数数|数下|"
    r"查查|查询|看看|统计|盘点|核对|算算|先说|再说|这个|那个|这边|这块|这一块|相关|"
    r"用户|大家|站里|站上|后台|台账|模块|类别|类型|状态|站内|全站|系统里|系统|当前|现在|目前|这期|期间|全部|所有|整体|总共|一共|总计|总量|"
    r"这次|总的|单子|提了|提过|提交了|上报|报了|收到过|收到的|现在为止|已有|积累|累计|共计|共有|已经|保存|记录|登记|录入|收录|留档|收到|反馈过|"
    r"同时|顺便|顺带|另外|以及|分别|各自|对应|具体|它们|他们|这些|每条的|"
    r"一下|出来|一份|一张|看看|(?:只|仅)(?:统计|核对|查询|筛选)|只看|只查|只算|改看|换成|换到|换看|换查|如果|那么|那|"
    r"[问看查算列数记报过各条共总计和及跟并的里是在有多少了都再让我给把也要呢吗嘛么啊呀吧呗？?。，,！!、；;：:\s]"
)
# Replacing longer known labels first prevents extended labels from being mistaken for shorter ones.
_OPTIONS = feedback_choices()
_TERMS = re.compile("|".join(re.escape(s) for s in sorted(_OPTIONS, key=len, reverse=True)), re.I)

_NUMBERED_FEEDBACK = re.compile(
    r"(?:请问|帮我查一下|帮我查|查一下|看看|查)?\s*(?:站内\s*)?"
    r"(?:(?:第\s*)?(?P<before>[0-9]{1,19})\s*号(?:的)?\s*(?:反馈(?:工单)?|工单)|"
    r"(?:反馈(?:工单)?|工单)\s*(?:第|编号\s*(?:为|是|[:#])?|#)\s*(?P<after>[0-9]{1,19})\s*号?)"
)
_VAGUE_COUNT = re.compile(r"(?:(?:现在|目前|一共|总共|到底|有|共|的|数量|总数|是)\s*)*(?:多少(?:条|个)?|几条|几个)")
_FEEDBACK_COUNT_CHOICE = re.compile(r"^(?:那(?:么|就)?|还是|只看|只查|只要|我想看|查一下|查|看)\s*")
_FEEDBACK_NUMBER_SWITCH = re.compile(
    r"(?:(?:改|换)(?:查|看|到|成)|那(?:么|就)?)?\s*"
    r"(?P<subject>(?:第\s*)?[0-9]{1,19}\s*号(?:的)?\s*(?:反馈(?:工单)?|工单))"
)
_EXPLICIT_MEASURE = re.compile(r"多少|几[条个人位份件]|条数|个数|份数|数量|人数|数$")
_NUMERIC_METRICS = {
    "feedback_comments": (
        "评论条数",
        r"(?:(?:有|共|一共有)?(?:几|多少)条)?(?:评论|留言|回帖|跟帖|回复)(?:的?(?:条数|数|数量)|有?(?:几条|多少条?))?",
    ),
    "feedback_encounters": (
        "登记遇到人数",
        r"(?:登记)?(?:遇到人数|(?:也遇到|我也遇到)(?:的?(?:人|账号)?数)?|遇到的人数)|"
        r"(?:(?:一共|总共)?有?)?(?:几|多少)(?:个)?(?:人|位|个?账号)点了?[「“\"]?我也遇到[」”\"]?",
    ),
    "feedback_attachments": (
        "附件份数",
        r"(?:(?:有|共|一共有)?(?:几|多少)(?:份|个|件))?附件(?:的?(?:份数|个数|数|数量)|有?(?:几[份个件]|多少[份个件]?))?",
    ),
}


def _feedback_text(question):
    return unicodedata.normalize("NFKC", question).strip().rstrip(" \t。!?呀啊呢吧吗")


def _numbered_feedback(text):
    if match := _NUMBERED_FEEDBACK.match(text):
        number = int(match["before"] or match["after"])
        if 0 < number < 2**63:
            return number, text[match.end() :].strip()
    return None, ""


def _metric_choice(text, metrics):
    choice = _FEEDBACK_COUNT_CHOICE.sub("", text, count=1)
    return next((dataset for dataset, (_, pattern) in metrics.items() if re.fullmatch(pattern, choice)), None)


def _numbered_metric_query(dataset, number, *, continues):
    metric = (
        {"op": "sum", "field": "count", "as": "encounteredPeople"}
        if dataset == "feedback_encounters"
        else {"op": "count", "as": "records"}
    )
    query = {
        "dataset": dataset,
        "filters": [{"field": "feedback.number", "op": "eq", "value": number}],
        "metrics": [metric],
    }
    return {"queries": [query], "continuesPrevious": continues}


def local_feedback_metric_plan(question, dialogue, catalog):
    """Clarify the count of one named feedback, then bind a short answer to the same number."""
    visible = {dataset["id"] for dataset in catalog["datasets"]}
    if "feedback" not in visible:
        return None
    metrics = {dataset: value for dataset, value in _NUMERIC_METRICS.items() if dataset in visible}
    text = _feedback_text(question)
    number, tail = _numbered_feedback(text)
    if number is not None:
        if len(metrics) > 1 and _VAGUE_COUNT.fullmatch(tail):
            labels = [label for label, _ in metrics.values()]
            return {
                "clarification": {
                    "field": "metric",
                    "title": f"要查这条反馈的{'、'.join(labels[:-1])}，还是{labels[-1]}？",
                    "options": [{"id": dataset, "label": label} for dataset, (label, _) in metrics.items()],
                },
                "continuesPrevious": False,
            }
        if _EXPLICIT_MEASURE.search(tail) and (dataset := _metric_choice(tail, metrics)):
            return _numbered_metric_query(dataset, number, continues=False)
    if not dialogue or (dialogue.get("pending") or {}).get("field") != "metric":
        return None
    number, tail = _numbered_feedback(_feedback_text(dialogue["question"]))
    if number is not None and _VAGUE_COUNT.fullmatch(tail) and (dataset := _metric_choice(text, metrics)):
        return _numbered_metric_query(dataset, number, continues=True)
    return None


def _single_feedback_count(scope):
    if (
        scope["dataset"] not in _NUMERIC_METRICS
        or scope.keys() - {"dataset", "filters", "metrics"}
        or len(scope.get("filters", ())) != 1
        or len(scope.get("metrics", ())) != 1
    ):
        return None
    condition, metric = scope["filters"][0], scope["metrics"][0]
    number = condition.get("value")
    if condition.get("field") != "feedback.number" or condition.get("op") != "eq" or type(number) is not int:
        return None
    if scope["dataset"] == "feedback_encounters":
        correct_grain = metric.get("op") == "sum" and metric.get("field") == "count"
    else:
        correct_grain = metric.get("op") == "count" and metric.get("field") in {None, "id"}
    return number if correct_grain else None


def local_numbered_feedback_follow_up(actor, dialogue, question, *, room_id=None, database_path=None):
    """Switch only the requested metric or number in a verified, unqualified feedback count."""
    if not dialogue or not dialogue.get("queryToken"):
        return None
    text = _feedback_text(question)
    dataset = _metric_choice(text, _NUMERIC_METRICS)
    switch = _FEEDBACK_NUMBER_SWITCH.fullmatch(text)
    if dataset is None and not switch:
        return None
    scopes, visible = _authorized_scopes(actor, dialogue, room_id, database_path, include_page_constraint=True)
    if len(scopes) != 1 or (number := _single_feedback_count(scopes[0])) is None or "feedback" not in visible:
        return None
    if switch:
        number, _ = _numbered_feedback(switch["subject"])
        dataset = scopes[0]["dataset"]
    if number is None or dataset not in visible:
        return None
    # All three counts refer directly to the feedback, including attachments
    # without a comment. The generic merger may otherwise pick an indirect link.
    return {**_numbered_metric_query(dataset, number, continues=True), "_scopeResolved": True}


def wants_feedback_titles(question):
    return bool(_TITLES.search(question))


def wants_feedback_count(question):
    return bool(_COUNT.search(question))


_NAMED_MODULE = re.compile(
    r"(?:^|[，,；;]|(?:只看|只查|只算|换成|换到|改看|查看|统计|请查)|(?:关闭|处理|建议|故障)的)\s*([A-Za-z0-9_./-]{1,80}|[\u3400-\u9fff]{1,24}?)(?:这个|这块)?模块"
)
_NON_LITERAL = re.compile(r"所有|全部|哪些|哪[个几]|每个|分别|以外|不是|除了|不含|不看|不包括|包含|或者|以及|和|按|哪")
_PREFIX = re.compile(
    r"^(?:那(?:么)?|我想看|我想查|请问|帮我查|帮我看|麻烦|请|看看|看下|查下|(?:只|仅)(?:统计|核对|查询|筛选)|只看|只查|只算|换成|换到|改看|查看|统计|查|看|在)\s*"
)


def named_module(text):
    if literal := module_literal(text):
        return literal
    match = _NAMED_MODULE.search(text)
    if match:
        value = match[1]
        while (short := _PREFIX.sub("", value, count=1)) != value:
            value = short
        if value in {"分", "各", "各个", "各类", "不同", "每类", "分不同", "分各个"}:
            return None
        if value and not _NON_LITERAL.search(value) and not re.search(r"的|[这那]个|多少|反馈|工单", value):
            return value
    return None


def _choices(text):
    found = {}
    if code := module_code_match(text):
        found["module"] = {code[1]: code[1]}
        text = text[: code.start()] + " " + text[code.end() :]
    elif value := named_module(text):
        literal = module_literal(text)
        # Resolve a cited value as one token before looking for kind/status words inside it.
        field, code = _OPTIONS.get(value.casefold(), ("module", value)) if not literal else ("module", value)
        if field != "module":
            code = value
        found["module"] = {code: value}
        if literal:
            text = re.sub(
                r"(?:模块(?:名(?:称)?|标识符?|代码|编码|代号|ID|code)|module[ _-]+(?:id|key|code))\s*(?:完全|严格|精确)?(?:等于|匹配|为|是|=)?",
                "模块",
                text,
                flags=re.I,
            )
            text = re.sub(r"[「“‘\"]" + re.escape(value) + r"[」”’\"]", " ", text)
        else:
            text = text.replace(value, " ", 1)

    def take(match):
        token = match[0]
        field, value = _OPTIONS[token.casefold()]
        found.setdefault(field, {})[value] = token
        return " "

    remain = _TERMS.sub(take, text)
    if any(len(values) != 1 for values in found.values()):
        return None  # One combined number versus individual subtotals needs a separate plan.
    if _CONNECTORS.sub("", _TOPIC.sub("", _TITLES.sub("", _COUNT.sub("", remain)))):
        return None
    return [{"field": key, "op": "eq", "value": next(iter(v.values()))} for key, v in found.items()]


def _plan(filters, *, count, titles):
    query = {"dataset": "feedback", "filters": filters}
    if titles:
        query["select"] = ["title"]
    elif count:
        query["metrics"] = [{"op": "count", "as": "records"}]
    else:
        return None
    return {"queries": [query]}


def direct_feedback(text, periods):
    if not _TOPIC.search(text) or (filters := _choices(text)) is None:
        return None
    if periods:
        filters.extend(period_filters("feedback", "createdAt", periods[0]))
    return _plan(filters, count=wants_feedback_count(text), titles=wants_feedback_titles(text))


def local_feedback_follow_up(actor, dialogue, question, *, room_id=None, database_path=None):
    if not dialogue or not dialogue.get("queryToken") or not (filters := _choices(question)):
        return None
    scopes, visible = _authorized_scopes(actor, dialogue, room_id, database_path)
    if (
        "feedback" not in visible
        or not scopes
        or any(s["dataset"] != "feedback" or s.get("groupBy") or s.get("extreme") for s in scopes)
    ):
        return None
    if any(any(s.get(key, []) != scopes[0].get(key, []) for key in ("filters", "whereRelated")) for s in scopes):
        return None
    metrics = [m for s in scopes for m in s.get("metrics", ())]
    counts = metrics and all(m["op"] == "count" and m.get("field") in (None, "id") for m in metrics)
    prior_titles = any("title" in s.get("select", ()) for s in scopes)
    titles = wants_feedback_titles(question) or (not wants_feedback_count(question) and not counts and prior_titles)
    if not counts and not (titles or wants_feedback_count(question)):
        return None
    plan = _plan(filters, count=True, titles=titles)
    return {**plan, "continuesPrevious": True}
