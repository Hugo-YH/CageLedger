from server_app.shared.quantity_balances import independent_transfer_movements, movement_field
from server_app.shared.quantity_transfer_links import extract_links


def _transfer_rows(source_sheet, source_iacuc, deps):
    month = source_sheet.get("month", "")
    transfer_rows = []
    for row in source_sheet.get("rows") or []:
        if not isinstance(row, dict) or deps["clean_text"](row.get("transferSourceSheetId", "")):
            continue
        row_id = deps["clean_text"](row.get("id", "")) or deps["new_id"]("qrow")
        row_date = deps["clean_text"](row.get("date", "")) or f"{month}-01"
        row_notes = deps["clean_text"](row.get("notes", ""))
        movements = independent_transfer_movements(row)
        added_count = movements["addedCount"]
        removed_count = movements["removedCount"]
        target_iacuc = deps["normalize_iacuc_number"](row.get("transferOutToIacuc", ""))
        if target_iacuc and removed_count > 0 and target_iacuc != source_iacuc:
            transfer_rows.append(
                {
                    "direction": "out_to_in",
                    "sourceRowId": row_id,
                    "date": row_date,
                    "notes": row_notes,
                    "targetIacuc": target_iacuc,
                    "count": removed_count,
                    "fromIacuc": source_iacuc,
                    "toIacuc": target_iacuc,
                }
            )
        from_iacuc = deps["normalize_iacuc_number"](row.get("transferInFromIacuc", ""))
        if from_iacuc and added_count > 0 and from_iacuc != source_iacuc:
            transfer_rows.append(
                {
                    "direction": "in_to_out",
                    "sourceRowId": row_id,
                    "date": row_date,
                    "notes": row_notes,
                    "targetIacuc": from_iacuc,
                    "count": added_count,
                    "fromIacuc": from_iacuc,
                    "toIacuc": source_iacuc,
                }
            )
    return transfer_rows


def _transfer_identity(transfer):
    return tuple(transfer[key] for key in ("sourceRowId", "date", "direction", "fromIacuc", "toIacuc", "count"))


def _incoming_transfer_signatures(sheet):
    if not sheet:
        return set()
    kind = movement_field(sheet)
    dates = {row.get("id"): row.get("date") for row in sheet.get("rows") or [] if isinstance(row, dict)}
    return {(*link, dates.get(link[0]), kind) for link in extract_links(sheet)}


def _incompatible_transfer(iacuc):
    return ValueError(f"与 {iacuc} 的数量统计表计数单位不同，请分别登记各自单位的结余并在备注中记录转移。")


def sync_quantity_sheet_transfer_rows(conn, source_sheet, actor, now, deps, *, previous_sheet=None):
    month = source_sheet.get("month", "")
    source_sheet_id = source_sheet.get("id", "")
    source_iacuc = deps["normalize_iacuc_number"](source_sheet.get("iacuc", ""))
    if not month or not source_sheet_id or not source_iacuc:
        return [], []

    source_field = movement_field(source_sheet)
    changed_incoming = _incoming_transfer_signatures(source_sheet) - _incoming_transfer_signatures(previous_sheet)
    for origin_id in sorted({link[2] for link in changed_incoming}):
        origin = deps["get_quantity_sheet"](conn, origin_id)
        if origin and movement_field(origin) != source_field:
            raise _incompatible_transfer(origin.get("iacuc") or origin_id)

    transfer_rows = _transfer_rows(source_sheet, source_iacuc, deps)
    target_iacucs = sorted({transfer["targetIacuc"] for transfer in transfer_rows if transfer["targetIacuc"]})
    source_row_ids = sorted({transfer["sourceRowId"] for transfer in transfer_rows if transfer.get("sourceRowId")})
    sheets = deps["select_quantity_sheets_for_transfer"](conn, month, source_sheet_id, target_iacucs, source_row_ids)
    target_sheet_by_iacuc = {}
    for target_sheet in sheets:
        key = deps["normalize_iacuc_number"](target_sheet.get("iacuc", ""))
        if key and key != source_iacuc:
            target_sheet_by_iacuc.setdefault(key, target_sheet)

    prior_transfers = []
    if (
        transfer_rows
        and previous_sheet
        and previous_sheet.get("month") == month
        and movement_field(previous_sheet) == source_field
    ):
        prior_iacuc = deps["normalize_iacuc_number"](previous_sheet.get("iacuc", ""))
        prior_transfers = _transfer_rows(previous_sheet, prior_iacuc, deps)
    historical = {_transfer_identity(transfer) for transfer in prior_transfers}
    retained = {}
    pending = []
    for transfer in transfer_rows:
        target_iacuc = transfer["targetIacuc"]
        target = target_sheet_by_iacuc.get(target_iacuc)
        if movement_field(target or {}) == source_field:
            pending.append(transfer)
        elif _transfer_identity(transfer) in historical:
            if target:
                retained.setdefault(target["id"], []).append(transfer)
        elif target:
            raise _incompatible_transfer(target_iacuc)
        else:
            raise ValueError(
                f"{target_iacuc} 尚无同单位的数量统计表，请先建表，或分别登记各自单位的结余并在备注中记录转移。"
            )

    events = []
    affected_sheet_by_id = {}

    for target_sheet in sheets:
        if target_sheet.get("id") == source_sheet_id:
            continue
        preserved = retained.get(target_sheet["id"], [])
        preserved_keys = {
            f"{source_sheet_id}:{item['sourceRowId']}:{item['targetIacuc']}:{item['direction']}" for item in preserved
        }
        preserved_row_ids = {
            f"xfer-{source_sheet_id}-{item['sourceRowId']}-{item['targetIacuc']}-{item['direction']}"
            for item in preserved
        }
        prior_target_transfers = (
            [
                item
                for item in prior_transfers
                if item["targetIacuc"] == deps["normalize_iacuc_number"](target_sheet.get("iacuc", ""))
            ]
            if preserved
            else []
        )
        if preserved and len(preserved) == len(prior_target_transfers):
            # An unchanged historical pair may have a noncanonical mirror ID. Keep that target intact.
            continue
        original_rows = target_sheet.get("rows", [])
        next_rows = []
        changed = False
        for row in original_rows:
            if deps["clean_text"](row.get("transferSourceSheetId", "")) == source_sheet_id:
                if row.get("id") in preserved_row_ids:
                    next_rows.append(row)
                    continue
                changed = True
                continue
            contrib = row.get("transferMirrorContrib")
            if isinstance(contrib, dict):
                next_contrib = {}
                row_changed = False
                for key, value in contrib.items():
                    if key in preserved_keys or not str(key).startswith(f"{source_sheet_id}:"):
                        next_contrib[key] = deps["as_int"](value) or 0
                        continue
                    amount = deps["as_int"](value) or 0
                    if amount <= 0:
                        continue
                    direction = "out_to_in" if key.endswith(":out_to_in") else "in_to_out"
                    if direction == "out_to_in":
                        row["addedCount"] = max((deps["as_int"](row.get("addedCount")) or 0) - amount, 0)
                    else:
                        row["removedCount"] = max((deps["as_int"](row.get("removedCount")) or 0) - amount, 0)
                    row_changed = True
                    changed = True
                if row_changed:
                    if next_contrib:
                        row["transferMirrorContrib"] = next_contrib
                    else:
                        row.pop("transferMirrorContrib", None)
            next_rows.append(row)
        if changed:
            target_sheet["rows"] = sorted(next_rows, key=lambda item: (item.get("date", ""), item.get("id", "")))
            target_sheet["updatedAt"] = now
            affected_sheet_by_id[target_sheet["id"]] = target_sheet

    missing = sorted({item["targetIacuc"] for item in pending if item["targetIacuc"] not in target_sheet_by_iacuc})
    applications_by_iacuc = deps["read_transfer_applications"](conn, missing) if missing else {}
    created_ids = set()

    for transfer in pending:
        target_iacuc = transfer["targetIacuc"]
        target_sheet = target_sheet_by_iacuc.get(target_iacuc)
        if not target_sheet:
            app = applications_by_iacuc.get(target_iacuc, {})
            target_sheet = {
                "id": deps["new_id"]("qsheet"),
                "month": month,
                "roomId": "",
                "roomName": "",
                "manager": actor.get("displayName", ""),
                "roomManager": "",
                "iacuc": target_iacuc,
                "project": deps["clean_text"](app.get("project", "")),
                "pi": deps["clean_text"](app.get("pi", "")),
                "owner": deps["clean_text"](app.get("owner", "")),
                "contact": "",
                "funding": deps["clean_text"](app.get("funding", "")),
                "billingUnit": "cage_day",
                "tierCagePriority": None,
                "fullExemption": False,
                "initialAnimalCount": 0,
                "initialCageCount": 0,
                "rows": [],
                "updatedAt": now,
            }
            created_ids.add(target_sheet["id"])
            target_sheet_by_iacuc[target_iacuc] = target_sheet
            sheets.append(target_sheet)
            affected_sheet_by_id[target_sheet["id"]] = target_sheet
            events.append(
                deps["audit_event"](
                    actor,
                    "quantity_sheet.transfer_placeholder_created",
                    "quantity_sheet",
                    target_sheet["id"],
                    f"{actor['displayName']} 自动创建 {target_iacuc} {month} 数量统计表（转移入账）",
                    [],
                    now,
                    None,
                    target_sheet,
                )
            )

        row_id = f"xfer-{source_sheet_id}-{transfer['sourceRowId']}-{target_iacuc}-{transfer['direction']}"
        contrib_key = f"{source_sheet_id}:{transfer['sourceRowId']}:{target_iacuc}:{transfer['direction']}"
        if transfer["direction"] == "out_to_in":
            mirrored_row = {
                "id": row_id,
                "date": transfer["date"],
                "addedCount": transfer["count"],
                "addedType": "转入",
                "transferInFromIacuc": transfer["fromIacuc"],
                "removedCount": None,
                "removedType": "",
                "transferOutToIacuc": "",
                "animalCount": None,
                "cageCount": None,
                "notes": transfer["notes"],
                "transferSourceSheetId": source_sheet_id,
                "transferSourceIacuc": source_iacuc,
            }
        else:
            mirrored_row = {
                "id": row_id,
                "date": transfer["date"],
                "addedCount": None,
                "addedType": "",
                "transferInFromIacuc": "",
                "removedCount": transfer["count"],
                "removedType": "转出",
                "transferOutToIacuc": transfer["toIacuc"],
                "animalCount": None,
                "cageCount": None,
                "notes": transfer["notes"],
                "transferSourceSheetId": source_sheet_id,
                "transferSourceIacuc": source_iacuc,
            }
        target_rows = [row for row in target_sheet.get("rows", []) if row.get("id") != row_id]
        merged = False
        for row in target_rows:
            if deps["clean_text"](row.get("transferSourceSheetId", "")):
                continue
            if deps["clean_text"](row.get("date", "")) != transfer["date"]:
                continue
            if transfer["direction"] == "out_to_in":
                if deps["clean_text"](row.get("addedType", "")) not in ("", "转入"):
                    continue
                if row.get("cageCount") is not None:
                    continue
                existing = row.get("transferMirrorContrib")
                contrib = existing if isinstance(existing, dict) else {}
                row["addedType"] = "转入"
                row["transferInFromIacuc"] = transfer["fromIacuc"]
                row["addedCount"] = (deps["as_int"](row.get("addedCount")) or 0) + transfer["count"]
                contrib[contrib_key] = transfer["count"]
                row["transferMirrorContrib"] = contrib
                merged = True
                break
            if deps["clean_text"](row.get("removedType", "")) not in ("", "转出"):
                continue
            if row.get("cageCount") is not None:
                continue
            existing = row.get("transferMirrorContrib")
            contrib = existing if isinstance(existing, dict) else {}
            row["removedType"] = "转出"
            row["transferOutToIacuc"] = transfer["toIacuc"]
            row["removedCount"] = (deps["as_int"](row.get("removedCount")) or 0) + transfer["count"]
            contrib[contrib_key] = transfer["count"]
            row["transferMirrorContrib"] = contrib
            merged = True
            break
        if not merged:
            target_rows.append(mirrored_row)
        target_sheet["rows"] = sorted(target_rows, key=lambda item: (item.get("date", ""), item.get("id", "")))
        target_sheet["updatedAt"] = now
        affected_sheet_by_id[target_sheet["id"]] = target_sheet
        events.append(
            deps["audit_event"](
                actor,
                "quantity_sheet.transfer_synced",
                "quantity_sheet",
                target_sheet["id"],
                f"{actor['displayName']} 将 {source_iacuc} 转移记录同步到 {target_iacuc} 数量统计表",
                [],
                now,
                None,
                {"targetSheetId": target_sheet["id"], "targetIacuc": target_iacuc, "rowId": row_id},
            )
        )
    deps["require_editable_sheets"](conn, affected_sheet_by_id.keys() - created_ids)
    for target_sheet in affected_sheet_by_id.values():
        if info := target_sheet.get("husbandry"):
            target_sheet["husbandry"] = {"status": "pending", "ignoredPurchases": info.get("ignoredPurchases", [])}
        write = deps["insert_quantity_sheet"] if target_sheet["id"] in created_ids else deps["update_quantity_sheet"]
        write(conn, target_sheet, deps["quantity_sheet_db_values"](target_sheet))
    return events, list(affected_sheet_by_id.values())
