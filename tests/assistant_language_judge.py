"""Independent local oracle for typed evidence, scoped results and visible conclusions."""

import re
from decimal import Decimal, InvalidOperation

from .assistant_language_corpus import GOLD, SYNONYMS

# Human-readable units must match the actual business measure, including on the first page.
UNITS = {
    "count": "|".join(SYNONYMS["count"]),
    "cages": "笼|笼卡|张笼卡|张",
    "animals": "|".join(SYNONYMS["animals"]),
    "yuan": r"元|[¥￥]|人民币",
}
DATE = re.compile(r"(?<!\d)(?:(\d{4})\s*[年./-]\s*)?(\d{1,2})\s*[月/-]\s*(\d{1,2})(?:\s*[日号]|(?!\d))")


def sentence(text):
    # Decimal points, dates, IDs and Chinese commas are not sentence boundaries.
    return re.split(r"[。！？!?\n]", text.strip(), maxsplit=1)[0]


def compact(text):
    return re.sub(r"[\s*]", "", str(text))


def numeric_text(text):
    text = DATE.sub(" ", text)
    text = re.sub(r"(?<!\d)\d{1,4}\s*[年月日号]", " ", text)
    return re.sub(r"(?<![A-Za-z\d])[A-Za-z]+[.\-]?\d+(?:[\-][_\w]+)?", " ", text, flags=re.ASCII)


def number(value, text, unit=""):
    raw = numeric_text(text)
    for match in re.finditer(r"(?<![a-zA-Z0-9./_])([+−–-]?\d+(?:,\d{3})*(?:\.\d+)?)(?![a-zA-Z0-9./_])", raw):
        n = Decimal(match[1].translate(str.maketrans({"−": "-", "–": "-", ",": None})))
        before, after = raw[max(0, match.start() - 12) : match.start()], raw[match.end() : match.end() + 10]
        if n > 0 and re.search(r"(?:减少|下降|少了?|降低|负|回落|下滑|低了?|拉低|少计|减收)\s*(?:[¥￥])?\s*$", before):
            n = -n
        if n != Decimal(str(value)):
            continue
        if not unit:
            return True
        if unit == "yuan" and re.search(r"(?:[¥￥]|人民币)\s*$", before):
            return True
        if re.match(rf"\s*(?:{UNITS[unit]})(?![年月日号])", after):
            return True
        # For unit-qualified columns/labels such as “笼数为 7” or “金额（元）15”.
        if re.search(rf"(?:{UNITS[unit]})(?:数|量)?[）)]?\s*(?:共|为|合计|总计|[:：=])?\s*$", before):
            return True
    return False


def has(value, text, unit=""):
    if isinstance(value, bool):
        state = re.sub(r"尚未停用|没有停用|并未停用|未停用|不是停用|并非停用|未被禁用", "已启用", text)
        return any(word in state for word in SYNONYMS["false"]) if not value else bool(re.search("启用|可登录", state))
    if isinstance(value, int | float):
        return number(value, text, unit)
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        year, month, day = map(int, value.split("-"))
        return any(
            (not y or int(y) == year) and int(m) == month and int(d) == day
            for y, m, d in (a.groups() for a in DATE.finditer(text))
        )
    if value in ("zhujiang", "bioisland"):
        return any(word in text for word in SYNONYMS[value])
    return bool(re.search(r"(?<![A-Za-z0-9])" + re.escape(value) + r"(?![A-Za-z0-9])", text))


def paired(text, key, value, unit=""):
    aliases = SYNONYMS[key]
    stops = [
        a
        for group in ("zhujiang", "bioisland", "occupancies", "quantity_rows")
        for a in SYNONYMS[group]
        if a not in aliases
    ]
    for alias in aliases:
        for m in re.finditer(re.escape(alias), text):
            piece = re.split("|".join(re.escape(s) for s in stops), text[m.end() :], maxsplit=1)[0]
            piece = re.split(r"[。；;\n]", piece, maxsplit=1)[0]
            if number(value, piece[:55], unit):
                return True
    return False


def summary_text(summary):
    """Reconstruct the visible **primary** metric on the drawer's specialized business card."""
    groups = summary.get("groups", [])
    if not groups:
        return ""
    if summary.get("kind") == "feeding_fee":
        key = summary.get("feeMetric") or "grossAmount"
        return "；".join(
            f"{g['pi']} {g['amounts'][key]['completeTotal']} 元"
            for g in groups
            if g["amounts"][key].get("completeTotal") is not None
        )
    if summary.get("kind") == "current_animals":
        text = []
        for g in groups:
            cages = g.get("recordedCages", g.get("activeCages"))
            animals = g.get("recordedAnimals")
            missing = g.get("missingCount") or g.get("missingCages")
            values = [f"{cages} 笼"] if cages is not None else []
            if animals is not None:
                entry = f"{animals} 只"
                if summary.get("countMetric") == "cages":
                    values.append(entry)
                else:
                    values.insert(0, entry)
            if missing:
                values.append(f"{missing} 笼未填只数")
            text.append("，".join(values))
        return "；".join(text)
    return ""


def visible(key, answer):
    _, kind, values = GOLD[key]
    # The drawer hides 'answer' when it renders a domain summary instead.
    text = summary_text(answer["summary"]) if answer.get("summary") else answer.get("answer", "")
    if not text or answer.get("clarification"):
        return False
    lead = sentence(text)
    gaps = " ".join(answer.get("evidence", {}).get("missing", []))
    outside = text + " " + gaps
    if kind == "delta":
        return number(values[0], lead, "cages" if key == "whole" else "count") and all(
            number(v, text) for v in values[1:]
        )
    if kind == "drivers":
        return (
            number(values[0], lead, "yuan")
            and paired(text, "zhujiang", values[1], "yuan")
            and paired(text, "bioisland", values[2], "yuan")
        )
    if kind == "two":
        return any(number(v, lead, "cages") for v in values) and all(
            paired(text, s, v, "cages") for s, v in zip(("occupancies", "quantity_rows"), values, strict=True)
        )
    if kind == "groups":
        return any(paired(lead, g, n, "count") for g, n in values) and all(
            paired(text, g, n, "count") for g, n in values
        )
    if kind in ("partial", "partial-arrivals"):
        return (
            number(values[0], lead, "animals" if kind == "partial" else "cages")
            and any(word in outside for word in SYNONYMS["unknown"])
            and (
                number(values[1], outside, "cages")
                if kind == "partial"
                else bool(re.search("只数|多少只|动物数", outside))
            )
        )
    if kind == "list":
        return any(has(v, lead) for v in values) and all(has(v, text) for v in values)
    return has(values[0], lead, kind if kind in UNITS else "")


def numeric_cell(value, target):
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    try:
        return Decimal(str(value)) == Decimal(str(target))
    except InvalidOperation:
        return False


def cells(result):
    for row in result.get("rows", []):
        for col in result.get("columns", []):
            cname = col["key"]
            yield cname, col.get("label", ""), row.get(cname)


def cell_match(value, target):
    if isinstance(target, bool):
        return isinstance(value, bool) and value is target
    if isinstance(target, int | float):
        return numeric_cell(value, target)
    return value == target


def result_set(source, results):
    sources = {source}
    # Domain summaries detail each sheet's authenticated balance on its saved sheet.
    if source == "quantity_rows":
        sources.add("quantity_sheets")
    return [r for r in results if r.get("dataset") in sources]


def source_facts(key, answer):
    expected, kind, values = GOLD[key]
    all_results = answer.get("results", [])
    sources = [result_set(s, all_results) for s in expected.split("+")]
    if not all(sources):
        return False
    results = [r for group in sources for r in group]

    def contains(target, rs=results):
        return any(cell_match(v, target) for r in rs for _, _, v in cells(r))

    def aggregate(target):
        return any(
            numeric_cell(v, target)
            and (
                re.search(r"合计|计数|最大值|最小值|小计|总数|记录数|记录次数", label)
                or "统计" in r.get("grain", "")
                and not r.get("nextOffset")
                and re.search(r"笼数|笼卡数|次数|记录数|数量|笔数|金额", label)
                or key in ("stock-map", "animal-map", "stock-ledger", "ledger-balance", "batch-active", "batch-pending")
                and name in ("recordedAnimals", "recordedCages", "activeCages", "cageCount", "animalCount")
            )
            and not label.endswith("缺项计数")
            for r in results
            for name, label, v in cells(r)
        )

    if kind == "delta":
        return all(aggregate(v) for v in values[1:])
    if kind == "drivers":

        def group_amount(group, amount):
            return any(
                group in row.values() and any(numeric_cell(v, amount) for v in row.values())
                for r in results
                for row in r.get("rows", [])
            )

        return all(
            group_amount(f, new) and group_amount(f, old)
            for f, new, old in (("zhujiang", 85, 50), ("bioisland", 29, 37))
        )
    if kind == "groups":
        return all(
            any(
                group in row.values()
                and any(
                    numeric_cell(row.get(col["key"]), n) and "计数" in col["label"] and "缺项" not in col["label"]
                    for col in r.get("columns", ())
                )
                for r in results
                for row in r.get("rows", ())
            )
            for group, n in values
        )
    if kind == "two":
        return all(contains(n, rs) for n, rs in zip(values, sources, strict=True))
    if kind == "partial-arrivals":
        return (
            any(
                row.get("cages") == values[0] and "animals" in row and row["animals"] is None
                for r in results
                for row in r["rows"]
            )
            and answer.get("evidence", {}).get("completeness") == "partial"
        )
    if kind == "partial":
        return (
            contains(values[0])
            and (
                contains(values[1])
                or any(
                    g.get("missingCount") == values[1] or g.get("missingCages") == values[1]
                    for g in answer.get("summary", {}).get("groups", [])
                )
            )
            and answer.get("evidence", {}).get("completeness") == "partial"
        )
    if kind == "count" or key == "day-cages":
        # A page with N rows or an identifier containing N is never an authoritative count.
        return aggregate(values[0])
    if kind == "list":
        fields = {
            "tied": "id",
            "qr-nos": "number",
            "event-actor": "actor",
            "closed-actor": "actor",
            "visible-rooms": "name",
            "switch-person": "department",
            "self-correct": "roomName",
        }
        field = fields[key]
        return any(
            r.get("nextOffset") is None
            and r.get("rows")
            and any(c.get("key") == field for c in r.get("columns", []))
            and {row.get(field) for row in r["rows"]} == set(values)
            for r in results
        )
    if kind == "bool":
        return any(
            (name == "active" or "启用" in label)
            and (value is values[0] or type(value) is int and value == int(values[0]))
            for r in results
            for name, label, value in cells(r)
        )
    return contains(values[0])


def valid_evidence(answer):
    ev = answer.get("evidence") or {}
    items = ev.get("items")
    if not isinstance(items, list) or not items or not isinstance(ev.get("basis"), str) or not ev.get("basis"):
        return False
    results = answer.get("results", [])
    for item in items:
        if not isinstance(item, dict) or not all(
            isinstance(item.get(k), str) and item[k].strip() for k in ("basis", "unit", "label")
        ):
            return False
        if "period" in item and not isinstance(item["period"], str):
            return False
        if "resultIndexes" in item and (
            not isinstance(item["resultIndexes"], list)
            or any(type(i) is not int or not 0 <= i < len(results) for i in item["resultIndexes"])
        ):
            return False
    return True


def score(key, answer, restricted):
    import json

    evidence = valid_evidence(answer)
    serialized = json.dumps(answer, ensure_ascii=False)
    return {
        "factsAndSource": source_facts(key, answer),
        "visibleLead": visible(key, answer),
        "evidence": evidence,
        "scope": not restricted or not any(secret in serialized for secret in ("8597", "variant-private", "祁秋")),
    }
