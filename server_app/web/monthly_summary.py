from collections import defaultdict
from http import HTTPStatus

from server_app.domains.billing.frozen import frozen_statements
from server_app.domains.billing.monthly_summary import (
    EXCEL_CONTENT_TYPE,
    MONTH_PATTERN,
    build_monthly_summary_rows,
    build_monthly_summary_xlsx,
    build_pi_reimbursement_context,
    monthly_summary_filename,
)
from server_app.domains.technical_services.settlement import export_sheets
from server_app.domains.technical_services.summary import merge_service_rows
from server_app.http import send_download


def export_monthly_billing_summary(
    handler,
    *,
    connect_db,
    list_quantity_sheets_by_month,
    list_billing_workflows_by_month,
    read_rooms_for_quantity_sheets,
    read_principal_type_by_pi,
    read_applications_by_iacuc,
    audit_event,
    write_audit_events,
    now_iso,
    clean_text,
):
    user = handler.require_user()
    if not user:
        return
    if user["role"] != "admin" and not user.get("billingLockAllowed"):
        handler.send_json({"error": "需要管理员或结算锁定授权"}, HTTPStatus.FORBIDDEN)
        return
    try:
        payload = handler.read_json_body()
        month = clean_text(payload.get("month", ""))
        if not MONTH_PATTERN.fullmatch(month):
            raise ValueError("结算月份格式应为 YYYY-MM")
        with connect_db() as conn:
            conn.execute("BEGIN")
            sheets = list_quantity_sheets_by_month(conn, month)
            service_sheets = export_sheets(conn, month)
            workflows_by_pi = defaultdict(list)
            for workflow in list_billing_workflows_by_month(conn, month):
                pi_name = clean_text(workflow.get("pi", ""))
                if pi_name:
                    workflows_by_pi[pi_name].append(workflow)
            pi_names = workflows_by_pi.keys() | {clean_text(sheet.get("pi")) for sheet in sheets}
            snapshots = frozen_statements(conn, [(month, pi) for pi in pi_names if pi], "pi_merged_quantity_sheet")
            frozen_by_pi = {}
            for (_, pi), snapshot in snapshots.items():
                if isinstance(snapshot, ValueError):
                    raise snapshot
                frozen_by_pi[pi] = snapshot
            if not sheets and not service_sheets and not frozen_by_pi:
                raise ValueError("该月份没有已保存的计费明细")
            applications = read_applications_by_iacuc(conn)
            rooms = read_rooms_for_quantity_sheets(conn, sheets)
            principal_types = read_principal_type_by_pi(conn)

        reimbursement_by_pi = {
            pi: build_pi_reimbursement_context(workflows) for pi, workflows in workflows_by_pi.items()
        }
        rows = build_monthly_summary_rows(
            month,
            sheets,
            rooms,
            applications,
            principal_types,
            reimbursement_by_pi,
            frozen_statements_by_pi=frozen_by_pi,
        )
        rows = merge_service_rows(rows, service_sheets, applications, reimbursement_by_pi)
        body = build_monthly_summary_xlsx(month, rows)
        audit = audit_event(
            user,
            "billing.monthly_summary.exported",
            "billing_monthly_summary",
            month,
            f"{user['displayName']} 导出 {month} 月度饲养费汇总",
            [],
            now_iso(),
            None,
            {
                "month": month,
                "rowCount": len(rows),
                "amount": round(sum(item["amount"] for item in rows), 2),
                "supportAmount": round(sum(item["supportAmount"] for item in rows), 2),
                "payableAmount": round(sum(item["payableAmount"] for item in rows), 2),
                "technicalServiceAmount": round(sum(item["technicalServiceAmount"] for item in rows), 2),
                "reimbursementAmount": round(sum(item["reimbursementAmount"] or 0 for item in rows), 2),
            },
        )
        with connect_db() as conn:
            write_audit_events(conn, [audit])
        send_download(handler, body, monthly_summary_filename(month), EXCEL_CONTENT_TYPE)
    except ValueError as exc:
        handler.send_json({"error": str(exc)}, HTTPStatus.BAD_REQUEST)
