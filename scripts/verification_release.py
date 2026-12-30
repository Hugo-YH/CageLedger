"""Run the Mac release checks under its existing host lease and validate cloud release receipts."""

import json
import re
from collections import Counter, defaultdict
from pathlib import Path

import verification_cache as cache
import verification_jobs as jobs
import verification_reports as reports
import verify_local
from release_runtime import RELEASE_ENGINES, atomic_json, command, digest, hashed, require
from verification_browsers import ALL_ENGINES, run_batches
from verification_case_cache import BATCH, identities, inspect_origin
from verification_impact import SMOKE, release_plan
from verification_parallel import CAPS


def _mac_checks(pipeline, plan, fingerprint):
    # The Mac build has its own journal stage, including both output trees.
    commands = [job for job in verify_local.planned_commands(plan) if job != ["npm", "run", "build:shared"]]
    require(commands, "发布检查没有可执行任务")
    journal, runner = pipeline.journal, pipeline.runner
    key = hashed([fingerprint, plan, commands])
    attempt = journal.begin("check", key)
    # Keep the journal bound to the entire tree. Individual cache entries
    # already sign their own source inputs within the verified runtime.
    directory = journal.directory / "checks-cache" / pipeline.runtime
    summary = {"plan": plan, "steps": [], "status": "failed"}
    try:
        env = pipeline.environment
        pending = jobs.prepared(pipeline.repo, commands, runner.guard, env, directory, False)
        jobs.execute(
            runner,
            pipeline.repo,
            attempt,
            directory,
            pending,
            env,
            lambda job: verify_local.job_environment("affected", job, env),
            summary,
            False,
        )
        require(runner.guard.check(), runner.guard.reason)
        pipeline.verify_runtime()
        require(pipeline.fingerprint() == fingerprint, "发布检查期间输入发生变化")
        evidence = []
        for entry in summary["steps"]:
            log = Path(entry["evidence"])
            evidence.extend([log, log.with_name(log.stem + "-cleanup.json")])
        summary["status"] = "completed"
        atomic_json(attempt / "results.json", summary)
        journal.end("check", "passed", [attempt / "results.json", *evidence], exit_code=0, commands=commands)
    except BaseException as exc:
        journal.end("check", "failed", reason=str(exc))
        raise


def _mac_browsers(pipeline, plan, fingerprint):
    # Even a metadata-only release exercises startup on both engines. Retain the
    # Mac development server and separate isolated databases for selected cases.
    targets = plan.get("browser") or [SMOKE]
    compat = plan.get("compatibility") or [SMOKE]
    selectors = plan.get("browser_cases", {}) if plan.get("browser") else {SMOKE: [{"tag": "compat-startup-motion"}]}
    journal = pipeline.journal
    attempt = journal.begin("selected-browsers", hashed([fingerprint, plan, targets, compat, selectors]))
    try:
        engines = run_batches(
            pipeline.runner,
            pipeline.environment,
            attempt,
            journal.directory / "browser-cache" / pipeline.runtime,
            RELEASE_ENGINES,
            use_build=False,
            targets=targets,
            compat_targets=compat,
            case_targets=selectors,
        )
        require(set(engines) == set(RELEASE_ENGINES), "发布缺少必测浏览器")
        pipeline.verify_runtime()
        require(pipeline.fingerprint() == fingerprint, "浏览器验收期间发布输入发生变化")
        report = attempt / "browser-results.json"
        summary = json.loads(report.read_text())
        reports.verify_files(summary)
        evidence = [report]
        for entry in summary["catalogs"].values():
            path = Path(entry["path"])
            evidence.extend([path, path.with_suffix(".log"), path.with_name(path.stem + "-cleanup.json")])
        for row in summary["groups"]:
            evidence.extend(Path(row["directory"]) / name for name in row["sha256"])
        journal.end("selected-browsers", "passed", evidence, report=str(report), engines=engines, exit_code=0)
        journal.data["browser_input"] = fingerprint
        journal.save()
    except BaseException as exc:
        journal.end("selected-browsers", "failed", reason=str(exc))
        raise


def verify_mac(pipeline, *, full=False):
    """The caller already holds the release and host locks and has admitted the Mac guard."""
    pipeline.verify_runtime()
    fingerprint = pipeline.fingerprint()
    journal = pipeline.journal
    # After a local tag is created it becomes the newest tag. A resumed release
    # must compare with its original predecessor, never with its own new tag.
    prior = journal.data.get("verification_plan") if journal.data.get("commit_intent") else None
    plan = release_plan(pipeline.repo, prior["base"] if prior else None, force_full=full)
    require(plan["scope"] in ({"full"} if full else {"affected", "docs"}), f"发布检查范围不可用：{plan.get('reasons')}")
    require(not prior or plan["base_commit"] == prior["base_commit"], "发布基线发生变化")
    journal.data["verification_plan"] = plan
    journal.save()
    _mac_checks(pipeline, plan, fingerprint)
    pipeline.stage("build", ["npm", "run", "build"], [pipeline.repo / "web-dist", pipeline.repo / ".vitepress/dist"])
    require(pipeline.fingerprint() == fingerprint, "构建期间发布输入发生变化")
    if full:
        pipeline.browsers()
    else:
        _mac_browsers(pipeline, plan, fingerprint)
    require(plan == release_plan(pipeline.repo, plan["base"], force_full=full), "发布验收期间基线或选测范围变化")
    require(not pipeline.runner.stopping.is_set(), "发布验收中断")


def _check_commands(plan, steps):
    expected = Counter(map(tuple, jobs.split_jobs(verify_local.planned_commands(plan))))
    actual = Counter()
    logs = set()
    for step in steps:
        job = step["command"]
        require(step["status"] in ("passed", "reused") and isinstance(job, list) and job, "无效的检查步骤")
        log = Path(step["evidence"])
        require(log not in logs and cache.command_proof(log) == step["proof"], "命令日志重复、变更或清理不完整")
        logs.add(log)
        counts = cache.test_counts(job, log)
        if counts is not None:
            require(step["tests"] == counts and counts["skipped"] == 0, "单元测试记录与日志不符或存在跳过")
        elif cache.kind(job):
            require(cache.test_evidence(job, log), "静态检查证据缺失")
        if cache.kind(job) == "frontend-unit":
            workers = step["parallelism"]["workers"]
            require(type(workers) is int and 1 <= workers <= CAPS["vitest"], "无效的 Vitest 并发数")
            job = job.copy()
            job[job.index(f"--maxWorkers={workers}")] = "--maxWorkers=1"
        actual[tuple(job)] += 1
    require(expected and expected == actual, "验收命令与发布选测计划不一致")


def _check_browsers(repo, plan, directory, engines, step):
    path = directory / "browser-results.json"
    require(
        step["status"] == "passed"
        and Path(step["evidence"]) == path
        and path.resolve() == path
        and digest(path) == step["sha256"],
        "浏览器验收记录已变化",
    )
    report = json.loads(path.read_text())
    targets = plan.get("browser", [])
    compat = plan.get("compatibility", [])
    selectors = plan.get("browser_cases", {})
    require(
        report["status"] == "passed"
        and report["targets"] == targets
        and report["compat_targets"] == compat
        and report["case_targets"] == selectors
        and report["engines"] == step["engines"]
        and set(report["preflight"]) == set(report["catalogs"]) == set(report["engines"]) == set(engines)
        and all(check["status"] == "passed" for check in report["preflight"].values()),
        "浏览器选测范围与发布计划不符",
    )
    reports.verify_files(report)
    expected = {}
    for engine in engines:
        catalog = report["catalogs"][engine]
        raw = json.loads(Path(catalog["path"]).read_text())
        selected = reports.catalog_cases(repo, raw, engine)
        require(catalog["exit_code"] == 0 and len(selected) == catalog["count"], "浏览器目录记录无效")
        if selectors:
            selected, _, _ = reports.filter_catalog(engine, raw, selected, selectors)
        expected[engine] = reports.selected_cases(engine, selected, targets, compat_targets=compat)
    actual = defaultdict(list)
    reused = Counter()
    if any(row["status"] == "reused" for row in report["groups"]):
        root = repo / "tests/e2e"
        files = {path.relative_to(root).as_posix(): digest(path) for path in root.rglob("*.spec.ts")}
        keys, _, _ = identities(repo, files, report["catalogs"], expected, report["case_contexts"], True)
    for row in report["groups"]:
        engine = row["engine"]
        require(engine in expected and row["status"] in ("passed", "reused"), "浏览器组未通过")
        files = {expected[engine][key][0] for key in row["ids"]}
        require(files and all(row["built"] is (file not in reports.DEV_PROBES) for file in files), "浏览器构建模式不符")
        group = reports.Group(engine, row["built"], tuple(sorted(files)), tuple(row["ids"]))
        if row["status"] == "reused":
            subset = {case: keys[engine, case] for case in group.ids}
            checked = inspect_origin(Path(row["directory"]), row["sha256"][BATCH], engine, group.built, subset)
            reused[engine] += len(subset)
        else:
            checked = reports.inspect_group(Path(row["directory"]), group, expected[engine])
        require(all(row[key] == value for key, value in checked.items()), "浏览器组原始证据已变化")
        actual[engine].extend(checked["ids"])
    reports.verify_totals(expected, actual)
    for engine, catalog in expected.items():
        counts = report["engines"][engine]
        require(
            catalog and counts["verified"] == counts["selected"] == len(catalog) and counts["reused"] == reused[engine],
            "浏览器覆盖数量不符",
        )


def validate_record(repo, plan, path, fingerprint):
    """Compare the complete release plan against actual commands and executed browser IDs."""
    path = Path(path).absolute()
    try:
        require(path.is_file() and path.resolve() == path, "验收记录缺失或重定向")
        record = json.loads(path.read_text())
        require(
            record["status"] == "completed"
            and record["scope"] == "affected"
            and record["daily"] is False
            and record["source"] == fingerprint,
            "需要同一源码的完整发布选测凭据",
        )
        # A commit of the already verified tree may change only the recorded HEAD.
        prior_head = record["plan"]["head"]
        handoff = record.get("handoff")
        require(
            handoff == {"ref": "refs/heads/main", "head": prior_head, "confirmed": True}
            and handoff["confirmed"] is True,
            "缺少与验收提交一致的 Gitea main 交接确认，请运行 verify:cloud",
        )
        require(
            re.fullmatch(r"[0-9a-f]{40}(?:[0-9a-f]{24})?", prior_head)
            and record["plan"] == {**plan, "head": prior_head}
            and record["targets"] == plan.get("browser", []),
            "选测计划已变化",
        )
        if prior_head != plan["head"]:
            require(
                command(["git", "merge-base", prior_head, plan["head"]], repo) == prior_head,
                "最终发布提交未包含已验收的交接提交",
            )
        browser = plan["scope"] == "full" or bool(plan.get("browser"))
        engines = tuple(record["engines"])
        require(engines in (RELEASE_ENGINES, ALL_ENGINES) if browser else not engines, "浏览器引擎与计划不符")
        steps = record["steps"]
        groups = [step for step in steps if step.get("scope") == "browsers"]
        require(len(groups) == int(browser), "浏览器阶段缺失或重复")
        _check_commands(plan, [step for step in steps if step.get("scope") != "browsers"])
        if browser:
            _check_browsers(repo, plan, path.parent, engines, groups[0])
    except (OSError, ValueError, AttributeError, KeyError, TypeError, IndexError) as exc:
        raise RuntimeError("发布验收凭据损坏或缺失") from exc
