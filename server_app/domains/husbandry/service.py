"""Generate one consistent source snapshot for both the paged view and streamed export."""

import json
from collections import Counter
from datetime import date, timedelta
from functools import partial
from itertools import chain

from server_app.runtime_logging import log_stage
from server_app.shared import clean_text
from server_app.shared.concurrency import require_exact_version

from . import page_cache
from . import repository as repo
from .arrivals import arrivals, today
from .ledger import last_date, ledger
from .projection import ReportVersion
from .report_daily import criteria, location, matches
from .reports import build_report


def _stage(name):
    return log_stage("husbandry", name, component="husbandry", slow_only=True)


def snapshot(conn, body, export=False):
    period = clean_text(body.get("period"))
    as_of = today()
    first = period + "-01" if len(period) == 4 else period
    last = period + "-12" if len(period) == 4 else period
    end = min(last_date(last), as_of)
    if first > as_of[:7] or first < "0001-02":
        raise ValueError("请检查报表日期")
    start = (date.fromisoformat(first + "-01") - timedelta(days=1)).isoformat()[:7]
    filters = {key: clean_text(body.get(key)) for key in ("facility", "roomId", "species", "pi", "iacuc")}
    rooms = repo.rooms(conn)
    fingerprint = ReportVersion(period, end, filters, rooms)
    with _stage("batches"):
        sources = arrivals(conn, end, rooms=rooms, report_version=None if export else fingerprint, include_open=True)
    compute = partial(_report, fingerprint, as_of, body, export, sources)
    if not fingerprint.cacheable:
        result = compute(repo.sheets(conn, start, end[:7]))
        if export:
            return result
        report, _, inputs = result
        return page_cache.render(report, inputs, body)
    with _stage("sheets"):
        sheet_key, payloads = page_cache.sheet_inputs(repo.sheet_payloads(conn, start, end[:7]))
    return page_cache.page(
        fingerprint,
        sheet_key,
        payloads,
        as_of,
        body,
        sources,
        partial(compute, map(json.loads, payloads), payloads, sheet_key),
    )


def _sheet_rows(fingerprint, sheets, payloads, sheet_key):
    """Retain every sheet position and version, but only expand balances needed by the selection."""
    rooms, end = fingerprint.rooms, fingerprint.end
    selection = criteria(fingerprint.filters) if sheet_key else ()
    rows, versions = [], []
    identities = Counter()
    for pos, (sheet, header, version) in enumerate(page_cache.indexed_sheets(sheets, rooms, sheet_key)):
        versions.append(version)
        if selection and not matches(location(header), selection):
            row = header
        else:
            if sheet is None:
                sheet = json.loads(payloads[pos])
            row = ledger(sheet, rooms.get(sheet.get("roomId"), {}), end, header)
        identities[row["month"], row["roomId"], row["iacuc"]] += 1
        rows.append(row)

    prior = {}
    for pos, row in enumerate(rows):
        key = (row["roomId"], row["iacuc"])
        if identities[row["month"], *key] > 1:
            if "days" in row:
                row["issues"].append("同房间同伦理有多张表，请核对")
            continue
        previous = prior.get(key)
        prior[key] = pos
        if previous is None or not row["roomId"] or row.get("opening") is None:
            continue
        before = rows[previous]
        month = (date.fromisoformat(row["month"] + "-01") - timedelta(days=1)).isoformat()[:7]
        if before["month"] != month:
            continue
        # A new PI can match even when the previous month's confirmed sheet did not.
        if "days" not in before:
            sheet = json.loads(payloads[previous])
            before = ledger(sheet, rooms.get(sheet.get("roomId"), {}), end)
        if before["confirmed"] and before["animals"] is not None and before["animals"] != row["opening"]:
            row["issues"].append("期初只数与上月确认结余不一致")
    return rows, versions


def _report(fingerprint, as_of, body, export, sources, sheets, payloads=None, sheet_key=None):
    period, filters = fingerprint.period, fingerprint.filters
    with _stage("batches"):
        sources = list(sources)
    with _stage("sheets"):
        rows, versions = _sheet_rows(fingerprint, sheets, payloads, sheet_key)
    with _stage("version"):
        version = fingerprint.finish(sources, versions)
    if export:
        require_exact_version(version, body.get("version"), "报表来源已变化，请刷新后重新导出")
    with _stage("aggregate"):
        report = build_report(period, rows, sources, as_of, filters, include_charts=not export)
    report["version"] = version
    if export:
        report["roomLabel"] = fingerprint.rooms.get(filters["roomId"], {}).get("name")
        return report
    options = {k: {} for k in ("roomId", "species", "pi", "iacuc")}
    for r in chain(rows, sources):
        for key, values in options.items():
            if r[key]:
                values[r[key]] = r["roomName"] if key == "roomId" else r[key]
    report["options"] = {
        k: [{"label": v, "value": id_} for id_, v in sorted(values.items(), key=lambda pair: pair[1])]
        for k, values in options.items()
    }
    report["pageSize"] = page_cache.PAGE_SIZE
    report["today"] = as_of
    return report, rows, sources
