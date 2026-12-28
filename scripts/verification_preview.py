"""Read-only estimates. Only a runner's exact collection may become a receipt."""

import ast
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from linux_test_guard import LinuxTestGuard
from release_browsers import pdf_browser
from release_runtime import isolation_environment
from verification_cache import kind
from verification_jobs import prepared
from verification_parallel import CAPS, worker_budget


def counts(repo, plan):
    result = {}
    for layer in ("frontend", "backend", "browser", "compatibility"):
        paths = plan.get(layer, [])
        if plan["scope"] == "full":
            patterns = {
                "frontend": ("src/**/*.test.ts", "src/**/*.test.tsx"),
                "backend": ("tests/test_*.py",),
                "browser": ("tests/e2e/**/*.spec.ts",),
            }
            if layer == "compatibility":
                result[layer] = {"files": None, "estimated_registrations": None}
                continue
            paths = [str(path.relative_to(repo)) for pattern in patterns[layer] for path in repo.glob(pattern)]
        cases = plan.get(("browser" if layer == "compatibility" else layer) + "_cases", {})
        count = 0
        for path in paths:
            if path in cases:
                count += len(cases[path])
                continue
            try:
                text = (repo / path).read_text()
                if layer == "backend":
                    count += sum(
                        isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef) and node.name.startswith("test_")
                        for node in ast.walk(ast.parse(text))
                    )
                else:
                    count += len(re.findall(r"(?m)^\s*(?:it|test)\s*\(", text))
            except (OSError, SyntaxError):
                pass
        result[layer] = {
            "files": len(paths),
            "filtered_files": len(cases.keys() & set(paths)),
            "estimated_registrations": count,
        }
    return result


def preview(repo, plan, engines, jobs, no_reuse):
    with tempfile.TemporaryDirectory() as temp:
        guard = None
        if sys.platform == "linux":
            guard = LinuxTestGuard(Path(temp))
            guard.check()
        budgets = {name: worker_budget(guard, name) for name in CAPS}
        environment = isolation_environment()
        warnings = []
        if not no_reuse and any(kind(job) == "backend-unit" for job in jobs):
            # Resolve the pinned executable just like managed_pdf_browser. No
            # browser launch, downloads or writable converter mounts in a dry run.
            try:
                environment["CAGELEDGER_CHROMIUM_BIN"] = pdf_browser(repo)
            except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError):
                warnings.append("无法确认 Playwright Chromium 路径，暂不预报 Python 复用")
        entries = prepared(repo, jobs, guard, environment, repo.parent / (repo.name + "-verify-cache"), no_reuse)
    return {
        **plan,
        "engines": engines,
        "commands": [entry[1] for entry in entries],
        "tests": counts(repo, plan),
        "adaptive_worker_caps": CAPS,
        "budget": budgets,
        "cache": {
            "reusable_commands": [
                i + 1
                for i, entry in enumerate(entries)
                if entry[-1] and not (warnings and kind(entry[1]) == "backend-unit")
            ],
            "warnings": warnings,
            "commands": len(entries),
            "disabled": no_reuse,
        },
        "uncovered": plan.get("uncovered", []),
        "note": "注册点为静态估算，参数化与兼容用例以运行时收集为准。预算与缓存预判在宿主锁内复核，构建和浏览器另验凭据。",
    }
