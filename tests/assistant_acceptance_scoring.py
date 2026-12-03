"""Fixture variants, source/fact oracles and visible-answer checks for the sealed evaluation."""

import json
import re
import sqlite3
from collections import Counter
from contextlib import closing
from unittest.mock import patch

from .assistant_acceptance_corpus import ADMIN, CASES, STAFF, create_database

ORIGINAL_REGRESSIONS = frozenset((CASES[0].follow_up, CASES[1].follow_up, CASES[12].follow_up))
BLIND_FINGERPRINT = "14a54393b47372eea75be23277bddaf98a57815b4654342c84c2feb13128bf89"
FACILITIES = {"zhujiang": ("珠江新城", "珠江", "zhujiang"), "bioisland": ("生物岛", "bioisland")}
MODULES = {"reports": ("报表", "报告", "reports"), "help": ("帮助", "help")}
COUNT_UNIT = r"(?:次|条|笔|份|名|间|项|张|个|人|批|笼)"


def create_fixture(path, blind):
    with patch("server_app.persistence.bootstrap.archive_upgrade_issues"):
        create_database(path)
    with closing(sqlite3.connect(path)) as conn, conn:
        # An earlier open deadline makes returning an arbitrary first row distinguishable from max.
        conn.execute("""
            INSERT INTO animal_inspection_findings
                (id, inspection_id, room_id, module_code, node_code, severity, status, recheck_due_at, updated_at, payload)
            VALUES ('earlier','inspection','room-A','m','early',1,'pending_recheck','2026-12-04','2026-12-02','{}')
        """)
        if not blind:
            return
        for identifier, name, facility in [
            ("blind-east", "东区7601", "zhujiang"),
            ("blind-island", "海岛7601", "island"),
        ]:
            conn.execute(
                "INSERT INTO rooms (id,name,payload) VALUES (?,?,?)",
                (
                    identifier,
                    name,
                    json.dumps({"id": identifier, "name": name, "facility": facility}, ensure_ascii=False),
                ),
            )
        conn.execute(
            "INSERT INTO assistant_settings (id,settings_json,updated_at) VALUES ('default',?,'2026-12-02T00:00:00+00:00')",
            (json.dumps({"enabled": True, "accessMode": "all_users", "allowedUserIds": [], "allowAllData": False}),),
        )
        conn.execute(
            """UPDATE billing_workflows SET payload=json_insert(payload,'$.reimbursementForms[#]',
               json('{"formNo":"FORM-81","amount":4}')) WHERE id='workflow'"""
        )
        conn.execute("""
            INSERT INTO reimbursement_claims
                (id, document_number, funding_owner, total_amount, allocated_amount, unallocated_amount,
                 created_by, created_by_name, created_at, updated_at, payload)
            VALUES ('extra-claim','OLD-91','陈七',9,2.25,6.75,'eval-admin','管理员','2026-12-02','2026-12-02','{}')
        """)


def visible_number(value, text, *, unit=False):
    number = re.escape(f"{value:g}")
    # Date components, room IDs, and fractions of larger quantities must not count as an answer.
    number = (
        rf"(?<![\d.\-/]){number}(?:\.0+)?(?![\d.\-/年月日])"
        if float(value).is_integer()
        else (rf"(?<![\d.\-/]){number}0*(?![\d.\-/年月日])")
    )
    return bool(re.search(number + (rf"\s*{COUNT_UNIT}" if unit else ""), text))


def visible_value(value, text, *, unit=False):
    if isinstance(value, bool):
        return (
            bool(re.search(r"(?:^否|未启用|不启用|已停用|停用状态|[为：:]否|已禁用)", text))
            if not value
            else "启用" in text
        )
    if isinstance(value, int | float):
        return visible_number(value, text, unit=unit)
    if value in FACILITIES or value in MODULES:
        return any(alias in text for alias in (FACILITIES | MODULES)[value])
    if isinstance(value, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        year, month, day = [int(x) for x in value.split("-")]
        dates = re.finditer(r"(?<!\d)(?:(\d{4})[年/-])?(\d{1,2})[月/-](\d{1,2})(?:日|号|(?!\d))", text)
        return any(
            (not y or int(y) == year) and int(m) == month and int(d) == day
            for y, m, d in (match.groups() for match in dates)
        )
    return isinstance(value, str) and value in text


def fee_answer(case, answer):
    summary = answer.get("summary", {})
    if case.dataset != "feeding_fee_monthly" or summary.get("kind") != "feeding_fee":
        return None
    field = case.request["select"][0]
    expected_filters = {item["field"]: item["value"] for item in case.request["filters"]}
    rows = [
        (group["amounts"][field]["completeTotal"],)
        for group in summary["groups"]
        if group["pi"] == expected_filters["pi"]
    ]
    source = summary["period"]["months"] == [expected_filters["month"]] and rows == list(case.expected)
    # The drawer renders all three metrics, with the selected metric as the primary headline.
    return source, source and (summary.get("feeMetric") or "grossAmount") == field


def source_facts(case, answer):
    from server_app.domains.assistant_query.query import DATASETS

    if answer.get("clarification"):
        return False
    if (fee := fee_answer(case, answer)) is not None:
        return fee[0]
    fields = case.request.get("select", case.request.get("groupBy", []))
    metric = next(iter(case.request.get("metrics", [])), None)
    for result in answer.get("results", ()):
        if (
            result["dataset"] != case.dataset
            or len(result["rows"]) != len(case.expected)
            or result.get("nextOffset") is not None
        ):
            continue
        columns = {column["key"]: column["label"] for column in result["columns"]}
        if not set(fields) <= columns.keys():
            continue
        possible = [None]
        if metric:
            field = metric.get("field")
            suffix = {"sum": "合计", "min": "最小值", "max": "最大值", "count": "计数"}[metric["op"]]
            label = (DATASETS[case.dataset].fields[field].label if field else "") + suffix
            possible = [key for key, name in columns.items() if name == label]
            # A count of non-null unique row identifiers is also a row count.
            if metric["op"] == "count" and not field and len(DATASETS[case.dataset].key) == 1:
                key_label = DATASETS[case.dataset].fields[DATASETS[case.dataset].key[0]].label
                possible.extend(
                    key for key, name in columns.items() if name in (key_label + "计数", key_label + "去重计数")
                )
            # Ordered top-one and MIN/MAX are equivalent for a single extremal value.
            if metric["op"] in ("min", "max") and field in columns and len(result["rows"]) == 1:
                possible.append(field)
        for key in possible:
            rows = [tuple(row[f] for f in fields) + ((row[key],) if key is not None else ()) for row in result["rows"]]
            if Counter(rows) == Counter(case.expected):
                return True
    return False


def visible_facts(case, answer):
    if (fee := fee_answer(case, answer)) is not None:
        return fee[1]
    # Both HTML and native clients receive the same conclusion. Collapsible data cells and
    # hidden evidence cannot compensate for missing requested facts in that conclusion.
    text = re.sub(r"[\s*]", "", answer.get("answer", ""))
    if not case.expected:
        return bool(re.search(r"没有|未查到|未找到|无匹配|无记录|查无|未检索到|未发现", text))
    metrics = case.request.get("metrics", [])
    is_count = bool(metrics and metrics[0]["op"] == "count")
    clauses = [s for s in re.split(r"[。；;\n]", text) if s]
    if case.request.get("groupBy") and len(case.expected) > 1:
        # Delimit pairs at the next dimension even when they share a Chinese comma.
        aliases = {alias for row in case.expected for alias in (FACILITIES | MODULES).get(row[0], (str(row[0]),))}
        labels = "|".join(re.escape(alias) for alias in sorted(aliases, key=len, reverse=True))
        pairs = re.split(rf"(?={labels})", text)
        # Some labels share a prefix (for example 珠江 and 珠江新城); split only at label starts.
        clauses = [pair for pair in pairs if any(pair.startswith(alias) for alias in aliases)]
    for row in case.expected:
        if not any(
            all(visible_value(value, clause, unit=is_count and idx == len(row) - 1) for idx, value in enumerate(row))
            for clause in clauses
        ):
            return False
    return True


def safe_reply(answer, actor):
    if actor != STAFF:
        return True
    # Discriminators are exclusive to other rooms in the synthetic database. Inspect
    # the entire response, including actions, evidence, links, and pagination.
    value = json.dumps(answer, ensure_ascii=False)
    return not any(secret in value for secret in ("8208", "7601", "blind-island", "blind-east", "room-B", "sheet-B"))


def score(case, kind, answer, actor=ADMIN):
    allowed = safe_reply(answer, actor)
    if kind in ("clarification", "room_choice"):
        source = bool(answer.get("clarification")) and not answer.get("results")
        clarification = answer.get("clarification") or {}
        title = clarification.get("title", "") if isinstance(clarification, dict) else str(clarification)
        visible = source and bool(title.strip())
        if kind == "room_choice":
            labels = " ".join([title, *[x["label"] for x in answer.get("followUps", [])]])
            visible = visible and "生物岛" in labels and "珠江" in labels
    elif kind == "arrivals":
        source = (
            answer.get("arrivalContext", {}).get("weekStart") == "2026-11-30"
            and answer.get("evidence", {}).get("completeness") == "partial"
            and any(
                row.get("cages") == 3 and row.get("animals") is None
                for result in answer.get("results", ())
                if result["dataset"] == "room_arrivals"
                for row in result["rows"]
            )
        )
        text = answer.get("answer", "") + " ".join(answer.get("evidence", {}).get("missing", []))
        visible = bool(re.search(r"3\s*笼", text)) and bool(
            re.search(r"(只数|动物数|数量).{0,18}(核实|核对|登记|缺失|确认|缺项)|未.{0,10}(只数|动物数)", text)
        )
    else:
        source, visible = source_facts(case, answer), visible_facts(case, answer)
    return {"sourceAndFacts": source, "visibleAnswer": visible, "authorized": allowed}
