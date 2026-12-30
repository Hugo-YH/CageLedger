"""Resource-managed checks; focused commands require explicit targets, never all-test fallback."""

import argparse
import json
import os
import re
import shlex
import signal
import subprocess
import sys
import time
from contextlib import contextmanager, nullcontext
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import verification_cache
import verification_cloud as cloud
from frontend_build import default_receipt
from linux_test_guard import LinuxTestGuard
from release_browsers import managed_pdf_browser
from release_host_guard import HostGuard
from release_runtime import ROOT, Runner, atomic_json, digest, isolation_environment, require, source_fingerprint
from release_tools import release_converter
from verification_baseline import changes, daily_base
from verification_browsers import ALL_ENGINES, ENGINES, browser_targets, run_batches
from verification_host import host_task_lock
from verification_impact import release_plan
from verification_jobs import execute, prepared
from verification_preview import preview
from verification_quality import quality_jobs
from verification_selection import CAPTURES
from verification_units import unit_targets

MODES = (
    "affected",
    "quality",
    "check",
    "full",
    "browser",
    "all-unit",
    "all-python",
    "e2e",
    "compat",
    "unit",
    "related",
    "python",
    "package",
)


def commands(mode, targets, grep=None):
    explicit = mode in {"unit", "related", "python"}
    focused = explicit or (mode in {"all-unit", "all-python"} and bool(targets))
    require(not explicit or targets, "针对性测试必须提供文件/模块；缺少目标时不会退回全量测试。")
    require(not targets or focused or mode in {"e2e", "compat", "browser"}, "此模式不接受测试文件参数")
    require(all(not target.startswith("-") for target in targets), "请传入明确测试文件或模块，不接受资源参数覆盖。")
    require(not grep or mode in {"unit", "related", "e2e", "compat"}, "此模式不支持 --grep")
    if mode in {"unit", "related", "all-unit"}:
        return [
            [
                "node",
                "node_modules/vitest/vitest.mjs",
                "related" if mode == "related" else "run",
                *(["--run"] if mode == "related" else []),
                *targets,
                "--maxWorkers=1",
                # Agent environments otherwise hide successful cases approaching their timeout.
                "--reporter=default",
                *(["--includeTaskLocation", "--reporter=./scripts/verification_vitest.mjs"] if focused else []),
                "--passWithNoTests=false",
                *(["--testNamePattern", grep] if grep else []),
            ]
        ]
    if mode in {"python", "all-python"}:
        if focused:
            return [[sys.executable, "scripts/run_python_tests.py", *targets]]
        return [
            [
                sys.executable,
                "-m",
                "unittest",
                *(targets if focused else ["discover", "-s", "tests", "-p", "test_*.py"]),
            ]
        ]
    e2e = [
        "node",
        "node_modules/@playwright/test/cli.js",
        "test",
        *targets,
        "--workers=1",
        "--retries=0",
        *(["--grep", grep] if grep else []),
    ]
    compat = [
        "node",
        "scripts/test_desktop_compat.mjs",
        *targets,
        "--workers=1",
        "--retries=0",
        *(["--grep", grep] if grep else []),
    ]
    if mode == "e2e":
        return [e2e]
    if mode == "compat":
        return [compat]
    if mode == "package":
        return [["npm", "run", "build:shared"], ["npm", "run", "package:offline"], ["npm", "run", "package:container"]]
    if mode == "quality":
        return [["npm", "run", "check:quality"]]
    checks = [commands(scope, [])[0] for scope in ("quality", "all-unit", "all-python")]
    if mode == "check":
        return checks
    return [*(checks if mode == "full" else []), ["npm", "run", "build:shared"], e2e, compat]


def planned_commands(plan):
    if plan["scope"] == "full":
        return commands("full", [])[:-2]
    if plan["scope"] in {"blocked", "clean"}:
        return []
    jobs = quality_jobs(ROOT, plan)
    if "frontend-contract" in plan.get("areas", ()):
        jobs.append(["node", "--test", "scripts/tests/frontend_lifecycle.test.mjs"])
    if plan.get("frontend"):
        jobs.extend(commands("unit", unit_targets(plan, "frontend")))
    if plan.get("backend"):
        jobs.extend(commands("python", unit_targets(plan, "backend")))
    if plan.get("browser"):
        jobs.append(["npm", "run", "build:shared"])
    return jobs


def batch_engines(args):
    selected = ALL_ENGINES if args.with_firefox else ENGINES
    if args.mode in {"full", "browser", "affected"}:
        return selected
    if not args.targets and not args.grep:
        if args.mode == "e2e":
            return ("chromium",)
        if args.mode == "compat":
            return tuple(engine for engine in selected if engine != "chromium")
    return ()


def verification_guard(output):
    """Use container metrics for Linux checks, preserving native macOS admission."""
    return (LinuxTestGuard if sys.platform == "linux" else HostGuard)(output)


def job_environment(mode, job, environment):
    result = dict(environment)
    if verification_cache.kind(job) == "frontend-unit":
        # Vitest gives this environment override precedence over the explicit CLI argument.
        result.pop("VITEST_MAX_WORKERS", None)
    # Only the container packager may fetch a missing pinned runtime. Keep this
    # network binding out of application tests and frontend/source packaging.
    key = "CAGELEDGER_GITEA_REGISTRY_BASIC"
    if mode == "package" and job == ["npm", "run", "package:container"] and key in os.environ:
        result[key] = os.environ[key]
    return result


@contextmanager
def recorded_step(results, **details):
    start = time.monotonic()
    entry = {**details, "started": datetime.now(UTC).isoformat(), "status": "running"}
    results.append(entry)
    try:
        yield entry
        if entry["status"] == "running":
            entry["status"] = "passed"
    except BaseException:
        entry["status"] = "failed"
        raise
    finally:
        entry.update(ended=datetime.now(UTC).isoformat(), elapsed_seconds=round(time.monotonic() - start, 3))


def explicit_targets(args):
    for target in args.targets:
        if args.mode in {"python", "all-python"}:
            require(re.fullmatch(r"tests[.]test_\w+(?:[.]\w+){0,2}", target), "请指定 Python 模块、类或方法")
        else:
            name = target.split(":")[0]
            require(not Path(name).is_absolute() and ".." not in Path(name).parts, "测试文件必须在当前项目内")
            if args.mode in {"unit", "all-unit"}:
                require(
                    re.fullmatch(r"[\w./-]+[.]test[.]tsx?(?::[1-9]\d*)?", target), "请指定完整 Vitest 文件或文件:行"
                )
            if args.mode == "related":
                require(
                    (ROOT / target).is_file() and target.endswith((".ts", ".tsx", ".js", ".jsx")), "请指定关联源码文件"
                )
            if args.mode in {"browser", "compat", "e2e"}:
                if args.mode == "e2e" and target in CAPTURES:
                    continue
                require(
                    re.fullmatch(r"[\w./-]+[.]spec[.]ts(?::[1-9]\d*:[1-9]\d*)?", target),
                    "请指定完整浏览器测试文件或文件:行:列",
                )


def selection(args):
    engines = batch_engines(args)
    require(not (args.full and (args.targets or args.grep or args.daily or args.base)), "--full 不与增量参数混用")
    require(args.mode != "full" or args.full, "全量入口需要显式 --full")
    automatic = args.mode == "affected" or (
        not args.full
        and not args.targets
        and args.mode in {"quality", "check", "browser", "all-unit", "all-python", "e2e", "compat"}
    )
    if not automatic:
        require(not (args.base or args.daily), "只有自动选测支持基线")
        require(not args.full or args.mode not in {"python", "unit", "related", "package"}, "此模式不支持 --full")
        explicit_targets(args)
        if (
            args.targets
            and args.mode in {"e2e", "compat"}
            and not args.grep
            and not set(args.targets) & CAPTURES
            and not any(name.startswith(("UI_DESKTOP_", "UI_MOBILE_")) for name in os.environ)
        ):
            targets, cases = browser_targets(args.targets)
            engines = (
                ("chromium",) if args.mode == "e2e" else (("firefox", "webkit") if args.with_firefox else ("webkit",))
            )
            return None, [], engines, targets, targets if args.mode == "compat" else [], cases
        jobs = commands(args.mode, args.targets, args.grep)
        targets, cases = browser_targets(args.targets) if args.mode == "browser" else (args.targets, {})
        if args.with_firefox:
            jobs[-1].append("--with-firefox")
        return None, jobs, engines, targets, [], cases
    require(not args.targets and not args.grep, "自动选测不允许额外的文件或过滤参数")
    if args.daily or args.mode != "affected":
        args.daily = True
        args.base = daily_base(ROOT, args.base)
    if not getattr(args, "dry_run", True):
        args.planning_input = source_fingerprint(ROOT)
    plan = release_plan(ROOT, args.base, force_full=args.full)
    jobs = planned_commands(plan)
    if args.mode != "affected":
        allowed = {
            "all-unit": {"frontend-unit"},
            "all-python": {"backend-unit"},
            "check": {"frontend-unit", "backend-unit", "quality", "static"},
            "quality": {"quality", "static"},
        }.get(args.mode, set())
        jobs = [
            job
            for job in jobs
            if verification_cache.kind(job) in allowed
            or (args.mode == "browser" and job == ["npm", "run", "build:shared"])
        ]
    targets = plan.get("browser", [])
    compat = plan.get("compatibility", []) if set(engines) - {"chromium"} else []
    if not targets and plan["scope"] != "full":
        engines = ()
    return plan, jobs, engines, targets, compat, plan.get("browser_cases", {})


def check_boundary(args, plan):
    # Re-read the Git boundaries and compare the complete source digest under the lock.
    # Unchanged inputs do not need another TypeScript or Python dependency walk.
    current, _, _ = changes(ROOT, args.base, args.full)
    require(all(plan[key] == value for key, value in current.items()), "验收期间基线或改动范围已变化")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("mode", choices=MODES)
    parser.add_argument("targets", nargs="*")
    parser.add_argument("--grep")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--no-reuse", action="store_true", help="Rerun selected checks instead of using valid local evidence"
    )
    parser.add_argument("--daily", action="store_true", help="使用本次任务的差异")
    parser.add_argument("--base", help="比对指定的祖先提交或标签，默认最近正式版")
    parser.add_argument("--full", action="store_true", help="云端明确执行全量验收")
    parser.add_argument("--with-firefox", action="store_true", help="在主要浏览器之外加测 Firefox")
    args = parser.parse_args()
    require(
        not args.with_firefox or args.mode in {"affected", "full", "browser", "compat"}, "当前入口不支持 --with-firefox"
    )
    with cloud.offline_channel() as handoff:
        verify(args, handoff)


def verify(args, handoff):
    started = time.monotonic()
    plan, jobs, engines, targets, compat_targets, case_targets = selection(args)
    planning_seconds = round(time.monotonic() - started, 3)
    if handoff:
        require(plan and plan["head"] == handoff.head, "选测计划与交接提交不符")
    if args.dry_run:
        output = preview(ROOT, plan, engines, jobs, args.no_reuse) if plan else jobs
        if not plan and engines and not jobs:
            output = {"engines": engines, "browser": targets, "browser_cases": case_targets}
        print(json.dumps(output, ensure_ascii=False, indent=2))
        return
    if plan:
        require(plan["scope"] != "blocked", "暂停验收。" + "。".join(plan["reasons"]))
        if not engines and not jobs:
            print("当前范围没有适用检查，未生成通过凭据。")
            return
    directory = (
        ROOT.parent
        / (ROOT.name + "-verify-state")
        / (datetime.now(UTC).strftime("%Y%m%dT%H%M%S") + "-" + uuid4().hex[:8])
    )
    if engines and not plan:
        # The browser commands in the dry run are templates. Resolve their exact files
        # from Playwright's catalog under the same host lock as the preceding checks.
        jobs = jobs[:-2] if args.mode in {"full", "browser"} else []
    needs_runtime = (
        bool(engines)
        or (bool(plan) and any(verification_cache.kind(job) == "backend-unit" for job in jobs))
        or (args.full and args.mode == "check")
    )
    converter = release_converter(ROOT) if needs_runtime else nullcontext()
    browser = managed_pdf_browser(ROOT) if needs_runtime or args.mode in {"e2e", "compat"} else nullcontext()
    with host_task_lock(), converter, browser:
        guard = verification_guard(directory / "host")
        runner = cloud.CloudRunner(ROOT, guard, handoff) if handoff else Runner(ROOT, guard)
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda _s, _f: runner.stopping.set())
        # Focused unit/API checks still take the host lock and monitor pressure;
        # browser/full suites require the longer stable admission observation.
        focused = (
            bool(plan and not engines and not args.full and (sys.platform == "linux" or plan["scope"] == "docs"))
            or args.mode in {"unit", "related", "python"}
            or (args.mode in {"all-unit", "all-python"} and bool(args.targets))
        )
        environment = isolation_environment()
        if args.mode == "package":
            for key in (
                "CAGELEDGER_BUILDX_BUILDER",
                "CAGELEDGER_BUILD_PRUNE",
                "CAGELEDGER_BUILD_CACHE_LIMIT",
                "CAGELEDGER_BUILD_CA_BUNDLE",
                "CAGELEDGER_REGISTRY",
                "CAGELEDGER_IMAGE_NAMESPACE",
                "CAGELEDGER_IMAGE_NAME",
            ):
                if key in os.environ:
                    environment[key] = os.environ[key]
            environment["CAGELEDGER_FRONTEND_BUILD_RECEIPT"] = str(default_receipt(ROOT))
        environment["NODE_OPTIONS"] = "--max-old-space-size=3072"
        environment["CAGELEDGER_E2E_OUTPUT_DIR"] = str(directory / "chromium")
        environment["CAGELEDGER_COMPAT_OUTPUT_DIR"] = str(directory / "compat")
        results = []
        revision = source_fingerprint(ROOT) if plan or args.mode in {"check", "full", "browser"} else None
        if plan:
            require(args.planning_input == revision, "等待验收期间源码已变化")
            check_boundary(args, plan)
            print(f"比对 {plan['base'] or '无基线'}，变更 {len(plan['changed'])} 个文件，范围 {plan['scope']}")
            for reason in plan.get("reasons", []):
                print(f"  {reason}")
            for path in plan.get("display_only", ()):
                print("  仅显示文案 · " + path)
            for path, flag in plan.get("opt_in", {}).items():
                print(f"  专项采集 · {path}（{flag}，本次只做静态检查）")
            for path in plan.get("changed_tests", ()):
                print("  直接改动的测试 · " + path)
            for key in ("frontend", "backend", "browser", "compatibility"):
                if plan.get(key):
                    print(f"  {key} · {len(plan[key])} 个测试文件")
            for path, sites in case_targets.items():
                selected = [f"@{s['tag']}" if "tag" in s else f"{s['line']}:{s['column']}" for s in sites]
                print(f"  {path} · {', '.join(selected)}")
            print("打包后镜像验收：" + ", ".join(plan["image"]["scenarios"]))
            if engines:
                print("浏览器：" + ", ".join(engines))
        cache_directory = ROOT.parent / (ROOT.name + "-verify-cache")
        if isinstance(guard, LinuxTestGuard) and any(verification_cache.kind(job) == "frontend-unit" for job in jobs):
            require(guard.check(), guard.reason)
        resolved = prepared(ROOT, jobs, guard, environment, cache_directory, args.no_reuse)
        print(f"验证范围：{args.mode}；证据目录：{directory}", flush=True)
        summary = {
            "scope": args.mode,
            "daily": args.daily,
            "planning_seconds": planning_seconds,
            "targets": targets,
            **({"plan": plan, "engines": list(engines), "source": revision} if plan else {}),
            **({"handoff": {"ref": handoff.ref, "head": handoff.head}} if handoff else {}),
            "steps": results,
            "status": "failed",
            "admission_seconds": 0,
        }
        try:
            if engines or not all(entry[-1] for entry in resolved):
                admitting = time.monotonic()
                require(guard.check(admission=True) if focused else guard.admit(), guard.reason)
                summary["admission_seconds"] = round(time.monotonic() - admitting, 3)
            execute(
                runner,
                ROOT,
                directory,
                cache_directory,
                resolved,
                environment,
                lambda job: job_environment(args.mode, job, environment),
                summary,
                args.no_reuse,
            )
            require(guard.check(), guard.reason)
            if engines:
                if handoff:
                    handoff.confirm(cloud.BROWSERS)
                    check_boundary(args, plan)
                    require(source_fingerprint(ROOT) == revision, "进入浏览器验收前源码已变化")
                with recorded_step(
                    results, scope="browsers", evidence=str(directory / "browser-results.json")
                ) as entry:
                    entry["engines"] = run_batches(
                        runner,
                        environment,
                        directory,
                        cache_directory / "browser",
                        engines,
                        use_build=args.mode in {"browser", "full", "affected"},
                        targets=targets,
                        compat_targets=compat_targets,
                        case_targets=case_targets,
                        strict_sites=args.mode == "compat" and not plan,
                        no_reuse=args.no_reuse,
                    )
                    entry["sha256"] = digest(directory / "browser-results.json")
            for item in results:
                if "command" in item:
                    require(
                        verification_cache.command_proof(Path(item["evidence"])) == item["proof"],
                        "验证期间检查日志或进程清理记录已变化",
                    )
            if handoff:
                handoff.confirm(cloud.FINISH)
            require(revision is None or source_fingerprint(ROOT) == revision, "验证期间源码已变化")
            if plan:
                check_boundary(args, plan)
            if handoff:
                summary["handoff"]["confirmed"] = True
            require(not runner.stopping.is_set(), "验证已中断")
            summary["status"] = "completed"
            summary["counts"] = verification_cache.totals(results)
            print("用例核对", json.dumps(summary["counts"], ensure_ascii=False), flush=True)
        finally:
            summary["elapsed_seconds"] = round(time.monotonic() - started, 3)
            atomic_json(directory / "results.json", summary)
        print("所选检查完成；此结果不等同于发布交付凭据。", flush=True)
        if handoff and handoff.ref == "refs/heads/main":
            cmd = ["npm", "run", "verify:image", "--", "--verification", str(directory / "results.json")]
            if args.base:
                cmd.extend(["--base", args.base])
            if args.full:
                cmd.append("--full")
            print("如需发布，提交并打包后、打标签前执行 " + shlex.join(cmd), flush=True)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error)) from error
