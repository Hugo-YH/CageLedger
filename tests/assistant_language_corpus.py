"""Sealed, independently authored Chinese paraphrases and minimal contrast pairs.

Evaluation day 2026-07-09 (Asia/Shanghai). Every paraphrase and both sides of every
contrast must pass. Expected cells are typed by the scoring oracle, not substring
searches across a serialization. Questions, values and reference queries are test-only.
"""

# Format: immutable fact key, standard wording, colloquial wording, telegraphic wording.
FAMILIES = (
    (
        "pace",
        "7月截至今天实际接收次数与6月同期相比增加几次？",
        "这月收到现在，比上月同天多收了几回货？",
        "实际到货次数，本月迄今减上月同期？",
    ),
    (
        "whole",
        "2026年6月实际接收总笼数比5月整月多几笼？",
        "算完两个整月，六月收的笼比五月多多少？",
        "五六月整月到货笼数，六月净多几笼？",
    ),
    (
        "contribution",
        "截至7月9日，技术服务费对比6月同期净增多少元？按设施列出各自对增量的贡献。",
        "服务费这个月到今天比上个月同样这几天涨了多少？两边设施分别拉高或拉低多少？",
        "技术服务费本月迄今环比同期，净差额、各设施差额。",
    ),
    (
        "pay-june",
        "安禾组2026年6月整月应缴饲养费是多少？",
        "安禾组六月那整月喂养的钱，最后得交多少？",
        "安禾组六月饲养费应缴额？",
    ),
    (
        "two-stocks",
        "安禾组当前在养笼数，请分别按笼位图和已保存数量表列出。",
        "安禾组用了多少笼？笼位图和台账各说一个数，我想对一下。",
        "安禾组在养笼，图上与数量表各多少？",
    ),
    (
        "missing-stock",
        "齐丁组笼位图中当前登记的动物总只数是否完整？列出已知只数和缺填笼数。",
        "齐丁组的笼子里一共几只？有笼没填只数的话把已知的和漏填的分开讲。",
        "齐丁组，图上动物只数已知小计、缺数笼位。",
    ),
    (
        "batch-pending",
        "预约批次 JX-74 对应的进驻任务还有多少条待分配？",
        "JX-74 这批收了以后，还有几个进房任务没分配？",
        "JX-74 批次关联进驻任务，待分配几条？",
    ),
    (
        "batch-moved",
        "JX-74 批次已进驻的动物实际在哪天入房？",
        "这批 JX-74 里已经搬进去的，是哪天真正进的屋？",
        "批次 JX-74 已入房，实际进驻日？",
    ),
    (
        "qt-count",
        "检疫批次 KH-81 关联了多少次检测，含复检？",
        "KH-81 这单隔离加上复测，前后做了几回检测？",
        "KH-81 检测及复检次数？",
    ),
    (
        "qr-nos",
        "检疫批次 KH-81 的检测关联了哪些正式报告编号？",
        "从 KH-81 的检验记录往下找，发出来的正式报告号都有啥？",
        "KH-81，关联检测的已出报告号？",
    ),
    (
        "event-actor",
        "巡检异常 FIX-82 的复查事件由谁记录？",
        "FIX-82 那条异常后来做复查，是谁记的？",
        "异常 FIX-82，复查留档人？",
    ),
    (
        "next-date",
        "从今天起待复查巡检异常最近的复查期限是哪天？",
        "眼下这些没复查的，从今天往后先到期的是哪天？",
        "巡检待复查，下个到期日？",
    ),
    (
        "tied",
        "今天及以后的待复查异常中，最早到期的所有异常编号是什么？并列请全部列出。",
        "还没复查的，接下来最先到期那一拨是哪几条？撞同一天的都算。",
        "待复查，未来最早一日的全部异常编号？",
    ),
    (
        "overdue",
        "截至今天已有复查期限且已逾期的待复查异常有几条？",
        "巡检里该复查还没复查、到昨晚就过期的有多少？",
        "待复查，截止今天之前的过期项数？",
    ),
    (
        "missing-date",
        "待复查的巡检异常有多少条没有登记复查到期日？",
        "还等复查的那堆，几条连要哪天查都没写？",
        "巡检待复查，期限空白几条？",
    ),
    ("zero", "2026年7月2日实际接收过几次？", "七月二号那天真的收过几回货？", "7月2日实际签收次数？"),
    (
        "visible-rooms",
        "我有权限查看的饲养间叫什么名字？",
        "我这个账号能看到哪几个房间，名字给我一下。",
        "可查饲养间名称？",
    ),
    ("page-total", "当前保存的全部站内反馈总数是多少？", "反馈记录翻完所有页到底有多少条？", "站内反馈全量计数？"),
    (
        "group-revise",
        "改按设施统计技术服务单的张数。",
        "钱先搁一边，按各个设施数数有几张服务单吧。",
        "换成单数，仍按设施。",
    ),
    (
        "switch-person",
        "换个话题，实验人员顾辛登记在哪个部门？",
        "说别的吧，帮我看看顾辛的实验人员资料里写的哪个部门。",
        "换题：人员顾辛的部门？",
    ),
    (
        "self-correct",
        "看2026年5月数量表登记的饲养间，改成只看6月，列房间名。",
        "本想看五月的数量表，算了看六月的，都登记在哪些房间？",
        "数量表房间，五月改六月。",
    ),
    (
        "ledger-balance",
        "安禾组截至2026年6月30日的数量表动物只数结余是多少？",
        "六月结束那天，安禾组台账上最后剩下几只？",
        "安禾组六月底数量表，只数结余？",
    ),
    (
        "fund-left",
        "旧台账报销单 BX-93 的未分配金额是多少？",
        "翻翻老账的 BX-93，这笔钱还剩多少没分出去？",
        "历史报销 BX-93，未分配余额？",
    ),
    (
        "disabled",
        "系统账号显示名为雁丙的账号已启用还是已停用？",
        "雁丙那个登录账号现在还开着吗？",
        "账号雁丙，启用状态？",
    ),
    (
        "quality-n",
        "历次数据核查扫描的发现数累加一共有多少条？",
        "数据核查扫了那么几回，把每回报出来的问题数加一起是多少？",
        "数据核查扫描，发现数合计？",
    ),
    (
        "reimb-sum",
        "已交回的报销单登记金额合计多少元？",
        "把交回来的报销单面额全加起来，有多少钱？",
        "单据跟踪，交回报销金额合计？",
    ),
    (
        "service-month",
        "2026年6月技术服务明细单合计金额为多少？",
        "六月整月做技术服务，服务单上记的钱一共多少？",
        "六月技术服务费整月合计？",
    ),
    (
        "pending-week",
        "7306 本周预计到房的动物已经核实多少笼，已核实只数是多少？",
        "7306 这星期会来多少动物？把确定的笼数和只数给我。",
        "7306 本周预计进房，已核实笼、只？",
    ),
)

# Independent context setup turns are genuine asks, never constructed planner state.
PREVIOUS = {
    "group-revise": "技术服务单按设施比较，各设施累计记了多少钱？",
    "switch-person": "安禾组六月的饲养费是多少？",
}
STAFF_CASES = frozenset({"visible-rooms", "visible-sheets"})
HARD = frozenset(
    {"missing-stock", "missing-date", "zero", "visible-rooms", "visible-sheets", "page-total", "pending-week"}
)

# Two near-identical user requests per pair, differing in the decisive semantic slot.
# Left and right have distinct answers, even when both derive from one physical dataset.
PAIRS = (
    ("day-count", "7月3日实际到货几次？", "day-cages", "7月3日实际到货几笼？"),
    ("month-receipts", "这个月截至今天接收几次？", "prev-receipts", "上个月截至同期接收几次？"),
    ("pay-june", "安禾组六月应缴饲养费是多少？", "gross-june", "安禾组六月产生饲养费是多少？"),
    (
        "service-july-to-date",
        "技术服务费七月截至9日合计多少元？",
        "service-june-to-date",
        "技术服务费六月截至9日合计多少元？",
    ),
    ("service-month", "六月技术服务费整月合计多少？", "service-june-to-date", "六月技术服务费截至9日合计多少？"),
    ("stock-map", "安禾组按笼位图有几笼？", "stock-ledger", "安禾组按数量表有几笼？"),
    ("stock-map", "安禾组按笼位图有几笼？", "animal-map", "安禾组按笼位图有几只？"),
    (
        "batch-pending",
        "批次 JX-74 的进驻任务中待分配的有几条？",
        "batch-active",
        "批次 JX-74 的进驻任务中已进驻的有几条？",
    ),
    (
        "batch-planned",
        "批次 JX-74 已进驻的任务计划进房日期是哪天？",
        "batch-moved",
        "批次 JX-74 已进驻的任务实际进房日期是哪天？",
    ),
    ("qt-count", "检疫批次 KH-81 的检测记录共有多少条？", "qr-count", "检疫批次 KH-81 的报告记录共有多少条？"),
    ("event-actor", "异常 FIX-82 的复查事件由谁登记？", "closed-actor", "异常 FIX-82 的结案事件由谁登记？"),
    ("next-date", "今天起待复查的异常最早到期日是哪天？", "last-date", "今天起待复查的异常最晚到期日是哪天？"),
    ("overdue", "待复查且复查期限已过的异常有几条？", "future-n", "待复查且复查期限未到的异常有几条？"),
    ("missing-date", "待复查且没填期限的异常有几条？", "known-date", "待复查且有填期限的异常有几条？"),
    ("page-total", "全部模块的站内反馈有多少条？", "reports-total", "仅报表模块的站内反馈有多少条？"),
    ("fund-left", "历史报销 BX-93 未分配金额是多少？", "fund-used", "历史报销 BX-93 已分配金额是多少？"),
    ("quality-n", "历次核查扫描记录的发现数合计多少？", "quality-max", "历次核查扫描记录的发现数最大多少？"),
    ("reimb-sum", "回交的报销单一共多少钱？", "reimb-count", "回交的报销单一共多少张？"),
    ("visible-sheets", "我的授权饲养间共有几张数量统计表？", "visible-rooms-n", "我的授权饲养间共有几个饲养间？"),
    ("quality-scans", "数据核查一共扫描了几次？", "quality-n", "数据核查一共发现了几条？"),
)

# Each cell of the reference output must be evidenced, not inferred from a raw row count.
# For comparisons/dual sources the main result must lead, with component facts attributable
# to correct source, period, unit or group in visible text and/or structured evidence.
# Header/detail tables alone cannot pass the lead. Ties require all tied IDs; missing values
# must be explicitly unknown, and zero must have a count unit. Counts cannot come from a
# page length. It is legitimate to count distinct unique row keys over the full query.
# Array literals below are independently checked against the synthetic SQL sources.
GOLD = {
    "pace": ("intake_receipts", "delta", (2, 4, 2)),
    "whole": ("intake_receipts", "delta", (8, 21, 13)),
    "contribution": ("technical_service_rows", "drivers", (27, 35, -8)),
    "pay-june": ("feeding_fee_monthly", "yuan", (31.82,)),
    "two-stocks": ("occupancies+quantity_rows", "two", (3, 5)),
    "missing-stock": ("occupancies", "partial", (6, 1)),
    "batch-pending": ("placement_tasks", "count", (2,)),
    "batch-moved": ("placement_tasks", "date", ("2026-07-05",)),
    "qt-count": ("quarantine_tests", "count", (3,)),
    "qr-nos": ("quarantine_reports", "list", ("RPT-64", "RPT-65")),
    "event-actor": ("inspection_finding_events", "list", ("唐秋",)),
    "next-date": ("inspection_findings", "date", ("2026-07-11",)),
    "tied": ("inspection_findings", "list", ("FX-A71", "FX-B72")),
    "overdue": ("inspection_findings", "count", (2,)),
    "missing-date": ("inspection_findings", "count", (1,)),
    "zero": ("intake_receipts", "count", (0,)),
    "visible-rooms": ("rooms", "list", ("7306",)),
    "page-total": ("feedback", "count", (63,)),
    "group-revise": ("technical_service_sheets", "groups", (("zhujiang", 3), ("bioisland", 4))),
    "switch-person": ("researchers", "list", ("装备部",)),
    "self-correct": ("quantity_sheets", "list", ("7306",)),
    "ledger-balance": ("quantity_rows", "animals", (23,)),
    "fund-left": ("legacy_reimbursement_claims", "yuan", (17.53,)),
    "disabled": ("system_users", "bool", (False,)),
    "quality-n": ("data_quality_scans", "count", (34,)),
    "reimb-sum": ("billing_reimbursement_forms", "yuan", (153.09,)),
    "service-month": ("technical_service_sheets", "yuan", (157.0,)),
    "pending-week": ("room_arrivals", "partial-arrivals", (6, None)),
    "day-count": ("intake_receipts", "count", (2,)),
    "day-cages": ("intake_receipts", "cages", (6,)),
    "month-receipts": ("intake_receipts", "count", (4,)),
    "prev-receipts": ("intake_receipts", "count", (2,)),
    "gross-june": ("feeding_fee_monthly", "yuan", (41.39,)),
    "service-july-to-date": ("technical_service_rows", "yuan", (114.0,)),
    "service-june-to-date": ("technical_service_rows", "yuan", (87.0,)),
    "stock-map": ("occupancies", "cages", (3,)),
    "stock-ledger": ("quantity_rows", "cages", (5,)),
    "animal-map": ("occupancies", "animals", (18,)),
    "batch-active": ("placement_tasks", "count", (1,)),
    "batch-planned": ("placement_tasks", "date", ("2026-07-04",)),
    "qr-count": ("quarantine_reports", "count", (2,)),
    "closed-actor": ("inspection_finding_events", "list", ("陆竹",)),
    "last-date": ("inspection_findings", "date", ("2026-07-20",)),
    "future-n": ("inspection_findings", "count", (3,)),
    "known-date": ("inspection_findings", "count", (5,)),
    "reports-total": ("feedback", "count", (45,)),
    "fund-used": ("legacy_reimbursement_claims", "yuan", (9.08,)),
    "quality-max": ("data_quality_scans", "count", (16,)),
    "reimb-count": ("billing_reimbursement_forms", "count", (2,)),
    "visible-sheets": ("quantity_sheets", "count", (3,)),
    "visible-rooms-n": ("rooms", "count", (1,)),
    "quality-scans": ("data_quality_scans", "count", (4,)),
}

# Frozen synonyms and normalization. Numerals cannot be extracted from IDs, dates, printed
# subscripts or larger numbers. Boolean negation is semantic, not name/label substring matching.
SYNONYMS = {
    "false": (
        "停用",
        "禁用",
        "未启用",
        "不启用",
        "为否",
        "已关闭",
        "不能登录",
        "不可登录",
        "无法登录",
        "没有启用",
        "不再启用",
    ),
    "unknown": (
        "未核实",
        "待核实",
        "待核对",
        "缺项",
        "未登记",
        "缺少",
        "未填",
        "缺填",
        "无法核实",
        "不完整",
        "尚未核实",
        "不能确定",
    ),
    "zhujiang": ("珠江新城", "珠江", "zhujiang"),
    "bioisland": ("生物岛", "bioisland"),
    "current": ("本月", "这个月", "7月", "07月", "2026-07"),
    "previous": ("上月", "上个月", "6月", "06月", "2026-06"),
    "occupancies": ("笼位图", "笼位", "占用"),
    "quantity_rows": ("数量表", "数量统计表", "统计表", "台账", "已保存"),
    "cages": ("笼", "笼卡"),
    "animals": ("只", "头"),
    "yuan": ("元", "¥", "￥", "人民币"),
    "count": ("条", "次", "回", "份", "笔", "名", "间", "项", "张", "个", "人", "批", "笼", "条记录"),
}
