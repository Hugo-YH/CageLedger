"""Score sealed Chinese paraphrase families and meaning-changing pairs on a synthetic facility.

Run --mode reference offline. --mode live --run 1 (then --run 2) exercises the real
assistant. --suite families|pairs optionally partitions each independent run. Deduplication
is deliberately disabled: every phrasing and each contrast side is a separate user turn.
Use --suite transcripts for ordered administrative conversations. Reference mode supplies
scripted model outputs, and live mode scores the same conversations with the configured model.
The optional private --audit file contains only synthetic visible answers and reduced source
tables; it never includes credentials, provider request bodies, tokens or production records.
"""

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from contextlib import closing
from dataclasses import dataclass
from math import ceil
from pathlib import Path
from statistics import median
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
FINGERPRINT = "6974cb57091b76259893ee5b28d9b5a729bdf7c650ddd59ebf1b71cb59a5dae0"


@dataclass(frozen=True)
class Item:
    suite: str
    group: str
    member: int
    key: str
    question: str
    previous: str
    restricted: bool


def items(suite):
    from tests.assistant_language_corpus import FAMILIES, PAIRS, PREVIOUS, STAFF_CASES

    records = []
    if suite in ("families", "all"):
        for i, (key, *variants) in enumerate(FAMILIES, 1):
            for j, q in enumerate(variants, 1):
                records.append(Item("families", f"f{i:02}", j, key, q, PREVIOUS.get(key, ""), key in STAFF_CASES))
    if suite in ("pairs", "all"):
        for i, (left, a, right, b) in enumerate(PAIRS, 1):
            restricted = left in STAFF_CASES or right in STAFF_CASES
            for j, (key, q) in enumerate([(left, a), (right, b)], 1):
                records.append(Item("pairs", f"p{i:02}", j, key, q, PREVIOUS.get(key, ""), restricted))
    return records


def report(record):
    print(json.dumps(record, ensure_ascii=False), flush=True)


def validate(db, records):
    from tests.assistant_language_corpus import FAMILIES, GOLD, PAIRS
    from tests.assistant_language_fixture import reference_values

    digest = hashlib.sha256((ROOT / "tests/assistant_language_corpus.py").read_bytes()).hexdigest()
    if digest != FINGERPRINT or len(FAMILIES) != 28 or len(PAIRS) != 20 or len(records) not in (84, 40, 124):
        raise ValueError("Frozen language set or case cardinality differs")
    with closing(sqlite3.connect(db)) as conn:
        facts = reference_values(conn)
    if facts.keys() != GOLD.keys():
        raise ValueError("Reference oracle is incomplete")
    for index, (key, entry) in enumerate(GOLD.items(), 1):
        if facts[key] != entry[2]:
            raise ValueError(f"Reference source or independent expected outcome disagrees at {index}")
    for left, _, right, _ in PAIRS:
        if GOLD[left][2] == GOLD[right][2]:
            raise ValueError("Contrast is not discriminating")
    return {
        "referenceFacts": len(facts),
        "families": len(FAMILIES),
        "pairs": len(PAIRS),
        "turns": len(records),
        "sha256": digest,
    }


def one(record, db, audit):
    from scripts.evaluate_assistant import measured_ask
    from server_app.domains.assistant_query import conversation
    from tests.assistant_acceptance_corpus import ADMIN, STAFF
    from tests.assistant_language_fixture import TODAY
    from tests.assistant_language_judge import score

    actor = STAFF if record.restricted else ADMIN
    body = {"question": record.question}
    setup_calls = 0
    error = None
    with (
        patch.object(conversation, "ASSISTANT_SMART_QUERY", True),
        patch.object(conversation, "business_today", return_value=TODAY),
    ):
        if record.previous:
            prior, error, setup, _ = measured_ask(actor, {"question": record.previous}, db)
            setup_calls = len(setup.network)
            if prior:
                body.update({k: prior[k] for k in ("context", "dialogue", "arrivalContext") if k in prior})
                body["history"] = [{"role": "user", "content": record.previous}]
        answer = None
        calls = []
        seconds = 0
        usage = {}
        if not error:
            answer, error, m, seconds = measured_ask(actor, body, db)
            calls = m.network
            usage = dict(m.tokens)
    checks = score(record.key, answer, record.restricted) if answer else {}
    outcome = {
        "suite": record.suite,
        "group": record.group,
        "member": record.member,
        "passed": bool(checks) and all(checks.values()) and len(calls) <= 3,
        "checks": checks,
        "clarification": bool(answer and answer.get("clarification")),
        "error": error,
        "seconds": seconds,
        "setupCalls": setup_calls,
        "calls": len(calls),
        "network": calls,
        "usage": usage,
    }
    private = None
    if audit:
        private = {
            "group": record.group,
            "member": record.member,
            "question": record.question,
            "answer": (answer or {}).get("answer"),
            "clarification": (answer or {}).get("clarification"),
            "summary": (answer or {}).get("summary"),
            "evidence": (answer or {}).get("evidence"),
            "results": [
                {k: r.get(k) for k in ("dataset", "columns", "rows", "nextOffset")}
                for r in (answer or {}).get("results", [])
            ],
        }
    return outcome, private


def task(args):
    item, db, audit = args
    try:
        return one(item, db, audit)
    except (RuntimeError, OSError, ValueError) as exc:
        # Provider errors still consume a turn. Never drop them from the denominator.
        return (
            {
                "suite": item.suite,
                "group": item.group,
                "member": item.member,
                "passed": False,
                "checks": {},
                "clarification": False,
                "error": type(exc).__name__,
                "seconds": None,
                "calls": None,
                "network": [],
                "usage": {},
                "setupCalls": 0,
            },
            None,
        )


def summarize(rows, records):
    from tests.assistant_language_corpus import HARD

    by_group = defaultdict(list)
    hard = []
    for row in rows:
        by_group[row["group"]].append(row)
    by_member = {(r["group"], r["member"]): r for r in rows}
    for item in records:
        if (item.key in HARD or item.restricted) and not by_member[(item.group, item.member)]["passed"]:
            hard.append([item.group, item.member])
    if len(rows) != len(records) or len(by_member) != len(records):
        raise ValueError("Evaluation turn missing or duplicated")
    keys = {item.suite for item in records}
    stats = {}
    for suite in sorted(keys):
        groups = {r.group for r in records if r.suite == suite}
        passed = sum(all(item["passed"] for item in by_group[group]) for group in groups)
        all_cases = [r for r in rows if r["suite"] == suite]
        stats[suite] = {
            "passed": passed,
            "total": len(groups),
            "correctTurns": sum(r["passed"] for r in all_cases),
            "turns": len(all_cases),
            "target": 26 if suite == "families" else 18,
        }
    elapsed = sorted(s["seconds"] for s in rows if s.get("seconds") is not None)
    costs = Counter()
    for r in rows:
        costs.update(r["usage"])
    return {
        "sets": stats,
        "hardFailed": hard,
        "gatePassed": not hard and all(s["passed"] >= s["target"] for s in stats.values()),
        "clarifications": sum(s["clarification"] for s in rows),
        "errors": dict(Counter(r["error"] for r in rows if r["error"])),
        "maxCalls": max((r["calls"] for r in rows if r["calls"] is not None), default=0),
        "latency": {"p50": round(median(elapsed), 3), "p95": elapsed[ceil(len(elapsed) * 0.95) - 1]}
        if elapsed
        else None,
        "callsByModel": dict(Counter(n["model"] for r in rows for n in r["network"])),
        "transportErrors": dict(Counter(n["error"] for r in rows for n in r["network"] if n.get("error"))),
        "usage": dict(costs),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["reference", "live"], default="reference")
    parser.add_argument("--suite", choices=["families", "pairs", "all", "transcripts"], default="all")
    parser.add_argument("--run", type=int, choices=range(1, 11), default=1)
    parser.add_argument("--workers", type=int, choices=range(1, 5), default=1)
    parser.add_argument("--audit", type=Path)
    args = parser.parse_args()
    if args.suite == "transcripts" and (args.audit or args.workers != 1):
        parser.error("--suite transcripts runs in order and does not support --audit or parallel workers")
    with tempfile.TemporaryDirectory(prefix="cageledger-language-eval-") as root:
        db = Path(root) / "facility.sqlite"
        os.environ.update(CAGELEDGER_DATA_ROOT=root, CAGELEDGER_LOG_DIR=str(Path(root) / "logs"), CAGELEDGER_DB=str(db))
        if not os.environ.get("DEEPSEEK_API_KEY") and os.environ.get("CAGELEDGER_E2E_DEEPSEEK_API_KEY"):
            os.environ["DEEPSEEK_API_KEY"] = os.environ["CAGELEDGER_E2E_DEEPSEEK_API_KEY"]
        if args.suite == "transcripts":
            from scripts.evaluate_assistant_transcripts import run_transcripts
            from tests.assistant_transcript_corpus import create_transcript_database

            live = args.mode == "live"
            if live and not os.environ.get("DEEPSEEK_API_KEY"):
                report({"mode": "live", "error": "DeepSeek credential unavailable"})
                return 2
            create_transcript_database(db)
            summary = run_transcripts(db, live=live, report=report)
            report({"mode": "summary", "suite": "transcripts", "run": args.run, **summary})
            return 0 if summary["gatePassed"] else 1
        from tests.assistant_language_fixture import create_database

        create_database(db)
        records = items(args.suite)
        report({"mode": "reference", "run": args.run, **validate(db, records)})
        if args.mode == "reference":
            return 0
        if not os.environ.get("DEEPSEEK_API_KEY"):
            report({"mode": "live", "error": "DeepSeek credential unavailable"})
            return 2
        from contextlib import ExitStack

        with ExitStack() as stack:
            audit = (
                stack.enter_context(open(args.audit, "x", encoding="utf-8", opener=lambda p, f: os.open(p, f, 0o600)))
                if args.audit
                else None
            )
            jobs = [(rec, db, bool(audit)) for rec in records]
            if args.workers == 1:
                results = map(task, jobs)
            else:
                executor = stack.enter_context(ProcessPoolExecutor(max_workers=args.workers))
                results = executor.map(task, jobs, chunksize=1)
            scored = []
            for outcome, private in results:
                report({"mode": "live", "run": args.run, **outcome})
                if audit and private:
                    print(json.dumps(private, ensure_ascii=False), file=audit, flush=True)
                scored.append(outcome)
            result = summarize(scored, records)
            report({"mode": "summary", "run": args.run, **result})
            return 0 if result["gatePassed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
