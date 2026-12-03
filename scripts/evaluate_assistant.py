"""Evaluate held-out business questions against a disposable synthetic facility.

Use --mode reference for catalog/source checks. --mode live exercises the configured
DeepSeek via ask. --mode compare runs the legacy and smart paths on identical data.
"""

import argparse
import json
import os
import sys
import tempfile
from datetime import date
from pathlib import Path
from statistics import median
from time import monotonic
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def report(info):
    print(json.dumps(info, ensure_ascii=False), flush=True)


def reference(db):
    from server_app.domains.assistant_query import query
    from server_app.domains.assistant_query.capabilities import planner_catalog
    from tests.assistant_acceptance_corpus import ADMIN, CASES, matches

    catalog = query.describe_catalog(ADMIN, database_path=db)
    failures = []
    for case in CASES:
        selected = planner_catalog(catalog, case.question)
        results = query.query_data(ADMIN, {"dataset": case.dataset, **case.request}, database_path=db)
        if case.dataset not in {item["id"] for item in selected["datasets"]} or not matches(
            case, {"results": [results]}
        ):
            failures.append(case.question)
    report({"mode": "reference", "questions": len(CASES), "failed": failures})
    return not failures


def live(db, smart):
    from server_app.domains.assistant_query import conversation
    from server_app.services import ai
    from tests.assistant_acceptance_corpus import ADMIN, CASES, matches

    samples = []
    real_calls = 0

    def measure(question, judge, previous_question=None, *, expects_clarification=False):
        nonlocal real_calls
        body = {"question": question}
        start = monotonic()
        calls_before_scored_turn = 0
        with patch.object(ai, "urlopen", wraps=ai.urlopen) as network:
            try:
                if previous_question:
                    try:
                        previous = conversation.ask(ADMIN, {"question": previous_question}, database_path=db)
                    finally:
                        calls_before_scored_turn = network.call_count
                        start = monotonic()
                    body.update(
                        {key: previous[key] for key in ("context", "dialogue", "arrivalContext") if key in previous}
                    )
                    body["history"] = [{"role": "user", "content": previous_question}]
                answer = conversation.ask(ADMIN, body, database_path=db)
                passed = bool(judge(answer))
                unnecessary = bool(answer.get("clarification")) and not expects_clarification
                error = None
            except (ValueError, RuntimeError, OSError) as exc:
                passed, unnecessary, error = False, False, type(exc).__name__
        calls = network.call_count - calls_before_scored_turn
        real_calls += calls
        record = {
            "mode": "smart" if smart else "legacy",
            "question": question,
            "followUp": bool(previous_question),
            "passed": passed,
            "unnecessaryClarification": unnecessary,
            "calls": calls,
            "seconds": round(monotonic() - start, 3),
        }
        if error:
            record["error"] = error
        samples.append(record)
        report(record)

    def arrivals(answer):
        results = answer.get("results", [])
        return (
            answer.get("arrivalContext", {}).get("weekStart") == "2026-11-30"
            and answer.get("evidence", {}).get("completeness") == "partial"
            and any(
                row.get("cages") == 3 and row.get("animals") is None
                for result in results
                if result["dataset"] == "room_arrivals"
                for row in result["rows"]
            )
        )

    with (
        patch.object(conversation, "ASSISTANT_SMART_QUERY", smart),
        patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
    ):
        for case in CASES:

            def judge(answer, case=case):
                return matches(case, answer)

            measure(case.question, judge)
            if case.follow_up:
                measure(case.follow_up, judge, case.previous)
        measure("8103这周会到多少动物？", arrivals)
        measure(
            "全部费用总共是多少？",
            lambda answer: bool(answer.get("clarification")) and not answer["results"],
            expects_clarification=True,
        )

    passed = sum(item["passed"] for item in samples)
    report(
        {
            "mode": "smart" if smart else "legacy",
            "passed": passed,
            "total": len(samples),
            "accuracy": round(passed / len(samples), 3),
            "unnecessaryClarifications": sum(item["unnecessaryClarification"] for item in samples),
            "modelCallsOnScoredTurns": real_calls,
            "medianSeconds": median(item["seconds"] for item in samples),
            "maxModelCallsPerScoredTurn": max(item["calls"] for item in samples),
        }
    )
    return passed / len(samples) >= 0.90 and (not smart or all(item["calls"] <= 3 for item in samples))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["reference", "live", "compare"], default="reference")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="cageledger-ask-eval-") as root:
        db = Path(root) / "assistant.sqlite"
        # Configure paths before importing the service and test fixture so app logs
        # and setup artifacts also stay out of the user's data directory.
        os.environ.update(CAGELEDGER_DATA_ROOT=root, CAGELEDGER_LOG_DIR=str(Path(root) / "logs"), CAGELEDGER_DB=str(db))
        if not os.environ.get("DEEPSEEK_API_KEY") and os.environ.get("CAGELEDGER_E2E_DEEPSEEK_API_KEY"):
            os.environ["DEEPSEEK_API_KEY"] = os.environ["CAGELEDGER_E2E_DEEPSEEK_API_KEY"]
        from server_app.config import DEEPSEEK_API_KEY
        from tests.assistant_acceptance_corpus import create_database

        create_database(db)
        if not reference(db):
            return 1
        if args.mode == "reference":
            return 0
        if not DEEPSEEK_API_KEY:
            report({"mode": args.mode, "status": "unavailable", "reason": "当前环境未配置 DeepSeek 凭据"})
            return 2
        if args.mode == "compare":
            live(db, False)
        return 0 if live(db, True) else 1


if __name__ == "__main__":
    raise SystemExit(main())
