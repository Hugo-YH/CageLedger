"""Resolve counts of returned paperwork at either the form or the settlement-workflow grain."""

import re

from .grounding import period_filters
from .model import QueryError

_DOCUMENT = re.compile(r"(?:报销(?:单据|凭单|单子|单)|(?:签字|签名)?结算单)")
_RETURNED = re.compile(
    r"(?P<no>尚未|还没有|还没|没(?:有)?|未|不曾)?(?:已(?:经)?|曾经|都|也)?(?:交回(?:来)?|交回来|送回(?:来)?|交还|回交|收回|交上来|返还|已交)(?:了|的)?"
)
_MONEY = re.compile(r"登记金额|金额|多少钱|多少元|多少块|款额")
_COUNT = re.compile(r"多少(?:个|份|笔|条|张)?|几(?:个|份|笔|条|张)|数量|份数|张数|笔数|总数")
_LIST = re.compile(r"哪几(?:张|份|笔|条|个)|哪些|清单|名单|列(?:出|一下)|单号")
_ELIDED = re.compile(
    r"结算管理|单据跟踪|流程|单号|编号|单子|记录|本子|台账|单据|给我|帮我|看一下|看看|麻烦|请问|请|"
    r"这个月里|当前|目前|一共|总共|合计|总计|总额|累计|分别|各自|多少|几个|登记|填报|记了|统计|加起来|"
    r"那边|每张|总共|数一下|算一下|查一下|有没有|其中|哪些|各有|只看|还|的|了|上|来|过|里|有|个|些|份|笔|条|张|是|都|和|及|跟|与|吗|呢|吧|啊|\s|[，,。？?!！、]"
)


def returned_form_plan(text, periods, visible):
    docs = _DOCUMENT.findall(text)
    if not docs or len(set("报销" in word for word in docs)) != 1:
        return None
    returns = list(_RETURNED.finditer(text))
    if not returns or len({bool(m["no"]) for m in returns}) != 1:
        return None
    if re.search(r"付款|到账|实收|缴费|支付|归档|应交|免交", text):
        return None
    negative = bool(returns[0]["no"])
    reimbursement = "报销" in docs[0]
    workflow = negative or not reimbursement or "流程" in text
    dataset = "billing_workflows" if workflow else "billing_reimbursement_forms"
    if dataset not in visible:
        return None
    money, count, roster = _MONEY.search(text), _COUNT.search(_MONEY.sub("", text)), _LIST.search(text)
    rest = text
    for pattern in (_DOCUMENT, _RETURNED, _MONEY, _COUNT, _LIST):
        rest = pattern.sub("", rest)
    if _ELIDED.sub("", rest) or not (money or count or roster) or (money and workflow):
        return None
    if negative and "流程" not in text and re.search(r"几(?:张|份)|多少(?:张|份)", text):
        return {"clarification": "系统按结算流程登记是否交回。要查哪些流程尚未登记交回，还是核对某一张单据？"}
    if workflow and roster and ("单号" in text or "编号" in text):
        # A workflow id does not identify an unseen or as-yet unregistered form.
        return None
    filters = []
    if workflow:
        field = "reimbursementFormReturned" if reimbursement else "signedStatementReturned"
        filters.append({"field": field, "op": "eq", "value": not negative})
    if periods:
        try:
            filters.extend(period_filters(dataset, "month", periods[0]))
        except QueryError:
            return None
    scope = {"dataset": dataset, "filters": filters}
    metrics = []
    if count:
        metrics.append({"op": "count", "as": "records"})
    if money:
        metrics.append({"op": "sum", "field": "amount", "as": "amount"})
    requests = [{**scope, "metrics": metrics}] if metrics else []
    if roster:
        fields = ["month", "pi", field] if workflow else ["documentNumber", "month", "amount"]
        requests.append({**scope, "select": fields})
    return {"queries": requests}
