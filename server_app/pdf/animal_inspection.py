"""Printable animal-inspection report shared by the server PDF endpoint."""

from html import escape

from server_app.pdf.documents import document_html
from server_app.pdf.renderer import html_to_pdf


def render_animal_inspection_pdf(detail):
    return html_to_pdf(animal_inspection_html(detail))


def animal_inspection_html(detail):
    item = detail["item"]
    conclusion = detail["conclusion"]
    nodes = {str(node.get("code")): node for node in detail["catalog"].get("nodes") or []}
    sections = []
    for module in conclusion["modules"]:
        rows = "".join(
            f"<tr><td>{h(answer['name'])}</td>"
            f'<td class="center">{"异常" if answer["outcome"] == "abnormal" else "正常"}</td>'
            f"<td>{h(answer['subOption'])}</td><td>{h(answer['note'])}</td></tr>"
            for answer in module["items"]
        )
        sections.append(
            f'<section class="module"><h2>{h(module.get("name"))}</h2>'
            "<table><thead><tr><th>巡检项目</th><th>结论</th><th>异常类型</th><th>现场说明</th></tr></thead>"
            f"<tbody>{rows}</tbody></table></section>"
        )
    empty_findings = "巡检草稿尚未生成异常处置项。" if item["status"] == "draft" else "本次巡检未生成异常处置项。"
    finding_rows = (
        "".join(
            f"<tr><td>{h(nodes.get(finding['nodeCode'], {}).get('name') or finding['nodeCode'])}</td>"
            f"<td>{h(finding['statusLabel'])}</td>"
            f"<td>{h(finding.get('locationHint'))}</td><td>{h(finding.get('actionNote'))}</td>"
            f"<td>{h(finding.get('recheckDueAt'))}</td><td>{h(finding['attachmentCount'])}</td></tr>"
            for finding in detail.get("findings") or []
        )
        or f'<tr><td colspan="6" class="center">{empty_findings}</td></tr>'
    )
    snapshot = item.get("snapshot") or {}
    body = f"""
<section class=\"cover\"><div class=\"kicker\">CageLedger 实验动物中心</div><h1>实验动物巡检报告</h1>
<table class=\"meta\"><tbody>
<tr><th>巡检编号</th><td class="inspection-id">{h(item.get("id"))}</td><th>巡检状态</th><td>{"已提交" if item.get("status") == "submitted" else "草稿"}</td></tr>
<tr><th>饲养间</th><td>{h(item.get("roomName"))}</td><th>设施</th><td>{h(item.get("facility"))}</td></tr>
<tr><th>巡检人</th><td>{h(item.get("createdByName"))}</td><th>{"提交时间" if item.get("submittedAt") else "更新时间"}</th><td>{h(item.get("submittedAt") or item.get("updatedAt"))}</td></tr>
<tr><th>IACUC</th><td>{h("、".join(snapshot.get("iacucs") or []))}</td><th>项目负责人</th><td>{h("、".join(snapshot.get("pis") or []))}</td></tr>
<tr><th>品系</th><td>{h("、".join(snapshot.get("species") or []))}</td><th>动物数量</th><td>{h(snapshot.get("animalCount"))}</td></tr>
<tr><th>标准版本</th><td colspan="3">{h(item.get("catalogVersion"))}</td></tr>
</tbody></table></section>
<p><strong>巡检结论</strong>　{h(conclusion["text"])}</p>
{"".join(sections)}
<section class=\"module\"><h2>异常处置与复查</h2><table><thead><tr><th>异常项目</th><th>状态</th><th>定位</th><th>处置措施</th><th>复查日期</th><th>照片张数</th></tr></thead><tbody>{finding_rows}</tbody></table></section>
<p class=\"notice\">巡检标准、图例和建议处置为内部参考资料；医疗与安乐死措施经兽医和伦理流程确认后执行。</p>"""
    return document_html("实验动物巡检报告", styles(), body)


def styles():
    return """
@page { size: A4; margin: 14mm 12mm; }
.inspection-id { font-variant-ligatures: none; }
* { box-sizing: border-box; } body { color: #16262c; font-family: 'Noto Sans CJK SC', 'Microsoft YaHei', sans-serif; font-size: 10pt; }
h1 { margin: 3mm 0 7mm; font-size: 22pt; text-align: center; } h2 { margin: 8mm 0 3mm; color: #0b625d; font-size: 14pt; }
.kicker { color: #0b7a71; font-size: 9pt; text-align: center; } table { border-collapse: collapse; width: 100%; table-layout: fixed; } th, td { border: 1px solid #304a4f; padding: 5px; vertical-align: top; word-break: break-word; } th { background: #eaf4f1; } .meta th { width: 14%; } .meta td { width: 36%; } .center { text-align: center; } .notice { margin-top: 8mm; color: #5d696d; font-size: 9pt; } .module { break-inside: avoid; }
"""


def h(value):
    return escape(str(value if value is not None else ""))
