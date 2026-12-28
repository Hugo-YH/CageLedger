"""Cross-check focused Vitest files and locations against the actual Vitest report."""

import json
import re
from pathlib import Path

from release_runtime import cases, require, specs


def vitest_counts(job, text):
    lines = [
        line.split("CAGELEDGER_VITEST ", 1)[1] for line in text.splitlines() if line.startswith("CAGELEDGER_VITEST ")
    ]
    require(len(lines) == 1, "缺少唯一的 Vitest 结构化报告")
    data = json.loads(lines[0])
    require(data["reason"] == "passed" and not data["errors"], "Vitest 未正常完成")
    expected = {}
    if job[2] == "run":
        for part in job[3:]:
            if part.startswith("--"):
                break
            name, _, line = part.partition(":")
            require(name.endswith((".test.ts", ".test.tsx")), f"请指定完整 Vitest 文件路径：{part}")
            expected.setdefault(Path(name).as_posix(), set())
            if line:
                expected[Path(name).as_posix()].add(int(line))
    files = data["files"]
    if expected:
        require(sorted(f["file"] for f in files) == sorted(expected), "Vitest 文件清单与计划不一致")
    passed = set()
    ignored = 0
    for file in files:
        locations = expected.get(file["file"], set())
        seen = set()
        for key, line, status, errors in file["cases"]:
            if locations and line not in locations:
                require(status == "skipped", "Vitest 执行了计划外的用例")
                ignored += 1
                continue
            if status == "skipped" and "--testNamePattern" in job:
                pattern = job[job.index("--testNamePattern") + 1]
                # Cases filtered by an explicit grep are identified by the reporter.
                require(key in data.get("filtered", []) and pattern, "Vitest 跳过了指定用例")
                ignored += 1
                continue
            require(
                status == "passed" and not errors and key not in passed,
                f"Vitest 存在跳过、重试、失败或重复用例：{file['file']}",
            )
            passed.add(key)
            seen.add(line)
        require(seen and (not locations or seen == locations), f"Vitest 缺少指定测试：{file['file']}")
    require(passed, "未执行 Vitest 用例")
    summary = re.search(r"(?m)^[ \t]*Tests[ \t]+([1-9][0-9]*) passed[^\n]*\(([0-9]+)\)[ \t]*$", text)
    require(
        summary and int(summary[1]) == len(passed) and int(summary[2]) == len(passed) + ignored, "Vitest 结果数量不一致"
    )
    return {"passed": len(passed), "skipped": 0, "deselected": ignored}


def explicit_browser_counts(job, environment):
    """Check opt-in captures/grep as well as ordinary, explicitly named Playwright files."""
    primary = job[1] == "node_modules/@playwright/test/cli.js"
    engines = ["chromium"] if primary else (["firefox", "webkit"] if "--with-firefox" in job else ["webkit"])
    total = 0
    targets = job[3 if primary else 2 : job.index("--workers=1")]
    for engine in engines:
        output = (
            Path(environment["CAGELEDGER_E2E_OUTPUT_DIR"])
            if primary
            else Path(environment["CAGELEDGER_COMPAT_OUTPUT_DIR"]) / engine
        )
        report = json.loads((output / "results.json").read_text())
        total += len(cases(report, engine, True))
        sites = {(s["file"], str(s["line"]), str(s["column"])) for s in specs(report["suites"])}
        matched = set()
        for name in targets:
            query = tuple(name.removeprefix("tests/e2e/").split(":"))
            hits = {site for site in sites if site[: len(query)] == query}
            require(hits, f"{engine} 未执行指定测试 {name}")
            matched.update(hits)
        require(sites == matched, "Playwright 执行了计划外的用例")
    return {"passed": total, "skipped": 0}
