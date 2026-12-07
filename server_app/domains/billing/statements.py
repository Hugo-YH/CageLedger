import re
from datetime import date, datetime, timedelta

from server_app.domains.iacuc import normalize_application_date, normalize_iacuc_number
from server_app.shared import as_int, clean_text, new_id
from server_app.shared.quantity_balances import resolve_daily_balances

from .allowance import (
    allocate_daily_free_cages_by_iacuc,
    apply_free_cage_allocations,
    free_allowance_dates_eligible,
    summarize_breakdown_charges,
)
from .charging import (
    BILLING_TIER_BASE_PRICE,
    BILLING_TIER_OVER_PRICE,
    dates_in_month,
)
from .custom_billing import (
    custom_billing_segments_for_day,
    normalize_custom_billing_segments,
    validate_custom_billing_segments,
)
from .profiles import billing_profile_for_room


def quantity_sheet_statement_lines(sheets, free_cages, rooms=None, applications_by_iacuc=None, *, amount_only=False):
    if not sheets:
        return 0 if amount_only else []

    applications_by_iacuc = applications_by_iacuc or {}
    room_by_id = {room.get("id"): room for room in rooms or []}
    sheet_states = []
    days = dates_in_month(sheets[0]["month"])
    full_exemption_iacucs = {
        normalize_iacuc_number(sheet.get("iacuc", "")) for sheet in sheets if sheet.get("fullExemption")
    }
    for sheet in sheets:
        rows_by_date = {}
        for row in sheet.get("rows", []):
            rows_by_date.setdefault(row["date"], []).append(row)
        room = room_by_id.get(sheet.get("roomId"), {})
        profile = billing_profile_for_room(room, sheet.get("billingUnit"))
        iacuc = normalize_iacuc_number(sheet.get("iacuc", ""))
        application = applications_by_iacuc.get(iacuc, {}) or sheet
        custom_segments = sheet.get("customBillingSegments")
        if not isinstance(custom_segments, list):
            custom_segments = normalize_custom_billing_segments(sheet, clean_text(sheet.get("month", "")))
        state = {
            "sheet": sheet,
            "room": room,
            "rowsByDate": rows_by_date,
            "profile": profile,
            "iacuc": iacuc,
            "freeAllowanceStartDate": normalize_application_date(application.get("projectStartDate", "")),
            "freeAllowanceEndDate": normalize_application_date(application.get("projectEndDate", "")),
            "customBillingSegments": custom_segments,
        }
        sheet_states.append(state)

    units = {state["sheet"].get("id"): state["profile"]["unit"] for state in sheet_states}
    balances = resolve_daily_balances(sheets, units, days, normalize_iacuc_number)
    validate_custom_billing_segments(sheets, rooms or [], balances=balances)

    cumulative = 0
    lines = []
    for line_date in days:
        breakdown = []
        animal_count = 0
        cage_count = 0
        quantity_row_ids = []
        for state in sheet_states:
            sheet = state["sheet"]
            profile = state["profile"]
            balance = balances[sheet.get("id")][line_date]
            animal_count += balance["animalCount"]
            cage_count += balance["cageCount"]
            available_count = balance["animalCount"] if profile["unit"] == "animal_day" else balance["cageCount"]
            day_rows = state["rowsByDate"].get(line_date, ())
            quantity_row_ids.extend(row["id"] for row in day_rows)
            has_record = bool(day_rows)
            if available_count or has_record:
                sheet_iacuc = state["iacuc"]
                expiry_date = state["freeAllowanceEndDate"]
                free_eligible = free_allowance_dates_eligible(state["freeAllowanceStartDate"], expiry_date, line_date)
                custom_segments = custom_billing_segments_for_day(
                    sheet, line_date, available_count, segments=state["customBillingSegments"]
                )
                custom_count = sum(item["quantity"] for item in custom_segments)
                standard_count = max(available_count - custom_count, 0)
                if standard_count or has_record:
                    breakdown.append(
                        quantity_sheet_breakdown_item(
                            sheet,
                            state,
                            profile,
                            standard_count,
                            free_eligible,
                            expiry_date,
                            sheet_iacuc in full_exemption_iacucs,
                        )
                    )
                for segment in custom_segments:
                    breakdown.append(
                        quantity_sheet_breakdown_item(
                            sheet,
                            state,
                            profile,
                            segment["quantity"],
                            False,
                            "",
                            False,
                            custom_segment=segment,
                        )
                    )

        free_allocations = allocate_daily_free_cages_by_iacuc(breakdown, free_cages)
        apply_free_cage_allocations(breakdown, free_allocations)
        charges = summarize_breakdown_charges(breakdown)
        cumulative += charges["amount"]
        if amount_only:
            continue
        lines.append(
            {
                "id": new_id("line"),
                "date": line_date,
                "animalCount": animal_count,
                "cageCount": cage_count,
                **charges,
                "cumulative": cumulative,
                "iacucBreakdown": breakdown,
                "quantitySheetRowIds": quantity_row_ids,
                "occupancyIds": [],
            }
        )
    return cumulative if amount_only else lines


def quantity_sheet_breakdown_item(
    sheet, state, profile, count, free_eligible, expiry_date, full_exemption, custom_segment=None
):
    custom = custom_segment is not None
    billing_unit = profile["unit"]
    unit_price = float(custom_segment.get("unitPrice")) if custom else profile["unitPrice"]
    return {
        "iacuc": sheet.get("iacuc", ""),
        "project": sheet.get("project", ""),
        "roomId": sheet.get("roomId", ""),
        "roomName": sheet.get("roomName", ""),
        "facility": profile.get("facility", ""),
        "species": state["room"].get("defaultSpecies", "") or profile.get("species", ""),
        "animalCount": count if billing_unit == "animal_day" else 0,
        "cageCount": count if billing_unit == "cage_day" else 0,
        "billingItem": profile["billingItem"],
        "billingUnit": billing_unit,
        "customerType": profile["customerType"],
        "unitPrice": unit_price,
        # Keep custom charges in the existing IACUC column; their own rate is
        # disclosed in the custom-billing appendix instead of creating a new column.
        "statementUnitPrice": profile["unitPrice"],
        "statementOverageUnitPrice": profile.get("overageUnitPrice", BILLING_TIER_OVER_PRICE),
        "statementTiered": bool(profile["tiered"]),
        "statementFreeAllowance": bool(profile["freeAllowance"]),
        "statementFullExemption": bool(full_exemption and not custom),
        "overageUnitPrice": (
            profile.get("overageUnitPrice", BILLING_TIER_OVER_PRICE) if profile["tiered"] and not custom else 0
        ),
        "tiered": bool(profile["tiered"] and not custom),
        "freeAllowance": bool(profile["freeAllowance"] and not custom),
        "freeEligible": bool(free_eligible and not custom),
        "freeAllowanceExpiryDate": expiry_date if expiry_date and not custom else "",
        "fullExemption": bool(full_exemption and not custom),
        "preferredFreeCages": max(as_int(sheet.get("preferredFreeCages")) or 0, 0) if not custom else 0,
        "freeCagePriority": as_int(sheet.get("freeCagePriority")) if not custom else None,
        "tierCagePriority": as_int(sheet.get("tierCagePriority")) if not custom else None,
        "customBilling": custom,
        "customBillingSegmentId": custom_segment.get("id", "") if custom else "",
        "customBillingStartDate": custom_segment.get("startDate", "") if custom else "",
        "customBillingEndDate": custom_segment.get("endDate", "") if custom else "",
        "customBillingNote": custom_segment.get("note", "") if custom else "",
        "customBillingQuantityMode": custom_segment.get("quantityMode", "fixed") if custom else "",
        "freeCages": 0,
    }


def quantity_sheet_free_allowance_notes(lines, generated_date=None):
    expired = {}
    reference = None
    for line in lines or []:
        line_date = _parse_iso_date(line.get("date", ""))
        if line_date and (reference is None or line_date < reference):
            reference = line_date
        for item in line.get("iacucBreakdown", []):
            expiry_date = item.get("freeAllowanceExpiryDate", "")
            iacuc = normalize_iacuc_number(item.get("iacuc", ""))
            if not expiry_date or not iacuc:
                continue
            expired.setdefault(iacuc, (expiry_date, line.get("date", "")))
    if reference is None:
        return ""
    # 只提示已到期或 3 个月内即将到期的伦理号，避免把远期到期写入说明。
    cutoff = _months_later_month_end(reference, 3)
    visible = {
        iacuc: (expiry_date, ineligible_date)
        for iacuc, (expiry_date, ineligible_date) in expired.items()
        if (expiry := _parse_iso_date(expiry_date)) is None or expiry <= cutoff
    }
    return "；".join(
        _free_allowance_expiry_note(iacuc, expiry_date, ineligible_date, generated_date)
        for iacuc, (expiry_date, ineligible_date) in sorted(visible.items())
    )


def _free_allowance_expiry_note(iacuc, expiry_date, first_ineligible_date, generated_date=None):
    expiry = _parse_iso_date(expiry_date)
    generated = _parse_iso_date(generated_date) if generated_date else date.today()
    verb = "已于" if expiry and generated and expiry < generated else "将于"
    return f"{iacuc} {verb} {expiry_date} 到期"


def _parse_iso_date(value):
    try:
        return datetime.fromisoformat(str(value or "")).date()
    except ValueError:
        return None


def _months_later_month_end(reference, months):
    year = reference.year
    month = reference.month + months
    while month > 12:
        month -= 12
        year += 1
    next_year = year
    next_month = month + 1
    if next_month > 12:
        next_month = 1
        next_year += 1
    return date(next_year, next_month, 1) - timedelta(days=1)


def quantity_sheet_billing_profile(profile, sheet):
    if not sheet.get("customBillingEnabled") or sheet.get("customUnitPrice") in (None, ""):
        return profile
    unit_price = max(float(sheet.get("customUnitPrice") or 0), 0)
    overage_delta = BILLING_TIER_OVER_PRICE - BILLING_TIER_BASE_PRICE
    return {
        **profile,
        "unitPrice": unit_price,
        "overageUnitPrice": unit_price + overage_delta if profile.get("tiered") else 0,
        "customBilling": True,
    }


def quantity_sheet_summary_sources(sheets, rooms, applications_by_iacuc):
    """Record row metadata even when a saved sheet has no daily charges."""
    room_by_id = {room.get("id"): room for room in rooms}
    sources = []
    for sheet in sheets:
        iacuc = normalize_iacuc_number(sheet.get("iacuc", ""))
        room = room_by_id.get(sheet.get("roomId"), {})
        profile = billing_profile_for_room(room, sheet.get("billingUnit"))
        application = applications_by_iacuc.get(iacuc, {})
        sources.append(
            {
                "iacuc": iacuc,
                "facility": profile["facility"],
                "roomName": clean_text(sheet.get("roomName")),
                "species": clean_text(room.get("defaultSpecies")) or profile["species"],
                "funding": clean_text(application.get("funding")),
                "projectStartDate": normalize_application_date(application.get("projectStartDate", "")),
                "projectEndDate": normalize_application_date(application.get("projectEndDate", "")),
            }
        )
    return sources


def pi_for_iacuc(iacuc, applications_by_iacuc, occupancies):
    if not iacuc:
        return ""
    application = applications_by_iacuc.get(iacuc)
    if application and application.get("pi"):
        return clean_text(application.get("pi", ""))
    for item in occupancies:
        if normalize_iacuc_number(item.get("iacuc", "")) == iacuc and item.get("pi"):
            return clean_text(item.get("pi", ""))
    return ""


def statement_application_snapshot(iacuc, applications_by_iacuc, occupancies):
    application = applications_by_iacuc.get(iacuc)
    if application:
        return application
    for item in occupancies:
        if normalize_iacuc_number(item.get("iacuc", "")) == iacuc:
            return {
                "project": item.get("project", ""),
                "pi": item.get("pi", ""),
                "owner": item.get("owner", ""),
                "funding": item.get("funding", ""),
            }
    return {}


def distinct_funding_text(values):
    result = []
    seen_text = set()
    seen_number_groups = set()
    for value in values:
        for entry in re.split(r"[、；;]+", clean_text(value)):
            text = clean_text(entry)
            if not text:
                continue
            number_groups = tuple(re.findall(r"\d+", text))
            if number_groups and number_groups in seen_number_groups:
                continue
            if not number_groups and text in seen_text:
                continue
            result.append(text)
            seen_text.add(text)
            seen_number_groups.add(number_groups)
    return "、".join(result)


def statement_pi_snapshot(pi_name, applications_by_iacuc, occupancies):
    projects = []
    owners = []
    fundings = []
    for application in applications_by_iacuc.values():
        if clean_text(application.get("pi", "")) == pi_name:
            projects.append(application.get("project", ""))
            owners.append(application.get("owner", ""))
            fundings.append(application.get("funding", ""))
    for item in occupancies:
        if clean_text(item.get("pi", "")) == pi_name:
            projects.append(item.get("project", ""))
            owners.append(item.get("owner", ""))
            fundings.append(item.get("funding", ""))
    return {
        "project": "、".join(sorted({value for value in projects if value})),
        "pi": pi_name,
        "owner": "、".join(sorted({value for value in owners if value})),
        "funding": distinct_funding_text(fundings),
    }
