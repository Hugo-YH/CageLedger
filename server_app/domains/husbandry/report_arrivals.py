"""Reconcile physical receipts, linked purchases and isolation movements by event month."""

from collections import defaultdict

from .report_daily import known_sum, location, matches

KINDS = {"购入": "moved", "死亡": "isolationDeaths", "退回": "returned", "取材": "isolationSampled", "其他": "other"}


def _snapshot(source, events, day, last):
    # The snapshot from the caller has already verified edits, eligibility and the activation date.
    if last:
        return source
    if source.get("trackingStart"):
        from .arrivals import _balance

        return _balance(source, events, source["trackingStart"], day)
    # A historical source may lack activation metadata. Do not backfill an unverified opening.
    quantity = source.get("quantity")
    used = sum(e["quantity"] for e in events if e["kind"] in KINDS)
    remaining = quantity - used if quantity is not None else None
    checks = [e for e in events if e["kind"] == "继续隔离"]
    isolated = None
    if source.get("verified") and source.get("species") == "兔" and source.get("facility") == "bioisland":
        if checks:
            check = checks[-1]
            isolated = check["quantity"] - sum(
                e["quantity"] for e in events if e["kind"] in KINDS and e["date"] > check["date"]
            )
            if isolated < 0:
                isolated = None
        elif source.get("isolated") is not None and (not remaining or (not used and source["expectedDate"] > day)):
            isolated = remaining
    return {"isolated": isolated, "remaining": remaining, "issue": ""}


def _period_row(place, source, events, day, last):
    month = day[:7]
    receipt = source["receiptDate"]
    this_month = [e for e in events if e["date"][:7] == month]
    received = bool(receipt and receipt[:7] == month)
    snapshot = _snapshot(source, events, day, last)
    pending = snapshot.get("remaining")
    issue = snapshot.get("issue") or ""
    if not receipt and not issue:
        issue = "实际接收日期待核"
    if not source.get("verified") and not issue:
        issue = "实收只数待核"
    # Carry open cases at every month end, not just the last month of the requested range.
    if not received and not this_month and pending == 0 and not issue and not snapshot.get("isolated"):
        return None
    counts = dict.fromkeys(KINDS.values(), 0)
    for event in this_month:
        if key := KINDS.get(event["kind"]):
            counts[key] += event["quantity"]
    # The purchase total may predate the report. It cannot be assigned to the receipt month.
    checks = [e for e in this_month if e["kind"] == "继续隔离"]
    return {
        **place,
        **counts,
        "period": month,
        "batchId": source["batchId"],
        "sourceId": source["sourceId"],
        "batchNo": source["batchNo"],
        "receiptDate": receipt,
        "expectedDate": source["expectedDate"],
        "quantity": source.get("quantity") if received else None,
        "verified": "已核实" if source.get("verified") else "待核对",
        "received": source.get("quantity") if received and source.get("verified") else None,
        "purchasedDates": "、".join(sorted({e["date"] for e in this_month if e["kind"] == "购入"})),
        "remaining": pending,
        "continued": checks[-1]["quantity"] if checks else None,
        "isolated": snapshot.get("isolated"),
        "issue": issue,
    }


def monthly_arrivals(sources, filters, calendars):
    output = defaultdict(list)
    undated = []
    cutoff = max(calendars)
    end = calendars[cutoff][-1]
    for source in sources:
        place = location(source)
        if not matches(place, filters) or source["receiptDate"] > end:
            continue
        if not source["receiptDate"]:
            # Without an actual receipt date the source has no statistical month. Keep
            # the issue visible once, even when it has no dated purchase or disposition.
            undated.append({**source, "period": "日期待核", "issue": source.get("issue") or "缺实际接收日期"})
        events = sorted(
            (e for e in source.get("movements", []) if e.get("date") and e["date"] <= end), key=lambda e: e["date"]
        )
        for month, dates in calendars.items():
            if source["receiptDate"] > dates[-1]:
                continue
            active = [e for e in events if e["date"] <= dates[-1]]
            if not source["receiptDate"] and not any(e["date"][:7] == month for e in active):
                continue
            record = _period_row(place, source, active, dates[-1], month == cutoff)
            if record:
                output[month].append(record)
    for cases in output.values():
        cases.sort(key=lambda r: (r["receiptDate"], r["batchNo"], r["sourceId"]))
    return output, undated


def receipt_totals(records, end):
    """A receipt contributes its quantity once. Isolation and purchases stay separate from housing stock."""
    closing = [row for row in records if row["period"] == end and row["receiptDate"]]
    housing = [row for row in closing if row["facility"] == "bioisland" and row["species"] == "兔"]
    return {
        "receiptCount": sum(row["receiptDate"][:7] == row["period"] for row in records),
        "received": known_sum(item["received"] for item in records),
        "moved": known_sum(item["moved"] for item in records),
        "isolated": known_sum(item["isolated"] for item in housing),
        "missingIsolation": sum(item["isolated"] is None for item in housing) if housing else None,
        "arrivalIssues": len({item["sourceId"] for item in closing if item["issue"]}),
    }
