"""Reconcile physical receipts, linked purchases and isolation movements by event month."""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import NamedTuple

from .arrivals import _receipt_status
from .deliveries import known_delivery
from .ledger import last_date
from .report_daily import known_sum, location, matches

KINDS = {"购入": "moved", "死亡": "isolationDeaths", "退回": "returned", "取材": "isolationSampled", "其他": "other"}


def _snapshot(source, events, day, last):
    # The snapshot from the caller has already verified edits, eligibility and the activation date.
    if last:
        return source
    if source.get("trackingStart"):
        return _receipt_status(source, events, source["trackingStart"], day)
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


class _Changes(NamedTuple):
    counts: dict
    purchased_dates: str
    continued: int | None


def _changes(events):
    counts = dict.fromkeys(KINDS.values(), 0)
    dates = set()
    continued = None
    for event in events:
        kind = event["kind"]
        if key := KINDS.get(kind):
            counts[key] += event["quantity"]
        if kind == "购入":
            dates.add(event["date"])
        elif kind == "继续隔离":
            continued = event["quantity"]
    return _Changes(counts, "、".join(sorted(dates)), continued)


_NO_CHANGES = _changes(())


@dataclass(slots=True)
class _Arrival:
    """One monthly balance. Keep the original source and place shared across months."""

    source: dict
    place: dict
    arrived: bool
    remaining: int | None
    isolated: int | None
    issue: str
    changes: _Changes

    @property
    def received(self):
        return self.source.get("quantity") if self.arrived and self.source.get("verified") else None

    def detail(self, period):
        counts, dates, continued = self.changes
        return {
            **self.place,
            **counts,
            "period": period,
            "batchId": self.source["batchId"],
            "sourceId": self.source["sourceId"],
            "batchNo": self.source["batchNo"],
            "receiptDate": self.source["receiptDate"],
            "expectedDate": self.source["expectedDate"],
            "quantity": self.source.get("quantity") if self.arrived else None,
            "verified": "已核实" if self.source.get("verified") else "待核对",
            "received": self.received,
            "purchasedDates": dates,
            "remaining": self.remaining,
            "continued": continued,
            "isolated": self.isolated,
            "issue": self.issue,
        }


class ArrivalRows(Sequence):
    """Expand only the rows used by the requested page or workbook iterator."""

    def __init__(self, groups):
        self.groups = [(month, rows) for month, rows in groups if rows]
        self.count = sum(len(group) for _, group in self.groups)

    def plan(self, positions):
        return 0, [(month, [positions[id(item.source)] for item in group]) for month, group in self.groups]

    def __len__(self):
        return self.count

    def __iter__(self):
        for month, group in self.groups:
            for item in group:
                yield item.detail(month)

    def __getitem__(self, index):
        if isinstance(index, slice):
            return [self[n] for n in range(*index.indices(self.count))]
        if index < 0:
            index += self.count
        if index >= 0:
            for month, group in self.groups:
                if index < len(group):
                    return group[index].detail(month)
                index -= len(group)
        raise IndexError(index)


def _period_row(place, source, events, day, last):
    month = day[:7]
    receipt = source["receiptDate"]
    this_month = [e for e in events if e["date"][:7] == month] if events else ()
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
    # The purchase total may predate the report. Only include this month's movements.
    changes = _changes(this_month) if this_month else _NO_CHANGES
    return _Arrival(source, place, received, pending, snapshot.get("isolated"), issue, changes)


class IssueRows(Sequence):
    """Keep source references and expand receipt issues only on the requested page."""

    def __init__(self, projects, closing, undated, period):
        self.period = period
        self.projects = projects
        self.closing = [record for record in closing if record.issue]
        self.undated = undated

    def plan(self, positions):
        return len(self.projects), [
            (self.period if self.closing else "", [positions[id(case.source)] for case in self.closing]),
            ("", [positions[id(source)] for source in self.undated]),
        ]

    def __len__(self):
        return len(self.projects) + len(self.closing) + len(self.undated)

    def __getitem__(self, index):
        if isinstance(index, slice):
            return [self[n] for n in range(*index.indices(len(self)))]
        if index < 0:
            index += len(self)
        if not 0 <= index < len(self):
            raise IndexError(index)
        if index < len(self.projects):
            return self.projects[index]
        index -= len(self.projects)
        if index < len(self.closing):
            period = self.period
            item = self.closing[index].detail(period)
        else:
            item = self.undated[index - len(self.closing)]
            period = "日期待核"
        return _receipt_issue(item, period)


def _receipt_issue(item, period):
    return {
        **location(item),
        "period": period,
        "batchId": item["batchId"],
        "sourceId": item["sourceId"],
        "batchNo": item["batchNo"],
        "source": "接收登记",
        "issue": item.get("issue") or "缺实际接收日期",
    }


def _movements(source, end):
    return sorted(
        (e for e in source.get("movements", []) if e.get("date") and e["date"] <= end), key=lambda e: e["date"]
    )


def receipt_page(groups, start, size, sources, cutoff, *, issues):
    """Load a selected slice by its source positions, preserving duplicate receipt IDs."""
    page = []
    for month, positions in groups:
        if start >= len(positions):
            start -= len(positions)
            continue
        stop = start + size - len(page)
        if month:
            end = min(last_date(month), cutoff)
        for pos in positions[start:stop]:
            source = sources[pos]
            if not month:
                page.append(_receipt_issue(source, "日期待核"))
                continue
            row = _period_row(location(source), source, _movements(source, end), end, end == cutoff).detail(month)
            page.append(_receipt_issue(row, month) if issues else row)
        if len(page) == size:
            break
        start = 0
    return page


@dataclass(slots=True)
class _MonthlyReceipts:
    """Accumulate once, before sorting. A carried balance is never a new receipt."""

    period: str
    facility: str
    species: str
    deliveries: int = 0
    orders: set = field(default_factory=set)
    delivered: int | None = None
    without_quantity: int = 0
    uncompleted: int = 0
    verified: int = 0
    mismatches: int = 0
    receipts: int = 0
    received: int | None = None
    moved: int | None = None
    isolated: int | None = None
    missing: int | None = None
    issues: set = field(default_factory=set)

    def add_delivery(self, source):
        actual, verified, known = known_delivery(source)
        self.deliveries += 1
        self.orders.add(source["batchId"])
        self.uncompleted += bool(source.get("incomplete"))
        self.verified += verified is not None
        self.mismatches += actual is not None and verified is not None and actual != verified
        if known is None:
            self.without_quantity += 1
        else:
            self.delivered = (self.delivered or 0) + known

    def add(self, row):
        self.receipts += row.arrived
        self.moved = (self.moved or 0) + row.changes.counts["moved"]
        received = row.received
        if received is not None:
            self.received = (self.received or 0) + received
        if not row.source["receiptDate"]:
            return
        if row.issue:
            self.issues.add(row.source["sourceId"])
        if self.facility == "bioisland" and self.species == "兔":
            self.missing = (self.missing or 0) + (row.isolated is None)
            if row.isolated is not None:
                self.isolated = (self.isolated or 0) + row.isolated


def _balances(place, source, ends, cutoff):
    """Yield a frozen month-end balance for each month where this receipt is relevant."""
    receipt = source["receiptDate"]
    events = _movements(source, ends[cutoff]) if source.get("movements") else ()
    if not events and receipt and source.get("trackingStart"):
        # With no movements the only date-dependent check in _receipt_status
        # is reaching the expected move-in day. Never replay the receipt as
        # another arrival, or substitute a prior balance for the closing one.
        carried = {}
        received_month = receipt[:7]
        expected = source["expectedDate"]
        # Only _balance projections have a signed closing revision. If both
        # dates are on the same side of the due date, their status is equal.
        # Unversioned imports retain the independent historical calculation.
        closing_due = bool(expected and expected <= ends[cutoff])
        projected = bool(source.get("revision") and not source.get("movements"))
        for month, day in ends.items():
            if receipt > day:
                continue
            due = bool(expected and expected <= day)
            use_closing = month == cutoff or (projected and due == closing_due)
            if month == received_month:
                yield month, _period_row(place, source, (), day, use_closing)
            else:
                key = (due, use_closing)
                if key not in carried:
                    carried[key] = _period_row(place, source, (), day, use_closing)
                yield month, carried[key]
        return
    for month, day in ends.items():
        if receipt > day:
            continue
        active = [e for e in events if e["date"] <= day] if events else ()
        if not receipt and not any(e["date"][:7] == month for e in active):
            continue
        yield month, _period_row(place, source, active, day, month == cutoff)


def monthly_arrivals(sources, selection, calendars, period):
    output = defaultdict(list)
    totals = defaultdict(dict)
    undated = []
    cutoff = max(calendars)
    ends = {month: dates[-1] for month, dates in calendars.items()}
    eligible = []
    deliveries = []
    for source in sources:
        if source["receiptDate"] > ends[cutoff]:
            continue
        place = location(source)
        if not matches(place, selection):
            continue
        if not source["receiptDate"]:
            # Keep undated issues in input order even if movements have dates.
            undated.append(source)
            if not source.get("movements"):
                continue
        eligible.append((source, place))

    # The sort key is independent of month. Sort once before distributing
    # carried balances, preserving import order on tied dates and identifiers.
    eligible.sort(key=lambda item: (item[0]["receiptDate"], item[0]["batchNo"], item[0]["sourceId"]))
    for source, place in eligible:
        key = place["facility"], place["species"]
        received = source["receiptDate"][:7]
        if received in calendars:
            buckets = totals[received]
            if key not in buckets:
                buckets[key] = _MonthlyReceipts(received, *key)
            buckets[key].add_delivery(source)
            if received.startswith(period):
                deliveries.append(source)
        if source.get("incomplete"):
            continue
        for month, record in _balances(place, source, ends, cutoff):
            if record is not None:
                output[month].append(record)
                buckets = totals[month]
                if key not in buckets:
                    buckets[key] = _MonthlyReceipts(month, *key)
                buckets[key].add(record)
    return output, undated, totals, deliveries


def receipt_totals(groups, end):
    """Sum flows across the period. Isolation and unresolved issues use only the closing month."""
    closing = [group for group in groups if group.period == end]
    return {
        "deliveryCount": sum(group.deliveries for group in groups),
        "deliveryOrders": len(set().union(*(group.orders for group in groups))),
        "delivered": known_sum(group.delivered for group in groups),
        "unquantifiedDeliveries": sum(group.without_quantity for group in groups),
        "openDeliveries": sum(group.uncompleted for group in groups),
        "verifiedDeliveries": sum(group.verified for group in groups),
        "deliveryMismatches": sum(group.mismatches for group in groups),
        "receiptCount": sum(group.receipts for group in groups),
        "received": known_sum(group.received for group in groups),
        "moved": known_sum(group.moved for group in groups),
        "isolated": known_sum(group.isolated for group in closing),
        "missingIsolation": known_sum(group.missing for group in closing),
        "arrivalIssues": len(set().union(*(group.issues for group in closing))),
    }
