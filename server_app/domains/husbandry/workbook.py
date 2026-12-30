"""Stream the same sections used by the preview to a private, caller-owned XLSX file."""

from contextlib import suppress
from copy import copy
from unicodedata import east_asian_width

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from server_app.performance import measure_stage
from server_app.shared.xlsx import set_literal_cell

from .briefing import write_briefing
from .ledger import last_date
from .monthly_cages import VIEW as MONTHLY_CAGES
from .report_daily import FACILITIES
from .room_workbook import write_room

_DATA_ROWS = 1_048_576 - 1  # Reserve a header on every sheet, including continuations.
_TITLE = Font(name="Microsoft YaHei", size=10, bold=True, color="FFFFFF")
_FILL = PatternFill("solid", fgColor="135467")
_CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
_WIDTHS = {"issue": 58, "status": 40, "pi": 24, "iacuc": 25, "roomName": 22, "batchNo": 24}


def _cell(sheet, value, *, template=None):
    # openpyxl truncates long strings silently and includes the full value in some errors.
    if isinstance(value, str) and (len(value) > 32_767 or ILLEGAL_CHARACTERS_RE.search(value)):
        raise ValueError("饲养统计中存在超长文本或无效字符，请核对后导出")
    return set_literal_cell(copy(template) if template is not None else WriteOnlyCell(sheet), value)


def _data_cell(sheet, key, value):
    if isinstance(value, str):
        return _cell(sheet, value)
    if value is not None and key in ("cageShare", "animalShare", "share"):
        cell = WriteOnlyCell(sheet, value=value)
        cell.number_format = "0.0%"
        return cell
    if value is not None and key in ("recordedAvgCages", "avgCages", "recordedAvgAnimals", "average"):
        cell = WriteOnlyCell(sheet, value=value)
        cell.number_format = "#,##0"
        return cell
    return value


def _new_sheet(book, section, number):
    suffix = f"（{number}）" if number > 1 else ""
    sheet = book.create_sheet(section["label"][: 31 - len(suffix)] + suffix)
    sheet.freeze_panes = "B2"
    sheet.sheet_view.showGridLines = True
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.print_title_rows = "1:1"
    sheet.row_dimensions[1].height = 30
    headings = []
    for index, col in enumerate(section["columns"], 1):
        width = sum(2 if east_asian_width(char) in "WFA" else 1 for char in col["label"])
        sheet.column_dimensions[get_column_letter(index)].width = max(_WIDTHS.get(col["key"], 14), width + 5)
        cell = _cell(sheet, col["label"])
        cell.font, cell.fill, cell.alignment = _TITLE, _FILL, _CENTER
        headings.append(cell)
    sheet.append(headings)
    return sheet


def _finish(sheet, end_column, count):
    sheet.auto_filter.ref = f"A1:{end_column}{count + 1}"
    sheet.close()


def _write_section(book, section):
    keys = [column["key"] for column in section["columns"]]
    end_column = get_column_letter(len(keys))
    number, count = 1, 0
    sheet = _new_sheet(book, section, number)
    for row in section["rows"]:
        if count == _DATA_ROWS:
            _finish(sheet, end_column, count)
            number, count = number + 1, 0
            sheet = _new_sheet(book, section, number)
        # Numeric values stay numeric. A missing registration stays blank, including on subtotal rows.
        sheet.append([_data_cell(sheet, key, row.get(key)) for key in keys])
        count += 1
    _finish(sheet, end_column, count)


def _monthly_scope(report):
    options = {r["id"]: f"{r['facilityName']} · {r.get('displayName', r['name'])}" for r in report["options"]["rooms"]}
    filters = report["filters"]
    facilities = "、".join(FACILITIES.get(code, FACILITIES[""]) for code in filters["facilities"])
    rooms = "、".join(options.get(key, "房间待核对") for key in filters["roomIds"])
    return f"{facilities or '全部设施'}    /    {rooms or '全部饲养间'}"


def _write_monthly_trends(book, report):
    # Dates across columns keep the sheet at most 32 columns wide, independent of the PI count.
    sheet = book.create_sheet("逐日趋势")
    sheet.freeze_panes = "B5"
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.print_title_rows = "1:4"
    sheet.row_dimensions[1].height = 28
    header = ["项目负责人 / 指标", *(f"{report['period']}-{day:02d}" for day in range(1, len(report["days"]) + 1))]
    cells = []
    for index, label in enumerate(header, 1):
        sheet.column_dimensions[get_column_letter(index)].width = 30 if index == 1 else 14
        cell = _cell(sheet, label)
        cell.font, cell.fill, cell.alignment = _TITLE, _FILL, _CENTER
        cells.append(cell)
    sheet.append(cells)
    sheet.append(["已知在养笼数合计", *report["days"]])
    sheet.append(["有笼数的表数", *report["coverage"]])
    sheet.append(["缺笼数的表数", *(report["sheetCount"] - n for n in report["coverage"])])
    for row in report["principals"]:
        sheet.append([_cell(sheet, row["pi"] or "负责人待核对"), *row["days"]])
    _finish(sheet, get_column_letter(len(header)), 3 + len(report["principals"]))


def _write_monthly(book, report):
    if len(report["principals"]) > _DATA_ROWS - 5:
        raise ValueError("负责人数量超过单张 Excel 工作表上限，请缩小筛选范围")
    sheet = book.create_sheet("负责人汇总")
    sheet.freeze_panes = "B7"
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.print_title_rows = "1:6"
    for key in "ABCDE":
        sheet.column_dimensions[key].width = 30 if key == "A" else 18

    def line(values, *, heading=False):
        cells = [_cell(sheet, value) for value in values]
        if heading:
            for cell in cells:
                cell.font, cell.fill = _TITLE, _FILL
        for cell in cells:
            cell.alignment = _CENTER
        sheet.append(cells)

    notes = [
        f"{report['period']} 月度在养笼数    截至 {report['asOf']}",
        _monthly_scope(report),
        f"数量表 {report['sheetCount']} 张    有记录 {report['recordedDays']} 天    其中部分登记 {report['partialDays']} 天",
        "兔、犬、猴缺笼数时按一只一笼补算。日均按有记录的天数计算，空白表示无记录。",
    ]
    for index, text in enumerate(notes, 1):
        sheet.merged_cells.add(f"A{index}:E{index}")
        sheet.row_dimensions[index].height = 26 if index != 2 else min(408, max(26, 18 * (1 + len(text) // 42)))
        line([text], heading=index == 1)
    closing_label = "月末笼数" if report["asOf"] == last_date(report["period"]) else "截止日笼数"
    line(["项目负责人", "日均笼数", closing_label, "已知笼日", "笼日占比"], heading=True)
    keys = ("average", "closing", "cageDays", "share")
    total_share = _data_cell(sheet, "share", 1 if report["cageDays"] else None)
    sheet.append([_cell(sheet, "合计"), *(_data_cell(sheet, k, report[k]) for k in keys[:-1]), total_share])
    for row in report["principals"]:
        sheet.append([_cell(sheet, row["pi"] or "负责人待核对"), *(_data_cell(sheet, k, row[k]) for k in keys)])
    sheet.close()
    _write_monthly_trends(book, report)


@measure_stage("document.xlsx")
def write_workbook(report, path, *, room=None, options=None):
    book = Workbook(write_only=True)
    book.properties.title = f"{report.get('period', '')} 饲养统计"
    book.properties.creator = "CageLedger"
    try:
        if room is not None:
            write_room(book, report, room, options, _cell)
        elif report.get("view") == MONTHLY_CAGES:
            _write_monthly(book, report)
        else:
            write_briefing(book, report, _cell)
            for section in report["sections"]:
                _write_section(book, section)
        book.save(path)
    except BaseException:
        # Workbook.close alone leaves write-only XML in the process temp directory until exit.
        for sheet in book.worksheets:
            if not sheet.closed:
                with suppress(Exception):
                    sheet.close()
            if sheet._writer is not None:
                with suppress(FileNotFoundError):
                    sheet._writer.cleanup()
        raise
    finally:
        book.close()
