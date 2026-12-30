"""One printable monthly block per room, based only on the verified report snapshot."""

import re
import unicodedata
from datetime import date
from zipfile import ZipFile

from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.properties import PageSetupProperties
from openpyxl.worksheet.worksheet import Worksheet

from .ledger import INCOMING, OUTGOING
from .room_monthly import LAYOUT

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_RULE = Side(style="thin", color="454F5B")
_GRID = Border(left=_RULE, right=_RULE, top=_RULE, bottom=_RULE)
_BLUE = PatternFill("solid", fgColor="DCE9F7")
_GREEN = PatternFill("solid", fgColor="DFEFD8")
_TOTAL = PatternFill("solid", fgColor="F0F4F9")
_CENTER = Alignment(horizontal="center", vertical="center", wrap_text=True)
_LEFT = Alignment(horizontal="left", vertical="center", wrap_text=True)
_NORMAL = Font(name="宋体", size=12)
_BOLD = Font(name="宋体", size=12, bold=True)
_TITLE = Font(name="宋体", size=24, bold=True)


def _filename(prefix, name, taken):
    # Never use a room name as a path, even inside the ZIP. Leave space for a suffix and extension.
    text = unicodedata.normalize("NFC", name)
    text = "".join(c for c in text if not unicodedata.category(c).startswith("C"))
    text = re.sub(r'[\\/:*?"<>|]', "_", text)
    text = text.encode()[:128].decode("utf-8", "ignore").strip(" .") or "房间待核对"
    stem = f"{prefix} {text}"
    filename = f"{stem}.xlsx"
    n = 1
    while filename.casefold() in taken:
        n += 1
        filename = f"{stem}（{n}）.xlsx"
    taken.add(filename.casefold())
    return filename


def _options(report, body):
    rooms = report["roomReports"]
    if not rooms:
        raise ValueError("所选范围没有已保存的数量统计表")
    if not report["inventoryDays"]:
        raise ValueError("饲养月报表仅支持已结束的月份")
    archive = body.get("archive", False)
    if not isinstance(archive, bool) or "inventoryDays" in body:
        raise ValueError("请核对月报格式，盘点日统一取每个周五和月末")
    return {"layout": LAYOUT, "archive": archive, "inventoryDays": report["inventoryDays"]}


def room_download(report, body, folder, writer):
    options = _options(report, body)
    rooms = report["roomReports"]
    end = date.fromisoformat(report["asOf"])
    period = f"（{end.year}年{end.month}月）"
    taken = set()
    part = folder / "room.xlsx"

    def build(room):
        name = _filename(f"饲养月报表-{room['facilityName']}{period}", room.get("displayName", room["name"]), taken)
        writer(report, part, room=room, options=options)
        return name

    if len(rooms) == 1:
        return part, build(rooms[0]), XLSX, options
    path = folder / "rooms.zip"
    facilities = "、".join(dict.fromkeys(room["facilityName"] for room in rooms))
    with ZipFile(path, "w") as bundle:
        for room in rooms:
            name = build(room)
            bundle.write(part, name)
    return path, f"饲养月报表-{facilities}{period} {len(rooms)}个饲养间.zip", "application/zip", options


def _sum_formula(index, last):
    col = get_column_letter(index)
    target = f"{col}5:{col}{last}"
    return f'=IF(COUNT({target})=0,"",SUM({target}))'


def write_room(book, report, room, options, literal):
    rows = room["rows"]
    if len(rows) > 1_048_576 - 7:
        raise ValueError("月报明细超过单张 Excel 工作表上限")
    end = date.fromisoformat(report["asOf"])
    days = options["inventoryDays"]
    widths = (7, 14, 16, 17, *([12] * (len(days) - 1)), 21, 8, 8, 8, 8, 8, 8, 40, 17)
    last_col = len(widths)
    end_col = get_column_letter(last_col)
    notes_col = get_column_letter(last_col - 1)
    change_start = get_column_letter(5 + len(days))
    change_end = get_column_letter(last_col - 2)
    sheet = book.create_sheet("月报表")
    sheet.sheet_view.showGridLines = False
    sheet.freeze_panes = "E5"
    sheet.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = Worksheet.PAPERSIZE_A4
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    sheet.print_title_rows = "1:4"
    last = 4 + len(rows)
    sheet.print_area = f"A1:{end_col}{last + 2}"
    for col, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(col)].width = width
    sheet.column_dimensions["B"].hidden = options["archive"] or room["name"].strip() == "临时间"
    for area in (
        f"A1:{end_col}1",
        "A2:D2",
        f"E2:{end_col}2",
        "A3:A4",
        "B3:B4",
        "C3:C4",
        "D3:D4",
        f"E3:{get_column_letter(4 + len(days))}3",
        f"{change_start}3:{change_end}3",
        f"{notes_col}3:{notes_col}4",
        f"{end_col}3:{end_col}4",
        f"A{last + 1}:D{last + 1}",
        f"{change_end}{last + 2}:{end_col}{last + 2}",
    ):
        sheet.merged_cells.add(area)

    def line(number, values, height=25, font=_NORMAL, fill=None, grid=True):
        sheet.row_dimensions[number].height = height
        cells = []
        for index, value in enumerate(values, 1):
            cell = literal(sheet, value)
            if number == last + 1 and index >= 5 and index != last_col - 1:
                # Only these program-owned formulas may be executable.
                cell.value = _sum_formula(index, last)
            cell.font = font
            cell.alignment = _LEFT if number == last + 3 else _CENTER
            if grid:
                cell.border = _GRID
            if fill:
                cell.fill = _GREEN if index == last_col and number in (3, 4) else fill
            if isinstance(value, date):
                cell.number_format = 'm"月"d"日（月末）"' if value == end else 'm"月"d"日"'
            cells.append(cell)
        sheet.append(cells)

    title = "屏障区饲养月报表" if room["facility"] == "zhujiang" else "饲养月报表"
    line(1, [title], 42, _TITLE, grid=False)
    line(
        2,
        [
            f"{end.year}年{end.month}月",
            None,
            None,
            None,
            f"{room['facilityName']}　{room.get('displayName', room['name'])}",
        ],
        26,
        _BOLD,
        grid=False,
    )
    line(
        3,
        [
            "序号",
            "所在笼架",
            "项目负责人",
            "IACUC编号",
            "每周笼位数（笼）",
            *([None] * (len(days) - 1)),
            "动物数量变化（只）",
            *([None] * 5),
            "备注",
            f"{end:%Y/%m/%d}\n总只数",
        ],
        27,
        _BOLD,
        _BLUE,
    )
    line(4, [None] * 4 + [end.replace(day=d) for d in days] + [*INCOMING, *OUTGOING, None, None], 26, _BOLD, _BLUE)

    # Register the two repeated body styles once per workbook. Copy only
    # blank cells; values still go through the same literal and length checks.
    def template(alignment):
        cell = literal(sheet, None)
        cell.font = _NORMAL
        cell.alignment = alignment
        cell.border = _GRID
        return cell

    centered, note = template(_CENTER), template(_LEFT)

    for index, row in enumerate(rows, 1):
        values = [
            index,
            None,
            row["pi"],
            row["iacuc"],
            *(row["days"][d - 1] for d in days),
            *row["movements"],
            row["notes"],
            row["closing"],
        ]
        height = 20 * max(1, sum(1 + len(s) // 17 for s in row["notes"].splitlines()), 1 + len(row["pi"]) // 7)
        sheet.row_dimensions[index + 4].height = min(408, max(26, height))
        sheet.append(
            [
                literal(sheet, value, template=note if col == last_col - 1 else centered)
                for col, value in enumerate(values, 1)
            ]
        )
    line(last + 1, ["合计"] + [None] * (last_col - 1), 27, _BOLD, _TOTAL)
    line(last + 2, [None] * (last_col - 3) + ["填表人：____________"], 28, grid=False)
    if not options["archive"]:
        sheet.merged_cells.add(f"A{last + 3}:{end_col}{last + 3}")
        line(
            last + 3,
            [
                "填写说明　每个周五及月末盘点，重合只列一次。增减按只登记，转入来源见备注。合计只计已知数量。存档打印时隐藏笼架栏和本说明。"
            ],
            34,
            grid=False,
        )
    sheet.close()
