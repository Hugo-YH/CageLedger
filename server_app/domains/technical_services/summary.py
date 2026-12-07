"""Merge service costs into the existing PI / IACUC / facility export rows."""

from server_app.domains.billing.monthly_summary import FACILITY_LABELS, apply_pi_reimbursement_fields
from server_app.domains.iacuc import normalize_application_date


def merge_service_rows(rows, sheets, applications, reimbursement_by_pi):
    by_key = {(r["pi"], r["iacuc"], r["facility"]): {**r, "technicalServiceAmount": 0.0} for r in rows}
    for sheet in sheets:
        facility = FACILITY_LABELS[sheet["facility"]]
        key = (sheet["pi"], sheet["iacuc"], facility)
        if key not in by_key:
            application = applications.get(sheet["iacuc"], {})
            by_key[key] = {
                "pi": sheet["pi"],
                "iacuc": sheet["iacuc"],
                "facility": facility,
                "funding": sheet["funding"],
                "species": "",
                "amount": 0.0,
                "supportAmount": 0.0,
                "payableAmount": 0.0,
                "technicalServiceAmount": 0.0,
                "projectStartDate": normalize_application_date(
                    sheet.get("projectStartDate", application.get("projectStartDate", ""))
                ),
                "projectEndDate": normalize_application_date(
                    sheet.get("projectEndDate", application.get("projectEndDate", ""))
                ),
                "notes": "",
                "roomNames": "",
            }
        by_key[key]["technicalServiceAmount"] = round(by_key[key]["technicalServiceAmount"] + sheet["totalAmount"], 2)
    return apply_pi_reimbursement_fields(by_key.values(), reimbursement_by_pi)
