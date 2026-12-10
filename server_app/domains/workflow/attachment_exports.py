"""Package the registered scans and source papers for one settlement workflow."""

from server_app.domains.quantity.paper_attachments import (
    archive_filename_stem,
    open_paper_zip,
    statement_paper_attachment_rows,
)
from server_app.domains.workflow.application import workflow_attachment_path
from server_app.domains.workflow.constants import QUANTITY_SOURCE_TYPES
from server_app.domains.workflow.facade import get_billing_workflow_detail, get_current_quantity_workflow_statement
from server_app.repositories.person_names import split_person_names


class WorkflowAttachmentUnavailable(RuntimeError):
    pass


def workflow_attachment_sources(conn, workflow_id):
    workflow = get_billing_workflow_detail(conn, workflow_id)
    if not workflow:
        raise LookupError("结算流程不存在")

    scans = []
    if attachments := workflow.get("attachments"):
        rows = conn.execute(
            "SELECT id, original_name, stored_name FROM billing_workflow_attachments WHERE workflow_id = ?",
            (workflow_id,),
        )
        scans_by_id = {row["id"]: row for row in rows}
        for attachment in attachments:
            row = scans_by_id.get(attachment["id"])
            if row is None:
                raise WorkflowAttachmentUnavailable("部分单据附件暂时无法读取，请刷新后重试")
            scans.append(row)

    papers = []
    if workflow["sourceType"] in QUANTITY_SOURCE_TYPES:
        statement = get_current_quantity_workflow_statement(conn, workflow_id, workflow["currentVersionId"])
        papers = statement_paper_attachment_rows(conn, statement, workflow)

    if not scans and not papers:
        raise LookupError("此结算流程没有可打包的附件")
    return workflow, scans, papers


def write_workflow_attachment_zip(output, workflow_id, scans, papers, *, paper_directory=None):
    with open_paper_zip(output, grouped=False, attachment_directory=paper_directory) as archive:
        for scan in scans:
            source_path = workflow_attachment_path(workflow_id, scan["stored_name"])
            with source_path.open("rb") as source:
                archive.add_file(source, scan["original_name"] or scan["stored_name"])
        for paper in papers:
            archive.add_attachment(paper)


def workflow_attachment_zip_filename(workflow):
    pi = "、".join(split_person_names(workflow["pi"])) or "未命名"
    group = pi if pi.endswith("课题组") else f"{pi}课题组"
    year, separator, number = workflow["month"].partition("-")
    month = f"{year}年{number}月" if separator else year
    return f"{archive_filename_stem(f'{group}-结算附件-{month}')}.zip"
