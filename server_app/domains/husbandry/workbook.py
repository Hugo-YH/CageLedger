"""Stream the same sections used by the preview to a private, caller-owned XLSX file."""

from contextlib import suppress
from unicodedata import east_asian_width

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from server_app.performance import measure_stage
from server_app.shared.xlsx import set_literal_cell

from .briefing import write_briefing

_DATA_ROWS = 1_048_576 - 1  # Reserve a header on every sheet, including continuations.
_TITLE = Font(name="Microsoft YaHei", size=10, bold=True, color="FFFFFF")
_FILL = PatternFill("solid", fgColor="135467")
_CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
_WIDTHS = {"issue": 58, "status": 40, "pi": 24, "iacuc": 25, "roomName": 22, "batchNo": 24}


def _cell(sheet, value):
    # openpyxl truncates long strings silently and includes the full value in some errors.
    if isinstance(value, str) and (len(value) > 32_767 or ILLEGAL_CHARACTERS_RE.search(value)):
        raise ValueError("饲养统计中存在超长文本或无效字符，请核对后导出")
    return set_literal_cell(WriteOnlyCell(sheet), value)


def _data_cell(sheet, key, value):
    if isinstance(value, str):
        return _cell(sheet, value)
    if value is not None and key in ("cageShare", "animalShare"):
        cell = WriteOnlyCell(sheet, value=value)
        cell.number_format = "0.0%"
        return cell
    if value is not None and key in ("recordedAvgCages", "avgCages", "recordedAvgAnimals"):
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


@measure_stage("document.xlsx")
def write_workbook(report, path):
    book = Workbook(write_only=True)
    book.properties.title = f"{report.get('period', '')} 饲养统计"
    book.properties.creator = "CageLedger"
    try:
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
