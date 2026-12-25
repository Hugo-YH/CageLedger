"""Generate one consistent source snapshot for both the paged view and streamed export."""

from collections import Counter
from datetime import date, timedelta

from server_app.runtime_logging import log_stage
from server_app.shared import clean_text
from server_app.shared.concurrency import require_exact_version

from . import repository as repo
from .arrivals import arrivals, digest, today
from .ledger import last_date, ledger
from .projection import ReportVersion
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
        sources = list(arrivals(conn, end, rooms=rooms, report_version=None if export else fingerprint))
    rows = []
    versions = []
    identities = Counter()
    with _stage("sheets"):
        for sheet in repo.sheets(conn, start, end[:7]):
            versions.append(digest(sheet))
            row = ledger(sheet, rooms.get(sheet.get("roomId"), {}), end)
            identities[row["month"], row["roomId"], row["iacuc"]] += 1
            rows.append(row)
        prior = {}
        for row in rows:
            if identities[row["month"], row["roomId"], row["iacuc"]] > 1:
                row["issues"].append("同房间同伦理有多张表，请核对")
                continue
            key = (row["roomId"], row["iacuc"])
            before = prior.get(key)
            prior[key] = row
            if before and row["roomId"] and before["confirmed"] and before["animals"] is not None:
                previous = (date.fromisoformat(row["month"] + "-01") - timedelta(days=1)).isoformat()[:7]
                if before["month"] == previous and row["opening"] is not None and before["animals"] != row["opening"]:
                    row["issues"].append("期初只数与上月确认结余不一致")
    with _stage("version"):
        version = fingerprint.finish(sources, versions)
    if export:
        require_exact_version(version, body.get("version"), "报表来源已变化，请刷新后重新导出")
    with _stage("aggregate"):
        report = build_report(period, rows, sources, as_of, filters, include_charts=not export)
    report["version"] = version
    report["filters"] = filters
    if export:
        return report
    selected = body.get("section", "overview")
    index = body.get("page", 1)
    if type(index) is not int or index < 1 or selected not in {s["key"] for s in report["sections"]}:
        raise ValueError("请检查报表分表和页码")
    options = {k: {} for k in ("roomId", "species", "pi", "iacuc")}
    for r in [*rows, *sources]:
        for key, values in options.items():
            if r[key]:
                values[r[key]] = r["roomName"] if key == "roomId" else r[key]
    report["options"] = {
        k: [{"label": v, "value": id_} for id_, v in sorted(values.items(), key=lambda pair: pair[1])]
        for k, values in options.items()
    }
    reviewable = {s["sourceId"]: s for s in sources if s["canReview"]}
    report["pageSize"] = 50
    report["today"] = as_of
    for section in report["sections"]:
        records = section["rows"]
        section["total"] = len(records)
        if section["key"] == "overview":
            continue
        if section["key"] != selected:
            section["rows"] = []
            continue
        section["rows"] = records[(index - 1) * 50 : index * 50]
        for r in section["rows"]:
            if (src := reviewable.get(r.get("sourceId"))) and r.get("period") == end[:7]:
                r["revision"] = src["revision"]
                r["remaining"] = src["remaining"]
                r["earliest"] = max([src["receiptDate"], *(e["date"] for e in src["movements"])])
    return report
