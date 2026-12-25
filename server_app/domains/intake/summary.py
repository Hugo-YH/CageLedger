"""Word reception notes following the historical date / room / reservation blocks."""

import re
from collections import defaultdict
from copy import deepcopy
from datetime import date
from io import BytesIO
from pathlib import Path

from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor
from docx.text.paragraph import Paragraph

from server_app.performance import measure_stage
from server_app.repositories.person_names import split_person_names

from . import repository
from .reporting import known_text, project_batches
from .strain_standard import abbreviate_supplier

DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
STATUS_LABELS = {
    "draft": "草稿",
    "pending_print": "未打印",
    "pending_receipt": "待接收",
    "printed": "已打印",
    "received": "已接收",
}
TEMPLATE = Path(__file__).resolve().parents[2] / "resources" / "intake" / "reception-summary.docx"
FONT_NAME = "微软雅黑"
# Keep the VI reference hues (#222962 / #F16901), with lower saturation and higher lightness.
ROOM_FILL = "CED1E9"
BATCH_FILL = "F3D8C4"
SUPPLIER_PRIORITY = {"江苏集萃": 0, "广东药康": 1}


def validate_interval(start_date, end_date):
    for value in (start_date, end_date):
        if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            raise ValueError("请选择有效的开始日期和结束日期")
        try:
            date.fromisoformat(value)
        except ValueError as exc:
            raise ValueError("请选择有效的开始日期和结束日期") from exc
    if start_date > end_date:
        raise ValueError("开始日期不能晚于结束日期")


def snapshot(conn, start_date, end_date):
    validate_interval(start_date, end_date)
    batches = repository.list_summary_batches(conn, start_date, end_date)
    if not batches:
        raise ValueError("所选日期区间没有预约接收批次，请调整日期后重试")
    return {"startDate": start_date, "endDate": end_date, "batches": project_batches(conn, batches)}


def text(value):
    # Preserve user text and line breaks; omit only characters XML cannot represent.
    return re.sub(
        r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", "", str(value if value is not None else "")
    ).strip()


def field(value):
    return text(value) or "未填写"


def supplier_sort_key(batch):
    # Group known full names and aliases together without changing displayed text.
    supplier = abbreviate_supplier(text(batch.get("supplier")))
    return SUPPLIER_PRIORITY.get(supplier, 2), not bool(supplier), supplier


def paragraph(document, value, *, bold=False, size=12, after=0, keep_next=False):
    p = document.add_paragraph()
    p.paragraph_format.space_after = Pt(after)
    p.paragraph_format.line_spacing = Pt(max(16, size * 1.25))
    p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.AT_LEAST
    p.paragraph_format.keep_together = True
    p.paragraph_format.keep_with_next = keep_next
    run = p.add_run(text(value))
    run.bold = bold
    run.font.size = Pt(size)
    return p


def _detail_layout(document, content_width):
    """Build one blank grid per export. No reservation values enter the layout."""
    indent = Mm(5)
    width = content_width - indent
    table = document.add_table(rows=2, cols=6)
    table.autofit = False
    for column in table.columns:
        column.width = width // 6
    properties = table._tbl.tblPr
    table_width = properties.find(qn("w:tblW"))
    table_width.set(qn("w:type"), "dxa")
    table_width.set(qn("w:w"), str(width // 635))
    table_indent = OxmlElement("w:tblInd")
    table_indent.set(qn("w:type"), "dxa")
    table_indent.set(qn("w:w"), str(indent.twips))
    properties.insert_element_before(table_indent, "w:tblBorders", "w:tblLayout", "w:tblLook")
    borders = OxmlElement("w:tblBorders")
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        edge = OxmlElement(f"w:{side}")
        edge.set(qn("w:val"), "nil")
        borders.append(edge)
    properties.append(borders)
    margins = OxmlElement("w:tblCellMar")
    for side, amount in (("top", 0), ("bottom", 0), ("start", 0), ("end", 80)):
        margin = OxmlElement(f"w:{side}")
        margin.set(qn("w:w"), str(amount))
        margin.set(qn("w:type"), "dxa")
        margins.append(margin)
    properties.append(margins)
    rows = (("采购单号", "批次号"), ("供应商", "品系", "数量"))
    for row_index, (row, fields) in enumerate(zip(table.rows, rows, strict=True)):
        row._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
        cells = list(row.cells)
        # The grid is still empty, so define its half/third spans before writing runs.
        for unused in cells[len(fields) :]:
            row._tr.remove(unused._tc)
        for cell, label in zip(cells[: len(fields)], fields, strict=True):
            cell._tc.grid_span = 6 // len(fields)
            cell.width = width // len(fields)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.TOP
            p = cell.paragraphs[0]
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(12 if row_index == 1 else 0)
            p.paragraph_format.line_spacing = Pt(16)
            p.paragraph_format.line_spacing_rule = WD_LINE_SPACING.AT_LEAST
            p.paragraph_format.keep_together = True
            p.paragraph_format.keep_with_next = row_index == 0
            p.add_run(label).bold = True
            p.add_run().bold = False
    grid = table._tbl
    grid.getparent().remove(grid)
    return grid


def _detail_table(document, layout, batch):
    quantity = f"{text(batch['quantity'])}只" if batch.get("quantity") is not None else "未填写"
    values = (
        field(batch.get("purchaseOrderNo")),
        field(batch.get("batchNo")),
        field(batch.get("supplier")),
        text(batch["reporting"]["strain"]) or "待确认",
        quantity,
    )
    grid = deepcopy(layout)
    # Walk physical cells once. The public row.cells repeats merged cells.
    cells = (cell for row in grid.tr_lst for cell in row.tc_lst)
    for cell, value in zip(cells, values, strict=True):
        # CT_R.text preserves formatting and converts tabs and breaks just like Run.text.
        cell.p_lst[0].r_lst[1].text = f"：{value}"
    document.element.body.insert_element_before(grid, "w:sectPr")


def shade_paragraph(p, fill):
    shading = OxmlElement("w:shd")
    shading.set(qn("w:val"), "clear")
    shading.set(qn("w:color"), "auto")
    shading.set(qn("w:fill"), fill)
    p._p.get_or_add_pPr().append(shading)


def _batch_layout(document, content_width):
    heading = paragraph(document, "", bold=True, keep_next=True)
    shade_paragraph(heading, BATCH_FILL)
    heading.paragraph_format.tab_stops.add_tab_stop(content_width, WD_TAB_ALIGNMENT.RIGHT)
    tag = heading.add_run()
    tag.bold = True
    tag.font.size = Pt(10.5)
    document.element.body.remove(heading._p)
    return heading._p, _detail_layout(document, content_width)


def batch_block(document, batch, layout):
    owner = "、".join(split_person_names(known_text(batch.get("owner"))))
    pi = "、".join(split_person_names(batch["reporting"]["pi"]))
    person = f"项目负责人：{pi or '待确认'}"
    if owner and owner != pi:
        person += f" · 实验负责人：{owner}"
    heading, details = layout
    title = deepcopy(heading)
    document.element.body.insert_element_before(title, "w:sectPr")
    label, tag = Paragraph(title, document).runs
    label.text = text(f"□ {person}")
    status = text(batch.get("status"))
    status_label = STATUS_LABELS.get(status, status or "状态未填写")
    if batch.get("intakePurpose") == "direct_sampling":
        status_label = f"直接取材·无需笼卡·{status_label}"
    tag.text = f"\t｜{status_label}｜"
    tag.font.color.rgb = RGBColor.from_string(
        {"printed": "0958D9", "received": "237804", "draft": "595959", "pending_print": "595959"}.get(status, "595959")
    )
    if issue := batch["reporting"].get("issue"):
        paragraph(document, issue, size=10, keep_next=True)
    _detail_table(document, details, batch)


@measure_stage("document.docx")
def generate(document_snapshot):
    document = Document(TEMPLATE)
    section = document.sections[0]
    section.page_width, section.page_height = Mm(210), Mm(297)
    section.top_margin = section.bottom_margin = Mm(10)
    section.left_margin, section.right_margin = Mm(10), Mm(20)
    section.header_distance = section.footer_distance = Mm(5)
    # The old line grid rounds 16pt lines up to two grid rows in Word.
    for grid in section._sectPr.xpath("./w:docGrid"):
        grid.set(qn("w:type"), "default")
    if "Title" not in document.styles:
        document.styles.add_style("Title", WD_STYLE_TYPE.PARAGRAPH).base_style = document.styles["Normal"]
    for name in ("Normal", "Title", "Footer"):
        if name not in document.styles:
            continue
        style = document.styles[name]
        style.font.name, style.font.size = FONT_NAME, Pt(16 if name == "Title" else 12)
        style.font.color.rgb = RGBColor(0, 0, 0)
        fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
        for key in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme", "csTheme"):
            fonts.attrib.pop(qn(f"w:{key}"), None)
        fonts.set(qn("w:eastAsia"), FONT_NAME)
        fonts.set(qn("w:cs"), FONT_NAME)
        style.paragraph_format.space_before = Pt(0)
        style.paragraph_format.space_after = Pt(0)
        style.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
        style.paragraph_format.line_spacing = Pt(20 if name == "Title" else 16)
        style.paragraph_format.line_spacing_rule = WD_LINE_SPACING.AT_LEAST
        for border in style.element.xpath("./w:pPr/w:pBdr"):
            border.getparent().remove(border)
    title = document.add_paragraph("实验动物接收汇总", "Title")
    title.paragraph_format.keep_with_next = True
    paragraph(
        document,
        f"{document_snapshot['startDate']} 至 {document_snapshot['endDate']}　共 {len(document_snapshot['batches'])} 批",
        after=8,
        keep_next=True,
    )
    content_width = section.page_width - section.left_margin - section.right_margin
    layout = _batch_layout(document, content_width)
    grouped = defaultdict(lambda: defaultdict(list))
    for batch in document_snapshot["batches"]:
        direct_sampling = batch.get("intakePurpose") == "direct_sampling"
        group = (direct_sampling, "" if direct_sampling else text(batch.get("roomName")))
        grouped[batch["intakeDate"]][group].append(batch)
    for intake_date, rooms in sorted(grouped.items()):
        day = date.fromisoformat(intake_date)
        paragraph(document, f"{day.year}年{day.month}月{day.day}日", bold=True, size=14, after=4, keep_next=True)
        for (direct_sampling, room), batches in sorted(rooms.items()):
            group_title = "直接取材" if direct_sampling else room or "房间未填写"
            p = paragraph(document, group_title, bold=True, after=4, keep_next=True)
            shade_paragraph(p, ROOM_FILL)
            for batch in sorted(batches, key=supplier_sort_key):
                batch_block(document, batch, layout)
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    footer.add_run("第 ")
    number = OxmlElement("w:fldSimple")
    number.set(qn("w:instr"), "PAGE")
    footer._p.append(number)
    footer.add_run(" 页")
    document.core_properties.title = "实验动物接收汇总"
    document.core_properties.author = "CageLedger"
    output = BytesIO()
    document.save(output)
    return output.getvalue()
