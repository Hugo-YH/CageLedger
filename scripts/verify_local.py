"""Resource-managed checks; focused commands require explicit targets, never all-test fallback."""

import argparse
import json
import os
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
from frontend_build import default_receipt
from linux_test_guard import LinuxTestGuard
from release_browsers import managed_pdf_browser
from release_host_guard import HostGuard
from release_runtime import ROOT, Runner, atomic_json, isolation_environment, require, source_fingerprint
from release_tools import release_converter
from verification_browsers import ALL_ENGINES, ENGINES, browser_targets, run_batches
from verification_host import host_task_lock
from verification_impact import release_plan
from verification_parallel import CAPS, worker_budget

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
    if plan["scope"] == "docs":
        paths = [p for p in plan["changed"] if (ROOT / p).is_file()]
        jobs = [["npm", "run", "lint:md"]]
        if paths:
            jobs.append(["node", "node_modules/prettier/bin/prettier.cjs", "--check", "--", *paths])
        return jobs
    jobs = commands("quality", [])
    if "frontend-contract" in plan.get("areas", ()):
        jobs.append(["node", "--test", "scripts/tests/frontend_lifecycle.test.mjs"])
    if plan["frontend"]:
        jobs.extend(commands("unit", plan["frontend"]))
    if plan["backend"]:
        modules = [path.removesuffix(".py").replace("/", ".") for path in plan["backend"]]
        jobs.extend(commands("python", modules))
    if plan["browser"]:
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


def resolve_job(job, guard, environment, cache, no_reuse):
    budget = None
    if verification_cache.kind(job) == "frontend-unit":
        budget = worker_budget(guard, "vitest")
        job = list(job)
        job[job.index("--maxWorkers=1")] = f"--maxWorkers={budget['workers']}"
    key = verification_cache.cache_key(ROOT, job, environment)
    prior = None if no_reuse else verification_cache.lookup(cache, key, job)
    return job, budget, key, prior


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


def run_step(runner, mode, job, log, environment, cache_directory, key, prior, entry):
    if prior:
        require(
            verification_cache.cache_key(ROOT, job, environment) == key
            and verification_cache.lookup(cache_directory, key, job) == prior,
            "复用前检查输入或原始证据已变化",
        )
        entry.update(status="reused", evidence=prior["log"], fingerprint=key)
        counts = verification_cache.test_counts(job, Path(prior["log"]))
        if counts:
            entry["tests"] = counts
        print(f"复用已通过检查：{' '.join(job)}；原证据：{entry['evidence']}", flush=True)
        return
    if key is not None:
        (cache_directory / (key + ".json")).unlink(missing_ok=True)
    entry["evidence"] = str(log)
    runner.run(job, log, env=job_environment(mode, job, environment))
    require(runner.guard.check(), runner.guard.reason)
    reusable = verification_cache.test_evidence(job, log)
    if key is not None:
        require(verification_cache.cache_key(ROOT, job, environment) == key, "检查输入已变化")
        if reusable:
            verification_cache.remember(cache_directory, key, job, log)
        entry.update(fingerprint=key, reusable=reusable)
    counts = verification_cache.test_counts(job, log)
    if counts:
        entry["tests"] = counts
        if counts["skipped"]:
            print(f"跳过 {counts['skipped']} 项，未计入通过，不复用本阶段。", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=MODES)
    parser.add_argument("targets", nargs="*")
    parser.add_argument("--grep")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--no-reuse", action="store_true", help="Rerun selected checks instead of using valid local evidence"
    )
    parser.add_argument("--base", help="比对指定的祖先提交或标签，默认最近正式版")
    parser.add_argument("--full", action="store_true", help="云端明确执行全量验收")
    parser.add_argument("--with-firefox", action="store_true", help="在主要浏览器之外加测 Firefox")
    args = parser.parse_args()
    require(args.mode == "affected" or not (args.base or args.full), "仅按改动验收支持 --base 和 --full")
    require(
        not args.with_firefox or args.mode in {"affected", "full", "browser", "compat"}, "当前入口不支持 --with-firefox"
    )
    plan = None
    engines = batch_engines(args)
    targets = args.targets
    compat_targets = []
    case_targets = {}
    if args.mode == "affected":
        require(not args.targets and not args.grep, "自动选测不允许额外的文件或过滤参数")
        plan = release_plan(ROOT, args.base, force_full=args.full)
        jobs = planned_commands(plan)
        targets = plan.get("browser", [])
        compat_targets = plan.get("compatibility", [])
        case_targets = plan.get("browser_cases", {})
        if not targets and plan["scope"] != "full":
            engines = ()
    else:
        jobs = commands(args.mode, args.targets, args.grep)
        if args.mode == "browser":
            targets, case_targets = browser_targets(args.targets)
        if args.with_firefox:
            jobs[-1].append("--with-firefox")
    if args.dry_run:
        preview = {**plan, "engines": engines, "commands": jobs} if plan else jobs
        if plan and sys.platform == "linux":
            preview["adaptive_worker_caps"] = CAPS
        print(json.dumps(preview, ensure_ascii=False, indent=2))
        return
    started = time.monotonic()
    directory = (
        ROOT.parent
        / (ROOT.name + "-verify-state")
        / (datetime.now(UTC).strftime("%Y%m%dT%H%M%S") + "-" + uuid4().hex[:8])
    )
    if engines and not plan:
        # The browser commands in the dry run are templates. Resolve their exact files
        # from Playwright's catalog under the same host lock as the preceding checks.
        jobs = jobs[:-2] if args.mode in {"full", "browser"} else []
    needs_runtime = args.mode in {"check", "full", "browser"} or bool(plan and (engines or plan.get("backend")))
    converter = release_converter(ROOT) if needs_runtime else nullcontext()
    browser = managed_pdf_browser(ROOT) if needs_runtime or args.mode in {"e2e", "compat"} else nullcontext()
    with host_task_lock(), converter, browser:
        guard = verification_guard(directory / "host")
        runner = Runner(ROOT, guard)
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda _s, _f: runner.stopping.set())
        # Focused unit/API checks still take the host lock and monitor pressure;
        # browser/full suites require the longer stable admission observation.
        focused = (
            bool(plan and plan["scope"] == "docs")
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
            require(plan == release_plan(ROOT, args.base, force_full=args.full), "等待验收期间改动范围已变化")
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
        resolved = [resolve_job(job, guard, environment, cache_directory, args.no_reuse) for job in jobs]
        print(f"验证范围：{args.mode}；证据目录：{directory}", flush=True)
        summary = {
            "scope": args.mode,
            "targets": targets,
            **({"plan": plan, "engines": list(engines), "source": revision} if plan else {}),
            "steps": results,
            "status": "failed",
            "admission_seconds": 0,
        }
        try:
            if engines or not all(prior for _, _, _, prior in resolved):
                admitting = time.monotonic()
                require(guard.check(admission=True) if focused else guard.admit(), guard.reason)
                summary["admission_seconds"] = round(time.monotonic() - admitting, 3)
            for index, (job, budget, key, prior) in enumerate(resolved):
                if budget and not prior:
                    # Earlier stages can change the headroom. Rebind both the command and its proof.
                    require(guard.check(), guard.reason)
                    job, budget, key, prior = resolve_job(
                        jobs[index], guard, environment, cache_directory, args.no_reuse
                    )
                log = directory / f"step-{index + 1}" / "command.log"
                print(f"[{index + 1}/{len(jobs)}] {' '.join(job)}", flush=True)
                with recorded_step(results, command=job) as entry:
                    if budget:
                        entry["parallelism"] = budget
                    run_step(runner, args.mode, job, log, environment, cache_directory, key, prior, entry)
                    entry["proof"] = verification_cache.command_proof(Path(entry["evidence"]))
                print(f"{entry['status']} · {entry['elapsed_seconds']}s", flush=True)
                atomic_json(directory / "results.json", {**summary, "status": "running"})
            if engines:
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
                        no_reuse=args.no_reuse,
                    )
            for item in results:
                if "command" in item:
                    require(
                        verification_cache.command_proof(Path(item["evidence"])) == item["proof"],
                        "验证期间检查日志或进程清理记录已变化",
                    )
            require(revision is None or source_fingerprint(ROOT) == revision, "验证期间源码已变化")
            if plan:
                require(plan == release_plan(ROOT, args.base, force_full=args.full), "验收期间基线或改动范围已变化")
            require(not runner.stopping.is_set(), "验证已中断")
            summary["status"] = "completed"
        finally:
            summary["elapsed_seconds"] = round(time.monotonic() - started, 3)
            atomic_json(directory / "results.json", summary)
        print("所选检查完成；此结果不等同于发布交付凭据。", flush=True)
        if plan:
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
