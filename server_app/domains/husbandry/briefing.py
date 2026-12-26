"""One print-ready operations summary. All numbers come from the same full-scope overview."""

from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

from .report_daily import FACILITIES

# Each line pairs eight headers with eight underlying fields. Never turn unknowns into zeros.
_BANDS = (
    (
        "01   饲养负荷    ·    按每天的结余汇总，部分登记日只含已知小计",
        ("已知笼日", "日均笼数", "最高笼数", "峰值日期", "笼数 P95", "已知只日", "日均只数", "最高只数"),
        (
            "cageDays",
            "recordedAvgCages",
            "recordedMaxCages",
            "recordedMaxDate",
            "p95Cages",
            "animalDays",
            "recordedAvgAnimals",
            "recordedMaxAnimals",
        ),
    ),
    (
        "02   在养与服务    ·    存栏取截止日，服务范围按期内有正余额的项目去重",
        ("期末笼数", "登记只数", "已确认只数", "在养房间", "在养物种", "负责人组", "在养伦理数", "期末伦理数"),
        ("cages", "registered", "animals", "roomCount", "speciesCount", "piCount", "iacucCount", "endIacucCount"),
    ),
    (
        "03   到货与入驻    ·    各按实际发生日计入，接收与购入可能跨月",
        (
            "到货单数",
            "到货笔数",
            "已知到货只数",
            "未收齐单到货笔数",
            "核实接收笔数",
            "核实接收只数",
            "关联购入只数",
            "接收待核笔数",
        ),
        (
            "deliveryOrders",
            "deliveryCount",
            "delivered",
            "openDeliveries",
            "verifiedDeliveries",
            "received",
            "moved",
            "arrivalIssues",
        ),
    ),
    (
        "04   数量表增减    ·    只汇总按只登记的项目，转入与转出分列",
        ("按只记录表数", "购入只数", "分笼只数", "转入只数", "转出只数", "取材只数", "死亡只数", "增减待核表数"),
        (
            "movementSheets",
            "purchased",
            "split",
            "transferIn",
            "transferOut",
            "sampled",
            "deaths",
            "uncategorizedSheets",
        ),
    ),
    (
        "05   数据完整性    ·    依据已有表可计算的每日结余，含结转，不代表盘点次数",
        (
            "统计天数",
            "有笼数天数",
            "笼数完整天数",
            "有只数天数",
            "只数完整天数",
            "期末表数",
            "已确认表数",
            "重复表待核",
        ),
        (
            "calendarDays",
            "recordedDays",
            "completeDays",
            "animalRecordedDays",
            "animalCompleteDays",
            "closingSheets",
            "confirmedSheets",
            "duplicateSheets",
        ),
    ),
)
_STYLES = {
    "title": ("153954", "FFFFFF", 16),
    "band": ("205675", "FFFFFF", 11),
    "label": ("E6F0F7", "254B65", 10),
    "value": ("F5F9FC", "133753", 12),
    "note": ("FFFFFF", "455E70", 10),
}


def _line(sheet, make_cell, row_number, values, style, height):
    background, color, size = _STYLES[style]
    single = len(values) == 1
    if single:
        sheet.merged_cells.add(f"A{row_number}:H{row_number}")
    sheet.row_dimensions[row_number].height = height
    cells = []
    for value in values:
        cell = make_cell(sheet, value)
        cell.font = Font(name="Microsoft YaHei", size=size, bold=style != "note", color=color)
        cell.fill = PatternFill("solid", fgColor=background)
        cell.alignment = Alignment(
            horizontal="left" if single else "center", vertical="center", wrap_text=True, indent=1 if single else 0
        )
        if type(value) is int:
            cell.number_format = "#,##0"
        cells.append(cell)
    sheet.append(cells)


def write_briefing(book, report, make_cell):
    filters = report.get("filters", {})
    period = report["period"]
    overview = next(part["rows"] for part in report["sections"] if part["key"] == "overview")
    scope = filters.get("facility") or "all"
    current = next(row for row in overview if row["facility"] == scope and row["period"] == period)
    sheet = book.create_sheet("运行简报")
    sheet.sheet_view.showGridLines = False
    sheet.print_options.horizontalCentered = True
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = Worksheet.PAPERSIZE_A4
    sheet.page_setup.fitToWidth = sheet.page_setup.fitToHeight = 1
    for column in range(1, 9):
        sheet.column_dimensions[get_column_letter(column)].width = 19
    region = FACILITIES.get(scope, scope) if scope != "all" else "全部设施"
    parts = [
        region,
        report.get("roomLabel") or filters.get("roomId"),
        filters.get("species"),
        filters.get("pi"),
        filters.get("iacuc"),
    ]
    context = "   /   ".join(str(v) for v in parts if v)
    _line(sheet, make_cell, 1, [f"饲养运行简报    {period}      截至 {report['asOf']}"], "title", 34)
    _line(sheet, make_cell, 2, [context], "note", 28 if len(context) < 65 else 56)
    row_number = 3
    for heading, labels, keys in _BANDS:
        _line(sheet, make_cell, row_number, [heading], "band", 23)
        _line(sheet, make_cell, row_number + 1, labels, "label", 22)
        _line(sheet, make_cell, row_number + 2, [current[key] for key in keys], "value", 26)
        row_number += 3
    notes = [
        report["insights"]["comparison"],
        report["insights"]["peak"],
        "笼日、只日分别累加每日已知笼数、登记只数。日均各除以有相应记录的天数。P95 取笼数完整日从低到高第 ⌈0.95 × 天数⌉ 项。",
        "到货按现场登记，缺失时仅取核实量。未收齐的订单仅列已发生的到货。预约量和打印张数均不推算实收。",
        f"缺只数的到货 {current['unquantifiedDeliveries']} 笔，登记与核实不符 {current['deliveryMismatches']} 笔。另有 {report['undatedReceipts']} 笔接收缺日期，未计入当期到货。",
        "生物岛已识别的非豚鼠按一只一笼折算。空白表示无可用值，零表示已知为零。隔离余量另列，详见接收与入驻核对。",
    ]
    for index, note in enumerate(notes, row_number):
        _line(sheet, make_cell, index, [note], "note", 24 if len(note) < 76 else 36)
    sheet.close()
