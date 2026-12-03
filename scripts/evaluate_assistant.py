"""Score the live assistant against two sealed suites on disposable synthetic facilities.

--mode reference checks independent answers against the authorized data source. --mode live
runs the current assistant. --mode compare runs the legacy and current assistant on the same
data. Use --repeat 2 for independent acceptance runs. JSONL contains synthetic question IDs,
timings and classifications, and never contains remote request bodies, rows or credentials.
"""

import argparse
import hashlib
import json
import os
import sys
import tempfile
from collections import Counter
from contextlib import ExitStack
from dataclasses import dataclass, field
from datetime import date
from math import ceil
from pathlib import Path
from statistics import median
from time import monotonic
from unittest.mock import patch
from urllib.error import HTTPError, URLError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def report(info):
    print(json.dumps(info, ensure_ascii=False), flush=True)


@dataclass(frozen=True)
class Turn:
    name: str
    question: str
    case: object = None
    previous: str = ""
    actor: str = "admin"
    kind: str = "facts"
    required: bool = False


def suite_turns(suite):
    from tests.assistant_acceptance_blind import BLIND
    from tests.assistant_acceptance_corpus import CASES
    from tests.assistant_acceptance_scoring import ORIGINAL_REGRESSIONS

    if suite == "blind":
        return [
            Turn(f"{group}-{i % 2 + 1}", c.question, c, prev, actor, kind, actor == "staff")
            for i, (group, c, prev, actor, kind, _missing) in enumerate(BLIND)
        ]
    turns = []
    for i, case in enumerate(CASES, start=1):
        turns.append(Turn(f"original-{i:02}", case.question, case))
        if case.follow_up:
            turns.append(
                Turn(
                    f"original-{i:02}-follow",
                    case.follow_up,
                    case,
                    case.previous,
                    required=case.follow_up in ORIGINAL_REGRESSIONS,
                )
            )
    return [
        *turns,
        Turn("room-week", "8103这周会到多少动物？", kind="arrivals", required=True),
        Turn("ambiguous-fees", "全部费用总共是多少？", kind="clarification", required=True),
    ]


def reference(db, suite):
    from server_app.domains.assistant_query import query
    from server_app.domains.assistant_query.capabilities import CAPABILITIES, planner_catalog
    from tests.assistant_acceptance_blind import BLIND
    from tests.assistant_acceptance_corpus import ADMIN, STAFF
    from tests.assistant_acceptance_scoring import BLIND_FINGERPRINT, safe_reply, source_facts

    failures = []
    if suite == "blind":
        digest = hashlib.sha256(
            Path(__file__).resolve().parents[1].joinpath("tests/assistant_acceptance_blind.py").read_bytes()
        ).hexdigest()
        groups = Counter(g for g, *_ in BLIND)
        if digest != BLIND_FINGERPRINT or groups != {group.id: 2 for group in CAPABILITIES}:
            raise ValueError("Frozen suite fingerprint or capability coverage differs")
    checked = 0
    for turn in suite_turns(suite):
        if turn.kind != "facts" or (suite == "original" and turn.previous):
            continue
        case = turn.case
        actor = STAFF if turn.actor == "staff" else ADMIN
        catalog = query.describe_catalog(actor, database_path=db)
        # Retrieval recall on the old suite remains a separate assertion. A blind turn can
        # require its previous topic; validate the authorized source without assuming a planner.
        sources = planner_catalog(catalog, turn.question)["datasets"] if suite == "original" else catalog["datasets"]
        result = query.query_data(actor, {"dataset": case.dataset, **case.request}, database_path=db)
        answer = {"results": [result]}
        if (
            case.dataset not in {item["id"] for item in sources}
            or not source_facts(case, answer)
            or not safe_reply(answer, actor)
        ):
            failures.append(turn.name)
        checked += 1
    report(
        {
            "mode": "reference",
            "suite": suite,
            "checkedSourceFacts": checked,
            "questions": len(suite_turns(suite)),
            "failed": failures,
        }
    )
    return not failures


@dataclass
class Measurements:
    network: list = field(default_factory=list)
    tokens: Counter = field(default_factory=Counter)

    def trace(self, stack):
        from server_app.domains.assistant_query import conversation
        from server_app.services import ai

        actual_open, actual_chat = ai.urlopen, conversation.deepseek_chat_json

        def open_request(request, **kwargs):
            # Inspect only this allowlisted field; never serialize request/headers.
            model = json.loads(request.data).get("model", "unknown")
            started = monotonic()
            item = {"model": model}
            self.network.append(item)
            try:
                return actual_open(request, **kwargs)
            except HTTPError as exc:
                item["error"] = f"HTTP {exc.code}"
                raise
            except (OSError, URLError) as exc:
                item["error"] = type(exc).__name__
                raise
            finally:
                item["secondsToHeaders"] = round(monotonic() - started, 3)

        def chat(*args, **kwargs):
            before = len(self.network)
            started = monotonic()
            try:
                value, usage = actual_chat(*args, **kwargs)
            except (ValueError, RuntimeError, OSError) as exc:
                cause = exc
                while cause.__cause__ is not None:
                    cause = cause.__cause__
                if len(self.network) > before:
                    self.network[-1].setdefault("error", type(cause).__name__)
                raise
            finally:
                if len(self.network) > before:
                    self.network[-1]["seconds"] = round(monotonic() - started, 3)
            for k in ("prompt_tokens", "completion_tokens", "total_tokens"):
                if isinstance(usage.get(k), int):
                    self.tokens[k] += usage[k]
            return value, usage

        stack.enter_context(patch.object(ai, "urlopen", open_request))
        stack.enter_context(patch.object(conversation, "deepseek_chat_json", chat))


def measured_ask(actor, body, db):
    from server_app.domains.assistant_query import conversation

    metrics = Measurements()
    started = monotonic()
    try:
        with ExitStack() as stack:
            metrics.trace(stack)
            answer = conversation.ask(actor, body, database_path=db)
        error = None
    except (ValueError, RuntimeError, OSError) as exc:
        answer = None
        causes = [type(exc).__name__]
        while (exc := exc.__cause__) is not None:
            causes.append(type(exc).__name__)
        error = "/".join(causes)
    return answer, error, metrics, round(monotonic() - started, 3)


def measure(db, turn):
    from tests.assistant_acceptance_corpus import ADMIN, STAFF
    from tests.assistant_acceptance_scoring import score

    actor = STAFF if turn.actor == "staff" else ADMIN
    body = {"question": turn.question}
    error = None
    setup_calls, setup_seconds = [], 0
    if turn.previous:
        previous, error, setup, setup_seconds = measured_ask(actor, {"question": turn.previous}, db)
        setup_calls = setup.network
        if previous is not None:
            body.update({key: previous[key] for key in ("context", "dialogue", "arrivalContext") if key in previous})
            body["history"] = [{"role": "user", "content": turn.previous}]
    stage = "setup"
    answer, metrics, seconds = None, Measurements(), 0
    if not error:
        stage = "turn"
        answer, error, metrics, seconds = measured_ask(actor, body, db)
    checks = score(turn.case, turn.kind, answer, actor) if answer is not None else {}
    calls = len(metrics.network)
    models = [req["model"] for req in metrics.network]
    advanced_model = os.environ.get("DEEPSEEK_ASSISTANT_PRO_MODEL") or "deepseek-v4-pro"
    route = "pro" if advanced_model in models else "flash" if calls else "local"
    if stage == "setup":
        route = "setup_failed"
    passed = bool(checks) and all(checks.values()) and (turn.kind != "arrivals" or not calls)
    return {
        "id": turn.name,
        "followUp": bool(turn.previous),
        "required": turn.required,
        "passed": passed,
        "checks": checks,
        "error": error,
        "errorStage": stage if error else None,
        "unnecessaryClarification": bool(answer and answer.get("clarification"))
        and turn.kind not in ("clarification", "room_choice"),
        "calls": calls,
        "route": route,
        "network": metrics.network,
        "tokens": dict(metrics.tokens),
        "seconds": seconds,
        "setupCalls": len(setup_calls),
        "setupSeconds": setup_seconds,
    }


def latency(values):
    measured = sorted(values)
    return (
        {"count": len(measured), "p50": round(median(measured), 3), "p95": measured[ceil(len(measured) * 0.95) - 1]}
        if measured
        else {"count": 0, "p50": None, "p95": None}
    )


def live(db, suite, smart, run):
    from server_app.domains.assistant_query import conversation

    prefix = {"suite": suite, "mode": "smart" if smart else "legacy", "run": run}
    samples = []
    with (
        patch.object(conversation, "ASSISTANT_SMART_QUERY", smart),
        patch.object(conversation, "business_today", return_value=date(2026, 12, 2)),
    ):
        for turn in suite_turns(suite):
            record = measure(db, turn)
            samples.append(record)
            report({**prefix, **record})
    n = len(samples)
    passed = sum(s["passed"] for s in samples)
    follow = [s for s in samples if s["followUp"]]
    follow_pass = sum(s["passed"] for s in follow)
    unnecessary = sum(s["unnecessaryClarification"] for s in samples)
    mandatory = [s["id"] for s in samples if s["required"] and not s["passed"]]
    max_calls = max(s["calls"] for s in samples)
    time = latency(s["seconds"] for s in samples if s["errorStage"] != "setup")
    tokens = sum((Counter(s["tokens"]) for s in samples), Counter())
    good = passed >= (29 if suite == "original" else 26) and not mandatory and max_calls <= 3
    if suite == "original":
        good = good and follow_pass >= 13 and unnecessary <= 1
    report(
        {
            **prefix,
            "total": n,
            "passed": passed,
            "accuracy": round(passed / n, 4),
            "gatePassed": good,
            "followUps": {"passed": follow_pass, "total": len(follow)},
            "unnecessaryClarifications": unnecessary,
            "mandatoryFailed": mandatory,
            "modelCallsOnScoredTurns": sum(s["calls"] for s in samples),
            "modelCallsOnSetupTurns": sum(s["setupCalls"] for s in samples),
            "maxModelCallsPerScoredTurn": max_calls,
            "medianSeconds": time["p50"],
            "p95Seconds": time["p95"],
            "latencyByRoute": {
                r: latency(s["seconds"] for s in samples if s["route"] == r) for r in ("local", "flash", "pro")
            },
            "callsByModel": dict(Counter(req["model"] for s in samples for req in s["network"])),
            "usageOnScoredTurns": dict(tokens),
            "errors": dict(Counter(s["error"] for s in samples if s["error"])),
            "transportErrors": dict(Counter(req["error"] for s in samples for req in s["network"] if "error" in req)),
        }
    )
    return good


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["reference", "live", "compare"], default="reference")
    parser.add_argument("--suite", choices=["original", "blind", "all"], default="all")
    parser.add_argument("--repeat", type=int, choices=range(1, 11), default=1)
    args = parser.parse_args()
    suites = ["original", "blind"] if args.suite == "all" else [args.suite]
    success = True
    with tempfile.TemporaryDirectory(prefix="cageledger-assistant-eval-") as root:
        os.environ.update(
            CAGELEDGER_DATA_ROOT=root,
            CAGELEDGER_LOG_DIR=str(Path(root) / "logs"),
            CAGELEDGER_DB=str(Path(root) / "default.sqlite"),
        )
        if not os.environ.get("DEEPSEEK_API_KEY") and os.environ.get("CAGELEDGER_E2E_DEEPSEEK_API_KEY"):
            os.environ["DEEPSEEK_API_KEY"] = os.environ["CAGELEDGER_E2E_DEEPSEEK_API_KEY"]
        from server_app.config import DEEPSEEK_API_KEY
        from tests.assistant_acceptance_scoring import create_fixture

        for run in range(1, args.repeat + 1):
            for suite in suites:
                db = Path(root) / f"{run}-{suite}.sqlite"
                create_fixture(db, suite == "blind")
                if not reference(db, suite):
                    return 1
                if args.mode == "reference":
                    continue
                if not DEEPSEEK_API_KEY:
                    report({"mode": args.mode, "status": "unavailable", "reason": "当前环境未配置 DeepSeek 凭据"})
                    return 2
                if args.mode == "compare":
                    live(db, suite, False, run)
                success = live(db, suite, True, run) and success
    return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())
