"""Immutable previews for paged reports, keyed by the complete read snapshot."""

import hashlib
import json
import sys
from itertools import chain

from server_app.cache import CACHE_MAX_ITEM_BYTES, cache_build_lock, cache_generation, cache_get, cache_set
from server_app.performance import measure_stage

from .deliveries import DeliveryRows, delivery_row
from .ledger import ledger, sheet_header
from .projection import digest
from .report_arrivals import ArrivalRows, IssueRows, receipt_page
from .report_daily import DailyRows, Sheet, calendar_days, location

PAGE_SIZE = 50
# Pack bounded, already-computed detail pages. Receipt records past the first
# two pages and calendar rows can be reconstructed from the exact input order.
_PREVIEW_ROWS = 2000


def sheet_inputs(payloads):
    """Include comparison sheets, import order and unambiguous record boundaries."""
    checksum = hashlib.sha256()
    records = []
    payloads = iter(payloads)
    size = 0
    for raw in payloads:
        size += sys.getsizeof(raw)
        if not isinstance(raw, str) or size > CACHE_MAX_ITEM_BYTES:
            return None, chain(records, (raw,), payloads)
        encoded = raw.encode()
        checksum.update(len(encoded).to_bytes(8))
        checksum.update(encoded)
        records.append(raw)
    return checksum.hexdigest(), records


def _pack(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def monthly_preview(rows, scope, build):
    """Share only identical projections. Always read fresh sheets and joined room metadata."""
    if not rows:
        return build()
    sheet_key, _ = sheet_inputs(row["payload"] for row in rows.values())
    if not sheet_key:
        return build()
    # Hash the ordered sheet payloads separately to avoid a second month-sized
    # JSON string. All remaining columns, including the join, affect the result.
    fields = [name for name in next(iter(rows.values())).keys() if name != "payload"]
    headers = [tuple(row[name] for name in fields) for row in rows.values()]
    if any(isinstance(value, bytes) for header in headers for value in header):
        return build()
    key = "husbandry_page::monthly:" + digest([scope, fields, headers, sheet_key])
    if (saved := cache_get(key)) is not None:
        return json.loads(saved)
    with cache_build_lock(key, None):
        if (saved := cache_get(key)) is not None:
            return json.loads(saved)
        generation = cache_generation()
        result = build()
        cache_set(key, _pack(result), expected_generation=generation)
        return result


def indexed_sheets(sheets, rooms, sheet_key):
    """Reuse headers across filters only after matching all ordered inputs, including the comparison month."""
    if not sheet_key:
        for sheet in sheets:
            yield sheet, None, digest(sheet)
        return
    key = "husbandry_page::sheets:" + digest([sheet_key, rooms])
    generation = cache_generation()
    if (stored := cache_get(key)) is not None:
        for header, version in json.loads(stored):
            yield None, header, version
        return
    index = []
    for sheet in sheets:
        header = sheet_header(sheet, rooms.get(sheet.get("roomId"), {}))
        version = digest(sheet)
        index.append((header, version))
        yield sheet, header, version
    cache_set(key, _pack(index), expected_generation=generation)


def _selection(report, body):
    selected = body.get("section", "overview")
    index = body.get("page", 1)
    if type(index) is int and index >= 1:
        for section in report["sections"]:
            if section["key"] == selected:
                return section, (index - 1) * PAGE_SIZE
    raise ValueError("请检查报表分表和页码")


def _reviewable(sources):
    return {s["sourceId"]: s for s in sources if s["canReview"]}


def _reviewed(records, reviewable, month):
    result = []
    for row in records:
        if (src := reviewable.get(row.get("sourceId"))) and row.get("period") == month:
            row = dict(
                row,
                revision=src["revision"],
                remaining=src["remaining"],
                earliest=max([src["receiptDate"], *(e["date"] for e in src["movements"])]),
            )
        result.append(row)
    return result


def _overview(report):
    return {
        **report,
        "sections": [
            dict(section, total=len(section["rows"]), rows=section["rows"] if section["key"] == "overview" else [])
            for section in report["sections"]
        ],
    }


@measure_stage("husbandry.page")
def render(report, sources, body):
    result = _overview(report)
    section, start = _selection(result, body)
    if section["key"] != "overview":
        records = next(s["rows"] for s in report["sections"] if s["key"] == section["key"])
        section["rows"] = _reviewed(records[start : start + PAGE_SIZE], _reviewable(sources), report["asOf"][:7])
    return result


def _coverage(records):
    if isinstance(records, DailyRows):
        return len(records)
    if isinstance(records, ArrivalRows):
        return min(2 * PAGE_SIZE, len(records))
    if isinstance(records, IssueRows):
        # Finish the page crossing from sheet issues into receipt issues.
        count = (len(records.projects) + PAGE_SIZE - 1) // PAGE_SIZE * PAGE_SIZE
        return min(_PREVIEW_ROWS, count, len(records))
    return min(_PREVIEW_ROWS, len(records))


@measure_stage("husbandry.page")
def _preview(report, rows, sources):
    reviewable = _reviewable(sources)
    header = _pack(_overview(report))
    remaining = CACHE_MAX_ITEM_BYTES - len(header)
    if remaining < 0:
        return None
    positions = {id(row): pos for pos, row in enumerate(rows)}
    packed, plans = [], []
    source_positions = None
    for section in report["sections"]:
        records = section["rows"]
        if section["key"] == "overview":
            continue
        if isinstance(records, DailyRows | DeliveryRows):
            if isinstance(records, DeliveryRows):
                if source_positions is None:
                    source_positions = {id(item): pos for pos, item in enumerate(sources)}
                value = _pack(records.plan(source_positions))
            else:
                value = _pack(records.plan(positions))
            remaining -= len(value)
            if remaining < 0:
                return None
        else:
            pages = []
            for start in range(0, _coverage(records), PAGE_SIZE):
                content = _pack(_reviewed(records[start : start + PAGE_SIZE], reviewable, report["asOf"][:7]))
                remaining -= len(content)
                if remaining < 0:
                    return None
                pages.append(content)
            value = tuple(pages)
            if isinstance(records, ArrivalRows | IssueRows) and _coverage(records) < len(records):
                if source_positions is None:
                    source_positions = {id(item): pos for pos, item in enumerate(sources)}
                plan = _pack(records.plan(source_positions))
                remaining -= len(plan)
                if remaining < 0:
                    return None
                plans.append((section["key"], plan))
        packed.append((section["key"], value))
    # Match the last reviewable source for a given id, including old split
    # receipts with duplicate ids. Keep the original positions, not their data.
    reviewers = _pack({key: source_positions[id(src)] for key, src in reviewable.items()}) if plans else b"{}"
    if len(reviewers) > remaining:
        return None
    return header, tuple(packed), tuple(plans), reviewers


@measure_stage("husbandry.page")
def _restore(preview, body, payloads, fingerprint, sources):
    header, details, plans, reviewers = preview
    result = json.loads(header)
    section, start = _selection(result, body)
    if section["key"] == "overview" or start >= section["total"]:
        return result
    data = dict(details)[section["key"]]
    if section["key"] == "deliveries":
        section["rows"] = [delivery_row(sources[pos]) for pos in json.loads(data)[start : start + PAGE_SIZE]]
    elif isinstance(data, bytes):

        def load(pos):
            sheet = json.loads(payloads[pos])
            row = ledger(sheet, fingerprint.rooms.get(sheet.get("roomId"), {}), fingerprint.end)
            return Sheet(row, location(row), calendar_days(row["month"], result["today"]))

        stop = min(start + PAGE_SIZE, section["total"])
        section["rows"] = DailyRows.read_page(json.loads(data), start, stop, load)
    elif start // PAGE_SIZE < len(data):
        section["rows"] = json.loads(data[start // PAGE_SIZE])
    elif (plan := dict(plans).get(section["key"])) is not None:
        offset, groups = json.loads(plan)
        if start < offset:
            return None
        records = receipt_page(
            groups, start - offset, PAGE_SIZE, sources, result["asOf"], issues=section["key"] == "issues"
        )
        positions = json.loads(reviewers)
        current = result["asOf"][:7]
        ids = {row["sourceId"] for row in records if row["period"] == current}
        reviewable = {key: sources[positions[key]] for key in ids if key in positions}
        section["rows"] = _reviewed(records, reviewable, current)
    else:
        return None
    return result


def page(fingerprint, sheet_key, payloads, as_of, body, sources, build):
    if not sheet_key:
        report, _, inputs = build()
        return render(report, inputs, body)
    # The streaming version already contains every nonempty arrival block,
    # plus the period, cutoff, rooms and filters. Today also affects old views.
    key = "husbandry_page::" + digest([fingerprint.finish([], []), sheet_key, as_of])

    def detail_key():
        # Only reached for a validated section and a page outside the preview.
        return key + ":" + digest([body["section"], body.get("page", 1)])

    def read():
        preview = cache_get(key)
        if preview is None:
            return None
        result = _restore(preview, body, payloads, fingerprint, sources)
        if result is None and (saved := cache_get(detail_key())) is not None:
            return json.loads(saved)
        return result

    result = read()
    if result is not None:
        return result
    # No database access inside this per-snapshot lock. Each participant
    # has already read and fingerprinted every input in its own transaction.
    with cache_build_lock(key, None):
        generation = cache_generation()
        result = read()
        if result is not None:
            return result
        report, rows, inputs = build()
        result = render(report, inputs, body)
        if cache_get(key) is None:
            preview = _preview(report, rows, inputs)
            if preview is None:
                return result
            cache_set(key, preview, expected_generation=generation)
        section, start = _selection(report, body)
        detail = section["rows"]
        if isinstance(detail, ArrivalRows | DeliveryRows) or (
            isinstance(detail, IssueRows) and start >= len(detail.projects)
        ):
            return result
        if section["key"] != "overview" and _coverage(detail) <= start < len(detail):
            cache_set(detail_key(), _pack(result), expected_generation=generation)
        return result
