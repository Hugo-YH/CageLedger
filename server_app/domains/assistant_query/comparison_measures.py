"""Ground additive comparison measures, units and selectors against their source."""

import re
from dataclasses import dataclass

from .animal_question import mentioned_species
from .comparison_calendar import calendar_mentions
from .grounding import _room_aliases


@dataclass(frozen=True)
class Measure:
    dataset: str
    date_field: str
    field: str | None
    title: str
    unit: str
    groups: dict


_RECEIPT = {"supplier": "batch.supplier", "room": None, "pi": "batch.pi", "species": "batch.species"}
_MEASURES = {
    "receipt_events": Measure("intake_receipts", "receiptDate", None, "实际接收次数", "次", _RECEIPT),
    "receipt_cages": Measure("intake_receipts", "receiptDate", "cardCount", "实际接收笼数", "笼", _RECEIPT),
    "receipt_animals": Measure(
        "intake_receipts", "receiptDate", "verifiedQuantity", "实际接收核实只数", "只", _RECEIPT
    ),
    "service_fees": Measure(
        "technical_service_rows",
        "date",
        "amount",
        "技术服务费",
        "元",
        {"facility": "sheet.facility", "pi": "sheet.pi", "service": "sheet.serviceName"},
    ),
    "feeding_payable": Measure("feeding_fee_monthly", "month", "payableAmount", "应缴饲养费", "元", {"pi": "pi"}),
    "feeding_gross": Measure("feeding_fee_monthly", "month", "grossAmount", "产生饲养费", "元", {"pi": "pi"}),
    "feeding_support": Measure("feeding_fee_monthly", "month", "supportAmount", "单位支持额", "元", {"pi": "pi"}),
    "feedback": Measure("feedback", "createdAt", None, "新建反馈数", "条", {"module": "module", "kind": "kind"}),
    "placement_events": Measure(
        "placement_tasks",
        "actualMoveInDate",
        None,
        "实际入房任务数",
        "项",
        {"room": "room.name", "facility": "room.facility", "pi": "pi"},
    ),
    "inspection_events": Measure(
        "inspections", "submittedAt", None, "提交巡检次数", "次", {"room": "roomName", "facility": "facility"}
    ),
    "reimbursements": Measure(
        "billing_reimbursement_forms", "month", "amount", "报销单登记金额", "元", {"source": "sourceType"}
    ),
}
DIMS = {
    "supplier": "供应商",
    "room": "饲养间",
    "pi": "项目负责人",
    "species": "物种",
    "facility": "设施",
    "module": "模块",
    "service": "服务项目",
    "kind": "类别",
    "source": "费用来源",
}
_DIM_WORDS = {
    "room": "房间|饲养间|房号",
    "facility": "设施|院区",
    "module": "模块",
    "pi": "项目负责人|负责人|课题组",
    "supplier": "供应商",
    "species": "物种",
    "service": "服务项目",
    "kind": "类别",
    "source": "费用来源",
}
_FACILITIES = {"珠江新城": "zhujiang", "生物岛": "bioisland"}
_TOPICS = {
    "receipt": r"实际(?:收货|接收|到货)|收到货|收货|收了|签收|接收|到货|进货|来货|(?:到的|来的|收的)(?=货|动物|笼|只|批|数)|收到了|来了|收进来|到了多少",
    "placement_events": r"实际(?:入房|进房|进驻|入驻)|已(?:经)?(?:入房|进房|进驻|入驻)|进驻任务|入房任务",
    "service_fees": r"技术服务费(?:用)?|技术服务(?:项目)?(?:的)?(?:金额|收费|费用)|服务费",
    "feeding": r"饲养费(?:用)?|喂养费|应缴|单位支持",
    "feedback": r"反馈|工单",
    "inspection_events": r"巡检|巡查",
    "reimbursements": r"报销单(?:登记)?(?:金额)?|报销登记(?:金额)?",
}
_CAGES = re.compile(r"笼数|笼卡|笼")
_ANIMALS = re.compile(r"只数|[几多]少?只|几只|动物数量|动物只数|动物数")
_EVENTS = re.compile(r"次数|几次|多少次|几趟|多少趟|接收记录")
_EXPLAIN = re.compile(
    r"为什么|为啥|(?:多|少|涨|降|差|变)(?:的|出|出来|额|距|异)?(?:到底|主要)?(?:在|来自|来[自于]?|都在|是从)?哪|从哪.{0,4}来|差额来自|差异来自|贡献|哪[个些家间处].{0,10}(?:多|少|增加|增减)|按.{1,8}(?:拆|分|看|列|比较)"
)
_CHANGE_PERCENT = re.compile(r"百分|%|％|涨幅|降幅|增幅|增长率|变化率")
# For a model-only subject, leftover text cannot establish that the proposed
# comparison is actually the measure the user named.
_FILLER = re.compile(
    r"我想知道|麻烦|帮我|请问|请|给我|想看|看一下|看看|查一下|查查|统计|对比|比较|相比|比起|起来|相差|差别|"
    r"分别|各自|到底|总共|合计|一共|实际|确认|已登记|登记的|登记|已经|当前|目前|这期间|这两段|全站|"
    r"上一同期|去年同期|环比|同比|同期|上期|去年同月|整(?:个)?(?:月|周)|全月|全周|截至今天|"
    r"变(?:多|少|贵)|增加|减少|增长|下降|上升|变化|变动|上[涨升]|下降|持平|涨幅|降幅|增长率|差额|差异|"
    r"费用|金额|多少钱|多少元|多少|几条|条数|次数|记录|任务|数量|笼数|笼卡|只数|动物数|动物|笼|只|"
    r"上涨|回落|有没有|是不是|还是|那[么个]?|涨|降|多|少|了吗|了没|为何|为啥|为什么|在哪里|在哪儿?|"
    r"哪[个些家间处]|怎么|主要|来自|贡献|拆开|拆分|分开|分解|分组|核对|解释|哪些|来源|原因|几次|"
    r"数据|情况|工作量|次数|多少次|总数|几|次|趟|条|项|只|元|多少|应缴|产生额?|单位支持|支持额|"
    r"分一下|拆一下|多不多|少不少|贵不贵|没变化|没少|没多|为什么|为啥|哪几个|说说|来自|贡献|拆开|分解|贵|儿|在|分|些|去了|两期|里面|这里|这边|有无|会不会|报了|提交|新建|实际|接了|是不是|比|较|跟|与|和|"
    r"按|从|的|下|了|有|没|都|里|为|是|差|各|呢|吗|吧|呀|啊|嘛|\s|[？?。！!，,、；;:：/（）()]"
)
_ORAL = re.compile(
    r"(?:能不能|可不可以|能否|可以|麻烦你|请你|帮忙|给俺|帮咱|我想问问?|问一[句下]|我就想知道|我想|咱们?|咱这边|咱这儿|咱这|这边|要不|顺便|大概|究竟|一下子?|一眼|瞅瞅|瞧瞧|盘一盘|对一对|对一下|算算|算一算|看看|说一下|说说|讲讲|告诉我|算下|查下|看下|给个|给一下|算出来|看起来|看上去|看着|的话|那个|这个|啥情况|啥变化|怎么样|咋样|大致|大概|感觉|对得上|是不是|有没有|多不多|少不少|涨没涨|降没降|涨还是跌|高还是低|是高了还是低了|高了|低了|更高|更低|更贵|更便宜|便宜|上去了|下来了|高出|少掉|多出|相差|差了多少|差多少|大了|小了|差得多|差得少|怎么说|还差|来着|分别是|分别有|同一时段|同一进度|同一时间|相同天数|同样天数|同一星期几|现在为止|到现在|上一个|上个|跟前|一共|总计|累计|加起来|相对于|相对|相比起来|相比之下|对照|对一下|有没有变化|一比|多了没|少了没|是多还是少|哪个更多|多的是哪|增减|差距|幅度|这块儿?|这项|高|低|更|点儿?|一点|多少个|几个|各|又|再|呢|咋|么|哈)"
)
_PERSON = re.compile(
    r"(?:^|[，,\s]|项目负责人|负责人|课题组|帮我查|查一下)([\u3400-\u9fff]{2,4}?)(?:老师|教授|课题组|组)(?=的|在|这|本|上|去|今|[0-9¤]|[,，\s])"
)
_PROJECT = re.compile(r"(?:伦理编号|伦理号|IACUC)\s*[：:#]?\s*([A-Za-z0-9][A-Za-z0-9_.-]{1,60})", re.I)

# Predicates, grouping, distinct counts and alternate measures change which rows
# contribute or what they mean. Unresolved uses need a planner, unlike a preamble
# or a request to give the direction of change in everyday language.
_DIM_LABEL = "|".join(_DIM_WORDS.values())
_DIM_PREFIX = r"(?:各|每|哪)(?:一?[个家间处座]|些)?"
_ASK_DIM = re.compile(_DIM_PREFIX + r"(?:" + _DIM_LABEL + r")")
_GROUP = re.compile(
    r"(?:按各?|分(?:到|成)?|各|每|哪)(?:个|家|间|处|些)?(?:" + _DIM_LABEL + r")"
    r"(?=\s*(?:$|[¤◆，,？?。！!、；;]|(?:的)?(?:来|上|把|拆|分|汇总|划分|解释|核对|各|看|查|说|给|列|对比|比较|"
    r"算|统计|排|多|少|涨|跌|降|增|减|差|变|高|低|贵|省|收|到|最|贡献|明显|主要|分别|比较|呢|呀)))"
)
_SELECTOR = re.compile(
    r"(?:仅|只)(?:限|要|保留|含|算|看|查|统计|包括|计算|取)|限(?:定|于|制在)|特定|指定|仅限|"
    r"排除|剔除|除外|除去|除了|以外|不(?:含|计|包括|收|算|限于|统计)|别算|去掉|不看|忽略|过滤|筛选|挑出|"
    r"属于|隶属|名为|叫作|叫做|名字|姓名|负责人|老师|教授|课题组|供应商|设施|院区|品系|物种|类别|单位支持率|"
    r"账单|单号|批次|批号|房号|房间|饲养间|伦理|编号|部门|实验室|中心|公司|集团|项目组|项目名称|服务项目|费用来源|模块|"
    r"性别|年龄|周龄|性状|级别|等级|星级|状态|严重|重复|去重|雌|雄|阳性|阴性|标记|转基因|"
    r"(?:(?:已|未|待|没(?:有)?|尚未)(?:结清|结算|冻结|归档|审核|完成|确认|提交|处理|解决|取消|支付|缴|入账|报销))|"
    r"未登记|没登记|未填|欠费|作废|撤销|自费|减免|欠款|未缴|单价|均价|人均|笼均|平均|中位|最高|最低|峰值|占比|占多少|"
    r"工作日|周末|节假日|上午|下午|夜班|白班|时段|之前|之后|以前|以后|超过|大于|小于|不少于|不超过|"
    r"(?<!怎)按.{1,12}(?:统计|看|分|拆|算)|[0-9A-Za-z¥￥<>≤≥=「」『』“”‘’'\x22]"
)
_BOUND_SCOPE = re.compile(
    r"(?:(?:仅|只)(?:限于?|看|算|统计|查)|限于|属于|位于|针对|按|在|由|来自)?\s*§"
    r"(?:院区|设施|房间|饲养间|课题组|组)?"
)
_ATTRIBUTED = re.compile(r"([\u3400-\u9fff]{2,})的\s*(?=[¤◆])")
_SUBJECT_SLOT = re.compile(r"(?:^|[,，;；。！？?¤◆])\s*([\u3400-\u9fff]{2,16})\s*(?=[¤◆])")
_PROPER_NAME = re.compile(
    r"(?:[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许吕施张孔曹严华金魏陶姜谢邹苏潘葛范彭鲁马苗凤袁柳俞任鲍史"
    r"唐薛雷贺倪汤殷罗郝毕安傅齐康伍黄顾萧姚邵汪毛林钟徐邱骆蔡樊凌霍虞万卢莫崔龚程邢陆翁丁邓谭杜熊胡郭刘廖戴梁董]"
    r"|欧阳|司马|上官|诸葛)[\u3400-\u9fff]{1,2}|[\u3400-\u9fff]{1,4}(?:院|厂|校|队|科|所|区|基地|分部)"
)
_SAFE_ATTRIBUTION = re.compile(
    r"过往|之前|同期|同样|同等|同时期|当期|本期|一样|过去|现在|今天|各自|分别|总体|整体|所有|总共|全部|"
    r"累计|合计|总计|登记|实际|新建|记录|期间|前后|两个?|整个?|刚才|刚刚|原先|之前|简单|大概|详细"
)


def _unresolved_qualifier(text):
    """Check the remaining words by their role in the question, not by their tone."""
    if re.search(r"(?:非|不是|并非|别|不要|避开|除|不在)\s*§", text):
        return True
    text = re.sub(r"(?<![a-z0-9_.-])(?:vs\.?|versus|pk|mom|yoy|ok)(?![a-z0-9_.-])", " ", text, flags=re.I)
    text = _BOUND_SCOPE.sub(" ", text)
    for pattern in _TOPICS.values():
        text = re.sub(pattern, "◆", text)
    text = _ASK_DIM.sub(" ", _GROUP.sub(" ", text))
    text = re.sub(
        r"(?:只|仅)(?:要|看|算|统计|查)(?:看|一下)?\s*(?=¤|变化|涨跌|增减|差额|结果|趋势|走势|笼数|只数|次数)", "", text
    )
    # A comparison of magnitudes can mention a high/low value or a sign. It
    # does not impose a numeric cutoff. Literal amounts and dates remain guarded.
    text = re.sub(r"(?:不|没(?:有)?)(?:超过|高过|低过|比得过)\s*(?=¤)", " ", text)
    if mentioned_species(text) or _SELECTOR.search(text):
        return True
    # An unrecognized possessor can name a PI, institution or sample cohort even
    # without an explicit selector, e.g. “青禾的技术服务费”. A question about
    # the two already-grounded periods can contain unrestricted conversational prose.
    for possessor in _ATTRIBUTED.finditer(text):
        remainder = _FILLER.sub("", _ORAL.sub("", _SAFE_ATTRIBUTION.sub("", possessor[1])))
        if len(remainder) >= 2:
            return True
    for subject in _SUBJECT_SLOT.finditer(text):
        words = _FILLER.sub("", _ORAL.sub("", _SAFE_ATTRIBUTION.sub("", subject[1])))
        if _PROPER_NAME.fullmatch(words):
            return True
    return False


def describe_key(key):
    return _MEASURES.get(key)


def wants_breakdown(question):
    return bool(_EXPLAIN.search(question) or _ASK_DIM.search(question) or _GROUP.search(question))


def wants_percent(question):
    return bool(_CHANGE_PERCENT.search(question))


def dimension(question, choices):
    found = [
        d for d, words in _DIM_WORDS.items() if re.search(r"(?:" + _DIM_PREFIX + r"|按|分)(?:" + words + ")", question)
    ]
    if len(found) == 1:
        return found[0] if found[0] in choices else ""
    return None if not found else ""


def receipt_units(question):
    return tuple(
        kind
        for kind, pattern in (("receipt_events", _EVENTS), ("receipt_cages", _CAGES), ("receipt_animals", _ANIMALS))
        if pattern.search(question)
    )


def classify(question):
    groups = [key for key, pattern in _TOPICS.items() if re.search(pattern, question)]
    if len(groups) != 1:
        return ()
    key = groups[0]
    if key == "receipt":
        units = receipt_units(question)
        if not units:
            return ("receipt_cages", "receipt_animals") if "动物" in question else ("receipt_events", "receipt_cages")
        return tuple(units)
    if key == "feeding":
        return (
            "feeding_support" if "支持" in question else "feeding_gross" if "产生" in question else "feeding_payable",
        )
    return (key,)


def qualifiers(question, today, measure, *, room_name=None, grounded_subject=True):
    """Return only grounded, dated, verified predicates. None means the wording has extra meaning."""
    if any(symbol in question for symbol in "¤§◆"):
        return None
    text = question
    for literal in calendar_mentions(question, today):
        text = text.replace(literal, "¤")
    filters = []
    if room_name:
        for alias in sorted(_room_aliases(room_name.casefold()), key=len, reverse=True):
            if alias:
                text = re.sub(r"(?<![a-z0-9_.-])" + re.escape(alias) + r"(?![a-z0-9_.-])", "§", text, flags=re.I)
    if len([word for word in _FACILITIES if word in text]) > 1:
        return None
    for word, value in _FACILITIES.items():
        if word in text:
            if "facility" not in measure.groups:
                return None
            filters.append({"field": measure.groups["facility"], "op": "eq", "value": value})
            text = text.replace(word, "§")
    if m := _PERSON.search(text):
        if "pi" not in measure.groups or "实验负责人" in question or re.search(r"不要|排除|别算|不算|除了|不含", m[1]):
            return None
        filters.append({"field": measure.groups["pi"], "op": "person", "value": m[1]})
        text = text[: m.start()] + "§" + text[m.end() :]
    if m := _PROJECT.search(text):
        key = {
            "technical_service_rows": "sheet.iacuc",
            "intake_receipts": "batch.iacuc",
            "placement_tasks": "iacuc",
        }.get(measure.dataset)
        if not key:
            return None
        filters.append({"field": key, "op": "eq", "value": m[1]})
        text = text[: m.start()] + "§" + text[m.end() :]
    if _unresolved_qualifier(text):
        return None
    if grounded_subject:
        return filters
    text = text.replace("¤", "").replace("§", "")
    for pattern in (*_TOPICS.values(), *_DIM_WORDS.values(), _CHANGE_PERCENT.pattern):
        text = re.sub(pattern, "", text)
    # Remove speech framing before greedy measure words such as “多” or “少”.
    text = _ORAL.sub("", text)
    return None if _FILLER.sub("", text) else filters
