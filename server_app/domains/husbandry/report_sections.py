"""Ordered output columns shared by preview and XLSX. Identifiers stay on the record for drill-down."""

PERIOD = (("period", "统计期"), ("facilityName", "设施"))
ROOM = (*PERIOD, ("roomName", "饲养间"))
PROJECT = (*ROOM, ("species", "动物种类"), ("iacuc", "IACUC 编号"), ("pi", "项目负责人"))
QUANTITY = (
    ("opening", "期初只数"),
    ("purchased", "购入只数"),
    ("split", "分笼只数"),
    ("transferIn", "转入只数"),
    ("transferOut", "转出只数"),
    ("sampled", "取材只数"),
    ("deaths", "死亡只数"),
    ("theoretical", "理论结余只数"),
    ("registered", "登记结余只数"),
    ("animals", "期末已确认只数"),
    ("difference", "确认减理论只数"),
)
OPERATIONS = (
    ("cageDays", "已知笼日"),
    ("recordedAvgCages", "登记日均笼数"),
    ("recordedDays", "有笼数登记天数"),
    ("recordedMaxCages", "登记最高笼数"),
    ("recordedMaxDate", "登记最高日期"),
    ("avgCages", "完整日平均笼数"),
    ("maxCages", "完整日最高笼数"),
    ("maxDate", "完整日最高日期"),
    ("minCages", "完整日最低笼数"),
    ("minDate", "完整日最低日期"),
    ("completeDays", "笼数完整天数"),
    ("missingDays", "笼数缺报天数"),
    ("cages", "期末笼数"),
    ("animals", "期末已确认只数"),
    ("registered", "登记结余只数"),
    ("piCount", "期内在养负责人组数"),
    ("iacucCount", "期内在养伦理数"),
    ("endPiCount", "期末在养负责人组数"),
    ("endIacucCount", "期末在养伦理数"),
)
RECEIVED = (
    ("receiptCount", "当期接收笔数"),
    ("received", "核实接收只数"),
    ("moved", "关联购入只数"),
    ("isolated", "生物岛兔已知隔离只数"),
    ("missingIsolation", "隔离余量待核笔数"),
    ("arrivalIssues", "期末接收待核笔数"),
)
COVERAGE = (
    ("sheetCount", "数量表张数"),
    ("missingCages", "期末笼数缺报表数"),
    ("missingAnimals", "期末只数待核表数"),
    ("status", "登记情况"),
)
SNAPSHOT = (("date", "日期"), ("dateType", "日期类型"), *PROJECT[1:], ("sheetCount", "数量表张数"))
CAGE_SOURCES = (("originalCages", "原表笼数"), ("derivedCages", "按只折算笼数"))
CHANGES = ("purchased", "split", "transferIn", "transferOut", "sampled", "deaths")


def sections(overview, rooms, species, fridays, daily, projects, arrivals, issues):
    return [
        _section("overview", "设施运行总览", overview, *PERIOD, *OPERATIONS, *RECEIVED, *COVERAGE),
        _section("rooms", "饲养间运行统计", rooms, *ROOM, ("species", "动物种类"), *OPERATIONS, *COVERAGE),
        _section(
            "species",
            "动物种类统计",
            species,
            *PERIOD,
            ("species", "动物种类"),
            *QUANTITY,
            ("cages", "期末笼数"),
            *RECEIVED,
            *COVERAGE,
        ),
        _section(
            "fridays",
            "每周笼位统计",
            fridays,
            *SNAPSHOT,
            ("cages", "笼数"),
            *CAGE_SOURCES,
            ("animals", "只数（月末仅计确认）"),
            ("status", "登记情况"),
        ),
        _section(
            "daily",
            "每日饲养统计",
            daily,
            *SNAPSHOT,
            ("added", "增加只数"),
            ("removed", "减少只数"),
            ("animals", "登记只数"),
            ("cages", "笼数"),
            *CAGE_SOURCES,
            ("status", "登记情况"),
        ),
        _section(
            "projects",
            "伦理项目明细",
            projects,
            *PROJECT,
            *QUANTITY,
            ("cages", "期末笼数"),
            ("originalCages", "期末原表笼数"),
            ("derivedCages", "期末按只折算笼数"),
            ("cageDays", "已知笼日"),
            ("confirmed", "期末确认"),
            ("status", "登记情况"),
            ("sheetId", "数量表编号"),
        ),
        _section(
            "arrivals",
            "接收与入驻核对",
            arrivals,
            *PROJECT,
            ("batchNo", "批次号"),
            ("receiptDate", "实际接收日"),
            ("expectedDate", "入驻参考日期"),
            ("quantity", "当期接收来源只数"),
            ("verified", "实收核实"),
            ("received", "当期核实接收只数"),
            ("purchasedDates", "购入日期"),
            ("moved", "当期关联购入只数"),
            ("isolationDeaths", "隔离死亡只数"),
            ("returned", "退回只数"),
            ("isolationSampled", "隔离取材只数"),
            ("other", "其他处置只数"),
            ("continued", "当期末次确认继续隔离只数"),
            ("remaining", "期末未分配只数"),
            ("isolated", "期末已知隔离只数"),
            ("issue", "核对事项"),
        ),
        _section(
            "issues",
            "数据核对清单",
            issues,
            *PROJECT,
            ("source", "数据来源"),
            ("batchNo", "批次号"),
            ("issue", "核对事项"),
            ("sheetId", "数量表编号"),
        ),
    ]


def _section(key, label, rows, *columns):
    return {"key": key, "label": label, "columns": [{"key": k, "label": title} for k, title in columns], "rows": rows}
