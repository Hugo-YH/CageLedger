"""Reuse completed local checks by source content, selected command and tool inputs."""

import json
import re
import shutil
import sys
import sysconfig
from pathlib import Path

from release_runtime import atomic_json, command, digest, hashed, require, source_fingerprint
from validation_inputs import metadata
from verification_quality import static_job
from verification_results import vitest_counts

# Vitest runs in jsdom without the Python API or Playwright test entry points.
# Resources, shared fixtures, build inputs and runner scripts stay in scope.
PYTHON_TESTS = ("tests/test_*.py", "tests/fixtures/vite-data-boundary.mjs")
PYTHON_ONLY = ("server.py", "server_app/**/*.py", *PYTHON_TESTS)
PLAYWRIGHT_SPECS = ("tests/e2e/**/*.spec.ts",)


def kind(job):
    if job[:3] == ["npm", "run", "check:quality"]:
        return "quality"
    if job[1:2] == ["node_modules/vitest/vitest.mjs"]:
        return "frontend-unit"
    if job[1:2] == ["scripts/run_python_tests.py"] or ("unittest" in job and "discover" in job):
        return "backend-unit"
    if static_job(job):
        return "static"
    # Browser reports and build artifacts have their own evidence, not a generic exit-code cache.
    return None


def node_install(repo):
    node = json.loads(command(["node", "-p", "JSON.stringify({version:process.version,path:process.execPath})"], repo))
    return {**node, "binary": digest(node["path"]), "installed": digest(repo / "node_modules/.package-lock.json")}


def python_install():
    return [sys.version, digest(Path(sys.executable).resolve()), metadata(sysconfig.get_path("purelib"))]


def render_tools(environment):
    paths = [
        environment.get("CAGELEDGER_LIBREOFFICE_BIN"),
        environment.get("CAGELEDGER_CHROMIUM_BIN") or shutil.which("chromium"),
    ]
    return {str(p): metadata(Path(p).resolve().parent) for p in paths if p}


def inputs(repo, job, environment, *, category=None):
    category = category or kind(job)
    if category is None:
        return None
    tools = {}
    if category in {"frontend-unit", "browser", "quality"}:
        tools["node"] = node_install(repo)
    if category in {"backend-unit", "browser", "quality"}:
        tools["python"] = python_install()
    if category in {"backend-unit", "browser"}:
        tools["render"] = render_tools(environment)
    # Playwright hashes spec files separately for discovery and each execution group.
    exclude = {
        "frontend-unit": PYTHON_ONLY + PLAYWRIGHT_SPECS,
        "browser": PYTHON_TESTS + PLAYWRIGHT_SPECS,
    }.get(category, ())
    return hashed(
        {
            "schema": 2,
            "source": source_fingerprint(repo, exclude=exclude),
            "command": job,
            "kind": category,
            "tools": tools,
            "environment": {
                key: environment.get(key, "") for key in ("TZ", "LANG", "LC_ALL", "NODE_OPTIONS", "NODE_ENV")
            },
        }
    )


def test_counts(job, log):
    category = kind(job)
    if job[:2] == ["node", "--test"]:
        summary = dict(
            re.findall(r"(?m)^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$", log.read_text(errors="replace"))
        )
        require(
            summary.get("tests") == summary.get("pass")
            and int(summary.get("tests", 0)) > 0
            and all(summary.get(k) == "0" for k in ("fail", "cancelled", "skipped", "todo")),
            "Node 测试清单缺失、未完成或有跳过",
        )
        return {"passed": int(summary["pass"]), "skipped": 0}
    if category not in {"frontend-unit", "backend-unit"}:
        return None
    text = re.sub(r"\x1b\[[0-9;]*m", "", log.read_text(errors="replace"))
    if category == "backend-unit":
        if re.search(r"\bRan 0 tests?\b", text):
            raise RuntimeError("检查实际执行了零个 Python 用例，不能记录成功。")
        summaries = re.findall(r"(?m)^Ran ([1-9][0-9]*) tests? in .+\n\s*OK(?: \(skipped=([0-9]+)\))?\s*$", text)
        if not summaries:
            raise RuntimeError("缺少有效的 Python 测试结果，不能记录成功。")
        total, skipped = summaries[-1]
        skipped = int(skipped or 0)
        passed = int(total) - skipped
        if not skipped and job[1:2] == ["scripts/run_python_tests.py"]:
            records = re.findall(r"(?m)^CAGELEDGER_UNIT (.+)$", text)
            require(len(records) == 1, "缺少唯一的 Python 用例清单")
            ids = json.loads(records[0])
            require(
                isinstance(ids, list)
                and all(isinstance(name, str) for name in ids)
                and len(set(ids)) == len(ids) == passed,
                "Python 用例清单与结果数量不一致",
            )
            matches = [[name for name in ids if name == target or name.startswith(target + ".")] for target in job[2:]]
            require(
                all(matches) and sorted(ids) == sorted(name for group in matches for name in group),
                "Python 目标与用例不一致",
            )
    else:
        if "--reporter=./scripts/verification_vitest.mjs" in job:
            return vitest_counts(job, text)
        summary = re.search(r"(?m)^[ \t]*Tests[ \t]+([1-9][0-9]*) passed([^\n]*)\(([0-9]+)\)[ \t]*$", text)
        if not summary:
            raise RuntimeError("缺少有效的 Vitest 测试结果，不能记录成功。")
        passed = int(summary[1])
        skipped = int(summary[3]) - passed
        if not skipped and summary[2].strip():
            raise RuntimeError("Vitest 结果数量不一致，不能记录成功。")
    if passed <= 0 or skipped < 0:
        raise RuntimeError("未发现通过的测试或结果数量不一致。")
    return {"passed": passed, "skipped": skipped}


def test_evidence(job, log):
    category = kind(job)
    if category == "static":
        return log.is_file() and (job[:2] != ["node", "--test"] or bool(test_counts(job, log)))
    if category == "quality":
        return bool(log.read_text(errors="replace").strip())
    counts = test_counts(job, log)
    return bool(counts and not counts["skipped"])


def command_proof(log):
    """Keep the runner's exit evidence bound to the exact log we reuse."""
    cleanup = log.with_name(log.stem + "-cleanup.json")
    for path in (log, cleanup):
        require(path.is_file() and path.resolve() == path, "Missing or redirected command evidence")
    record = json.loads(cleanup.read_text())
    require(
        isinstance(record, dict) and record.get("complete") is True and record.get("remaining") == [],
        "Incomplete command cleanup",
    )
    return {"log_sha256": digest(log), "cleanup_sha256": digest(cleanup)}


def lookup(directory, key, job):
    if key is None:
        return None
    path = directory / (key + ".json")
    try:
        if path.is_symlink():
            return None
        value = json.loads(path.read_text())
        log = Path(value["log"])
        if (
            value.get("schema") == 2
            and value.get("status") == "passed"
            and value.get("exit_code") == 0
            and value.get("fingerprint") == key
            and value.get("command") == job
            and value.get("proof") == command_proof(log)
            and test_evidence(job, log)
        ):
            return value
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, AttributeError, IndexError):
        pass
    return None


def remember(directory, key, job, log):
    if key is not None and test_evidence(job, log):
        atomic_json(
            directory / (key + ".json"),
            {
                "schema": 2,
                "status": "passed",
                "exit_code": 0,
                "fingerprint": key,
                "command": job,
                "log": str(log.resolve()),
                "proof": command_proof(log),
            },
        )


def totals(steps):
    result = {"executed": 0, "reused": 0, "skipped": 0, "deselected": 0, "reused_commands": 0}
    for step in steps:
        counts = step.get("tests", {})
        reused = step["status"] == "reused"
        result["reused_commands"] += int(reused)
        result["reused" if reused else "executed"] += counts.get("passed", 0)
        for key in ("skipped", "deselected"):
            result[key] += counts.get(key, 0)
        for info in step.get("engines", {}).values():
            result["executed"] += info["verified"] - info["reused"]
            result["reused"] += info["reused"]
    return result
