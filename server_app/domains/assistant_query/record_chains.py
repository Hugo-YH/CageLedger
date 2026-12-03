"""Bind cross-workflow questions to permitted sources and summarize locally verified facts."""

import json
import re
from collections import Counter

from .chain_answers import direct_answer, placement_states, question_focus, without_excluded_date
from .chain_records import VIEW_PREDICATES, chain_definition, count_result, first_page, totals
from .grounding import RoomResolution, calendar_periods
from .paging import read_reference, remember_query
from .query import DATASETS, authorized_snapshot
from .read_catalog import visible_catalog

_CHAINS = {"receipt_placement", "quarantine_reports", "inspection_actions"}
_ROOT = {
    "receipt_placement": "intake_batches",
    "quarantine_reports": "quarantine_batches",
    "inspection_actions": "inspection_findings",
}
_ROOT_WORD = {"receipt_placement": "预约批号", "quarantine_reports": "检疫批号", "inspection_actions": "巡检异常编号"}
_RECEPTION = re.compile(r"收(?:到|了|货|完|的)|到货|签收|实收|接收|收讫")
_PLACEMENT = re.compile(r"进(?:了)?房|入(?:了)?房|进驻|入驻|安置|入住|安顿|放进|搬进|住进|进到房")
_QUARANTINE = re.compile(r"检疫|隔离批")
_REPORT = re.compile(r"报告|报吿|出单")
_FINDING = re.compile(r"巡检|巡查|异常")
_HANDLING = re.compile(r"处置|处理|结案|跟进|留档|处理进度")
_EVENT = re.compile(r"经过|过程|留档|进展|进度|情况|怎么样|到哪|事件|记录|复查|复核|做了什么|怎么处理")
_FOLLOW = re.compile(
    r"^(?:(?:那|只|还有|其中|继续|分别|具体|这些|这批|这条|哪|有几|多少|已经|待|没|已|未|核对)|进展呢)"
)
_SEPARATE_METRIC = re.compile(
    r"多少天|几(?:只|笼)|多少(?:只|笼|动物)|预测|趋势|环比|同比|最多|最少|最晚|最早|最迟|最急|比上|占比|百分|按.+?分组|分别按"
)
_QUALIFIED = re.compile(r"(?:项目|课题组|老师|物种|品系|供应商|伦理|严重程度|等级|设施|小鼠|大鼠|兔|猴|豚鼠)")
_PENDING = re.compile(
    r"(?:未|没|待|尚未|还没)[有能曾]?[^，。？?]{0,3}(?:进房|入房|到房|进驻|入驻|出[过具]?报告|处置|处理|复查|结案)|(?:哪些|哪几).{0,5}还(?:在等|要处理)"
)
_DONE = re.compile(r"(?:已经|已|办完|已经办妥)[经确实]{0,2}(?:进房|入房|进驻|出[过具]?报告|结案|完成)")
_GAP = re.compile(r"缺.{0,6}(?:关联|明细|留档|报告|记录)|(?:没有|未|没)关联|对不上|缺项|没法核实")
_LOCATOR = re.compile(
    r"(?:批号|批次号|异常编号|记录编号|编号|ID)\s*[为是:：]?\s*([A-Za-z0-9][A-Za-z0-9_./-]{0,127})", re.I
)
_IDENTIFIER = re.compile(
    r"(?<![A-Za-z0-9_])((?=[A-Za-z0-9_./-]*[A-Za-z])(?=[A-Za-z0-9_./-]*(?:[0-9]|[-_./][A-Za-z0-9]))"
    r"[A-Za-z0-9]+(?:[-_./][A-Za-z0-9]+)*)(?![A-Za-z0-9_])"
)
_PRONOUN = re.compile(r"(?:这|那|该)(?:一)?(?:批|项|条|个异常)")


_ELLIPSIS = re.compile(
    r"(?:那(?:么)?|再|只|还有|其中|继续|这些|这批|这条|它们|具体|分别|看|查|给我|列出|列一下|哪些|哪几|哪条|有几|多少|有没有|"
    r"已经|还没|还|已|未|没|待|完成|处理|处置|进房|入房|进驻|出具|出|报告|结案|复查|缺少|缺|关联|缺项|记录|过程|"
    r"进展|核对|明细|几个|几条|几项|批|项|条|笔|份|有|的|呢|吗|吧|了|[？?，,。！!\s])+"
)
_STATUS = {
    "待复查": "pending_recheck",
    "等复查": "pending_recheck",
    "待处理": "pending",
    "处理中": "in_progress",
    "已结案": "resolved",
}


# The local join can express an exact identifier, a room, a root period and
# a few registered lifecycle states. Unconsumed words may denote an additional
# person, species, test method or condition; allow the full query planner to bind them.
_COHORT_WORDS = """
请 请问 帮 帮我 给我 我想 我 想 看 看下 看看 看一下 查 查下 查查 核对 对照 查一下 统计 列 列出 列一下 告诉 说说 看一眼
这 那 该 这些 那些 一 这次 目前 当前 现在 到底 一共 总共 全部 所有 几个 几条 几份 几项 几批 几次 几 哪些 哪几 哪条
多少 有无 有没有 是不是 是否 哪儿 如何 怎么 怎样 怎么样 为什么 有啥 啥 什么 到 到了 哪步 哪一 哪个 步 都 还 也 只 仍 仍然
有 无 没 没有 缺 少 缺少 尚未 还没 未 已 已经 刚刚 实际 尚 待 确认 可 核实 不上 不 能 在 的 地 得 呢 吗 嘛 吧 了 和 或 与
以及 到 后 后来 随后 以后 之前 之后 前 从 按 把 为 是 里 中 下 当中 其中 然后 对应 对 不对 跟 着 分别 分 开
这一 那一 一下 相关 逐一 分开 各自 各 给 列出来 汇总 明细 细节 详情 清单 名单 总数 数量 返回 显示 附上 带上 顺便
关联 联系 串起来 串一下 记录 留档 档案 链路 流程 状态 进展 进度 情况 过程 经过 事件 环节 业务 数据 原因 解释 具体
对应不上 对不上 找不到 不全 完整 未齐 缺项 缺失 怎么回事 进行 做 做了什么 开始 完成 办到 办完 办理 是否完成
设施 饲养间 动物房 房间 房 室 目标 接收 预约 收到 收货 收完 收了 收的 签收 实收 收讫 到货 到了 入房 入驻 进驻 进房
搬进 搬到 放进 安置 安顿 入住 动物 进了房 入了房 等待 等着 笼位 分到 成功 笼位还没分 已经取消 已取消 pending reserved active cancelled 状态码 批 批次 批号 批次号 编号 序号 任务 项 笼卡 卡 预留 分配 搬进去
检疫 隔离 检测 检验 采样 报告 正式 报吿 出单 已出具 出具 出 份 交回 整批 批号 出了 版本 报告单 发了 检查
巡检 巡查 异常 发现 处置 处理 解决 结案 关掉 关闭 跟进 复查 复核 更新 人员 留 档 项 条 经 确实 单据
条目 情形 处理过 几轮 第几版 哪个版本 版本号 几张 多少张 含 包含 连同 一起 包括 算上 加上 重测 初检 复检 复测 重检 几笔 记录号 单号 报告号 文号 号码
 谁 哪位 何人 什么人 操作人 经办人 记录人 登记人 签发人 出具人 处理人 处置人 负责人 负责 指派 经办 操作 经手 写 写的 写了什么 填 录入 由
 日期 时间 哪一天 哪一日 哪天 哪日 何日 几号 几日 何时 什么时候 啥时候 有没有到期 到期 截止 期限 当时 哪次 次数 总计 合计 累计 总的 轮 次 张 份数
 含复检 含复测 经手人 处理人 记录者 登记者 哪些人 留下 签发 发出 写了 内容 说明 备注 结论 采样日 检测日 报告出具日
 初次登记 创建 新建 上报 关单 销项 照片 拍照 补图 更新 登记 录入 检测类别 类别 做过 过 用了什么 用的什么
 帮忙 麻烦 想知道 请教 问一下 问问 想问 看一看 看下 说一下 说下 盘一下 核一下 算算 算一下 数数 加起来 合起来
 刚才 当时 后续 后面 到后来 后来的 原来 具体 点 最终 实在 真正 真的 实际上 究竟 到底 正式
 做过 做了 做完 测了 测过 检了 检过 检过了 送检 复验 初测 重检 回 几回 多少回 几趟 总计数 总次数 次数 一块儿 包括在内 在内 也算 算在内 合并
 住进 住进去 搬进 搬了 进去 搬到 进到房 进来 进来的 搬进来 那会儿 当天 哪个日子 什么日子 开始住 签字 签名 经手人 提交 提交人
 关闭人 结案人 谁来 负责的 是谁在 管 记的 记下 记入 录的 补录 填写 填报 上报人 建档 留下的 留底 流转
 这一批 那一批 分别都 直接说 对了 谢谢 可以 可以吗 一下子 我这边 算没算 一并 算进去 含在里面
 原定 原订 预定 预订 计划 原先 原本 本来 打算 拟定 预计 预排 预安排 定在 排在 定的 搬 当初 事实上
 哪一项 哪一天 哪个 两个 两个都 两项 两者 都要 我问的是 只要 想看 而是 我要 要 各是 分别是 想知道呢 告诉我 原计划 登记的 进房日期 入房日期 入驻日期 进驻日期 进房日 入房日 入驻日 进驻日
 来龙去脉 看清 方法 安排 登记 能否 ID id 具体是 多久 几点 什么日子 单子 节点 详细 结果 还有 上述 再 一个 地方 嘛 呀 啊 正在 它们
""".split()
_COHORT_GRAMMAR = re.compile(
    "|".join(sorted(set(_COHORT_WORDS), key=len, reverse=True)) + r"|[\s，。！？；、：,;:.!?（）()‘’“”《》]+"
)
_UNSUPPORTED = re.compile(r"除外|排除|除了|不要|忽略|不含|不包括|仅限|之前|之后|以[前后]|取消|撤销")


def _supported_scope(question, identifier, periods, room_names):
    text = question
    for literal in [identifier, *room_names, *(p.text for p in periods)]:
        if literal:
            text = text.replace(literal, " ")
    if _PLACEMENT.search(question) or re.search(r"计划|原定|预定|实际", question):
        text = without_excluded_date(text)
    if _UNSUPPORTED.search(re.sub(r"已(?:经)?取消", "", text)) or _COHORT_GRAMMAR.sub("", text):
        return False
    return True


def _classify(question):
    identified = _IDENTIFIER.search(question) or _LOCATOR.search(question)
    if (
        _RECEPTION.search(question) or identified and re.search(r"分配|预留|进房|入房|进驻|入驻", question)
    ) and placement_states(question):
        return "receipt_placement"
    if _PLACEMENT.search(question) and (_RECEPTION.search(question) or identified):
        return "receipt_placement"
    if (
        _QUARANTINE.search(question)
        and re.search(r"检[验测]|复[检测]|重测|初测|送检|复验|检了|测了|测过|报告|出单", question)
    ) or (
        identified
        and re.search(r"检[验测]|复[检测]|送检|测了|测过|报告", question)
        and question_focus(question, "quarantine_reports", None)
    ):
        return "quarantine_reports"
    if (_FINDING.search(question) or identified) and (
        _HANDLING.search(question)
        and _EVENT.search(question)
        or re.search(r"处置|处理|结案|异常|复查|更新|留档", question)
        and question_focus(question, "inspection_actions", None)
    ):
        return "inspection_actions"
    return None


def _view(question):
    if _GAP.search(question):
        return "missing"
    if _PENDING.search(question) and not _DONE.search(question):
        return "pending"
    if _DONE.search(question) and not _PENDING.search(question):
        return "completed"
    return "overview"


def _clarify(message):
    return {"answer": message, "clarification": {"title": message}, "results": []}


def _prior_scope(dialogue, access, room_id, chain):
    if not dialogue or not dialogue.get("queryToken"):
        return None
    ref = read_reference(dialogue["queryToken"], access, dialogue_scope=True)
    data = json.loads(ref.request_json)
    if saved := data.get("recordChain"):
        # A room carried only in the preceding text is still part of that answer.
        return saved
    previous = data.get("queryScopes", [])
    # Only an unambiguous, exact subject established by a prior authorized read
    # can resolve "这批". A broad page of returned objects proves no unique identity.
    if len(previous) == 1 and chain and previous[0].get("dataset") == _ROOT[chain]:
        filters = previous[0].get("filters", [])
        if len(filters) == 1 and not previous[0].get("whereRelated"):
            f = filters[0]
            if f.get("op") == "eq" and f.get("field") in {"id", "batchNo"}:
                return {"chain": chain, "identifier": f["value"], "roomId": data.get("roomId"), "view": "overview"}
    return None


def _period(question, today, chain):
    periods = calendar_periods(question, today)
    if not periods:
        return None
    if len(periods) != 1 or periods[0].bound:
        raise ValueError
    event = {"receipt_placement": _RECEPTION, "quarantine_reports": _QUARANTINE, "inspection_actions": _FINDING}[chain]
    # The root date is the cohort criterion. A period on a downstream event
    # (e.g. reporting yesterday) must use the ordinary planner's event date.
    if not re.search(
        re.escape(periods[0].text) + r"(?:内|份|的|实际|已经|里|期间|做的|提交的){0,3}(?:" + event.pattern + r")",
        question,
    ):
        raise ValueError
    return [periods[0].start.isoformat(), periods[0].end.isoformat()]


def _describe(chain, rows, view):
    states = Counter()
    missing = Counter()
    for row in rows:
        states[row["stage"]] += row["n"]
        if row["gap"]:
            missing[row["gap"]] += row["n"]
    if chain == "receipt_placement":
        stages = [("待入房", "项任务"), ("已入房", "项任务"), ("已取消", "项任务"), ("直接取材", "批")]
    elif chain == "quarantine_reports":
        stages = [
            ("已出报告", "次检测"),
            ("待出报告", "次检测"),
            ("报告版本", "份"),
            ("整批已确认完成", "批"),
            ("整批未确认完成", "批"),
        ]
    else:
        stages = [
            ("待处理", "项"),
            ("处理中", "项"),
            ("待复查", "项"),
            ("已结案", "项"),
            ("处置更新", "条"),
            ("结案留档", "条"),
        ]
    if view == "pending":
        stages = [s for s in stages if s[0] in ("待入房", "待出报告", "待处理", "处理中", "待复查")]
    elif view == "completed":
        stages = [s for s in stages if s[0] in ("已入房", "已出报告", "报告版本", "已结案", "结案留档")]
    elif view == "missing":
        return f"有 {sum(missing.values())} 处关联或登记待核对", missing
    return "，".join(
        f"{k} {states[k]} {unit}"
        for k, unit in stages
        if states[k]
        or view != "overview"
        or k in {"已入房", "待入房", "已出报告", "待出报告", "报告版本", "待复查", "已结案"}
    ), missing


def record_chain_answer(
    actor,
    question,
    today,
    *,
    dialogue=None,
    room_id=None,
    intent=None,
    database_path=None,
    progress=None,
):
    """Resolve only a grounded subject. Unsupported qualifiers continue through general planning."""
    chain = _classify(question)
    follows = bool(
        dialogue
        and (
            _FOLLOW.search(question.strip()) or re.search(r"谁|何时|几次|日期|编号|哪天|原定|预定|计划|实际", question)
        )
    )
    if intent is not None:
        if (
            not isinstance(intent, dict)
            or intent.keys() - {"kind", "chain", "identifier", "view"}
            or intent.get("kind") != "record_chain"
            or not isinstance(intent.get("chain"), str)
            or intent["chain"] not in _CHAINS
            or not isinstance(intent.get("view", "overview"), str)
            or intent.get("view", "overview") not in VIEW_PREDICATES
        ):
            return None
        if chain and chain != intent["chain"]:
            return None
        chain = intent["chain"]
    if (not chain and not follows) or _SEPARATE_METRIC.search(question) or _QUALIFIED.search(question):
        return None
    if not chain and (
        len(question) > 30
        or not re.search(
            r"谁|何时|几次|日期|编号|哪天|原定|计划|预定|实际|哪些|哪几|待办|待处理|分配|预留|入驻|进驻|的呢|有没有|没有|缺|几个|批|查|多少|进展|进房|报告|结案|记录",
            question,
        )
    ):
        return None
    with authorized_snapshot(actor, database_path=database_path) as (conn, check, access):
        prior = _prior_scope(dialogue, access, room_id, chain) if follows or _PRONOUN.search(question) else None
        if not chain:
            if not prior or not (
                _ELLIPSIS.fullmatch(question.strip())
                or question_focus(question, prior["chain"], prior.get("identifier"))
            ):
                return None
            chain = prior["chain"]
        inherit = prior if prior and prior["chain"] == chain else {}
        if inherit.get("roomId") and room_id and inherit["roomId"] != room_id:
            return _clarify("前后两次的房间范围不同。要核对哪一间？")
        room_id = room_id or inherit.get("roomId")
        if room_id and chain == "quarantine_reports":
            return _clarify("检疫批次没有登记可核实的饲养间关联。要移除当前房间范围，按检疫批号查询吗？")
        visible_names = []
        if room_id:
            rooms = visible_catalog(DATASETS, access)["rooms"]
            row = conn.execute(f"SELECT name FROM ({rooms.source}) WHERE id=?", (room_id,)).fetchone()
            if not row:
                return _clarify("所选饲养间已不可用，请重新选择。")
            visible_names = [room_id, row["name"]]
        explicit_ids = _LOCATOR.findall(question)
        matches = explicit_ids or [value for value in _IDENTIFIER.findall(question) if value not in visible_names]
        if len(set(matches)) > 1:
            return None
        explicit = matches[0] if matches else None
        supplied = intent.get("identifier") if intent else None
        if supplied is not None and (
            not isinstance(supplied, str)
            or not supplied.strip()
            or supplied not in question
            or len(supplied) > 128
            or explicit
            and supplied != explicit
        ):
            return None
        identifier = explicit or supplied or inherit.get("identifier")
        if not _supported_scope(question, identifier, calendar_periods(question, today), visible_names):
            return None
        if not identifier and not prior and re.search(r"这些|那些", question):
            return None
        if not identifier and _PRONOUN.search(question):
            return _clarify(f"要核对哪一项？请给我{_ROOT_WORD[chain]}。")
        try:
            period = _period(question, today, chain) or inherit.get("period")
        except ValueError:
            return None
        goals = question_focus(question, chain, identifier)
        if (
            chain == "receipt_placement"
            and inherit.get("placementState")
            and re.search(r"这批|该批|这条|这些|那些|它们|其中", question)
            and not any(g.get("placementState") for g in goals)
        ):
            state, label = inherit["placementState"]
            if not goals:
                goals = [{"source": "placement_tasks", "count": True, "fields": []}]
            for goal in goals:
                goal.update(placementState=state, label=label, unit="项" + label + "的进驻任务")
        if not goals and re.search(r"谁|几次|何时|哪天|什么时候|日期|操作人|负责人|记录人", question):
            return None
        view = _view(question)
        if len(goals) > 1 and all(g.get("placementState") for g in goals):
            view = "overview"
        elif view == "overview":
            view = (
                intent.get("view", "overview")
                if intent
                else (inherit.get("view", "overview") if follows and not goals else "overview")
            )
        descriptor = {"chain": chain, "identifier": identifier, "roomId": room_id, "period": period, "view": view}
        if chain == "inspection_actions":
            mentioned = {status for term, status in _STATUS.items() if term in question}
            if len(mentioned) == 1 and not re.search(r"是否|是不是|有没有", question):
                descriptor["findingStatus"] = mentioned.pop()
            elif not mentioned and inherit.get("findingStatus"):
                descriptor["findingStatus"] = inherit["findingStatus"]
        if chain == "quarantine_reports":
            if re.search(r"未整批完成|整批(?:还没|尚未|未)(?:确认)?完成", question):
                descriptor["batchCompleted"] = False
            elif re.search(r"已(?:经)?整批完成|整批已(?:经)?(?:确认)?完成", question):
                descriptor["batchCompleted"] = True
            elif inherit.get("batchCompleted") is not None:
                descriptor["batchCompleted"] = inherit["batchCompleted"]
        definition = chain_definition(descriptor, access)
        if progress:
            progress("read_business_data", "按登记关联核对业务记录")
        rows = totals(conn, check, definition, descriptor)
        if identifier and len({r[k] for r in rows for k in ("firstRoot", "lastRoot")}) > 1:
            return _clarify("该编号对应多条记录，请给我唯一的业务记录 ID。")
        subject = f"{identifier}，" if identifier else ""
        headline, missing = _describe(chain, rows, view)
        results = []
        direct = []
        counts = []
        if goals:
            for goal in goals:
                scoped = {**descriptor, "focus": goal}
                facts = totals(conn, check, definition, scoped)
                page = first_page(conn, check, access, {**scoped, "source": goal["source"]})
                detail_index = len(results) if page["rows"] else None
                if page["rows"]:
                    results.append(page)
                total = sum(r["n"] for r in facts)
                direct.append(direct_answer(goal, page, total))
                if goal["count"] and (rows or not identifier):
                    counts.append((count_result(goal, total, page["label"]), detail_index))
        else:
            for source in definition.sources:
                page = first_page(conn, check, access, {**descriptor, "source": source})
                if page["rows"]:
                    results.append(page)
        if direct and (rows or not identifier):
            answer = subject + "".join(direct)
        elif not rows:
            answer = subject + "当前范围没有可核对的关联记录。"
        else:
            qualifier = "已核实的记录中，" if missing and view != "missing" else ""
            answer = subject + qualifier + headline + "。"
            if results and (identifier or re.search(r"哪些|哪几|哪批|哪条|列出|列一下|编号|批号", question)):
                shown = []
                for result in results:
                    for row in result["rows"][:3]:
                        label = row["rootName"]
                        entry = " · ".join(
                            dict.fromkeys(str(v) for v in (label, row["recordId"], row["stage"], row["detail"]) if v)
                        )
                        if entry and len(shown) < 5:
                            shown.append(entry)
                if shown:
                    answer += "可核对记录包括" + "；".join(shown) + "。"
        gaps = [f"{key} {n} 处" for key, n in missing.items()] if not goals else []
        for goal in goals:
            if not goal["fields"] or not rows:
                continue
            page = next((r for r in results if r["dataset"] == goal["source"]), None)
            if not page:
                gaps.append("该范围缺少可核对的" + "、".join(label for _, label in goal["fields"]))
            else:
                for key, label in goal["fields"]:
                    if any(row.get(key) in (None, "") for row in page["rows"]):
                        gaps.append("有记录未填写" + label)
        if any(g.get("placementState") for g in goals):
            unclear = sum(r["n"] for r in rows if r["source"] == "placement_tasks" and r["stage"] == "待核实")
            if unclear:
                gaps.append(f"另有 {unclear} 项任务的关联、状态或日期待核实")
        if chain == "receipt_placement" and (access.restricted or room_id):
            gaps.append("仅核对当前范围内有目标房间的进驻任务；无法据此判断其他房间或无房间关联的接收记录。")
        if gaps and rows:
            answer += " ".join(gaps) + "。"
        period_label = " 至 ".join(period) if period else None
        evidence = {
            "basis": definition.basis,
            "completeness": "empty" if not rows else "partial" if gaps else "complete",
            "scopeLabels": [s for s in (identifier, period_label) if s],
            "detailMode": "expanded",
        }
        if gaps:
            evidence["missing"] = gaps
        evidence["items"] = [
            {
                "label": r["label"],
                "basis": definition.basis,
                "unit": {
                    "placement_tasks": "项任务",
                    "intake_receipts": "次接收",
                    "intake_batches": "批",
                    "quarantine_batches": "批",
                    "quarantine_tests": "次检测",
                    "quarantine_reports": "份",
                    "inspection_findings": "项异常",
                    "inspection_finding_events": "条事件",
                }[r["dataset"]],
                "resultIndexes": [i],
                **({"period": period_label} if period_label else {}),
            }
            for i, r in enumerate(results)
        ]
        for count_table, detail_index in counts:
            count = count_table["rows"][0]
            evidence["items"].append(
                {
                    "label": count_table["label"],
                    "basis": f"{count['sourceGrain']}。在本次范围内对{count['scope']}全量计数。",
                    "unit": count["unit"],
                    "resultIndexes": [len(results)] + ([detail_index] if detail_index is not None else []),
                    **({"period": period_label} if period_label else {}),
                }
            )
            results.append(count_table)
        if len(goals) == 1 and goals[0].get("placementState"):
            descriptor["placementState"] = [goals[0]["placementState"], goals[0]["label"]]
        token = remember_query(
            {"queryScopes": [], "roomId": room_id, "recordChain": descriptor}, access, None, dialogue_scope=True
        )
        return {
            "answer": answer,
            "evidence": evidence,
            "results": results,
            "_continues": bool(inherit),
            **({"_queryToken": token} if token else {}),
        }


def resolve_chain_room(conn, check, access, question, room, tokens):
    """Release an unmatched implicit room code only after a permitted subject-key match."""
    if not room.mentioned or room.choices or room.conflict or len(tokens) != 1 or tokens[0][1]:
        return room
    if re.search(r"号房|号室", question):
        return room
    ids = list(dict.fromkeys(_LOCATOR.findall(question) or _IDENTIFIER.findall(question)))
    chain = _classify(question)
    if len(ids) != 1 or not chain:
        return room
    token, candidate = tokens[0][0], ids[0].casefold()
    if token not in re.split(r"[_/]", candidate):
        return room
    outside = question.casefold().replace(candidate, " ")
    if re.search(r"(?<![a-z0-9])" + re.escape(token) + r"(?![a-z0-9])", outside):
        return room
    descriptor = {"chain": chain, "identifier": ids[0], "view": "overview"}
    facts = totals(conn, check, chain_definition(descriptor, access), descriptor)
    return RoomResolution() if facts else room
