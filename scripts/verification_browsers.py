"""One host admission for isolated Playwright groups with a single worker per database."""

import json
import os
import re
import tempfile
import time
from collections import defaultdict
from pathlib import Path

import frontend_build
import verification_cache
from release_runtime import (
    RELEASE_ENGINES,
    CommandFailed,
    atomic_json,
    browser_installations,
    database_probe,
    digest,
    hashed,
    ports_available,
    require,
    tool_tree,
)
from verification_case_cache import CaseCache, context, identities
from verification_parallel import CAPS, schedule_groups, worker_budget
from verification_reports import (
    browser_history,
    catalog_cases,
    filter_catalog,
    groups,
    inspect_group,
    lookup_catalog,
    selected_cases,
    verify_files,
    verify_totals,
)
from verification_timing import estimates, load_timings, save_timings

CLI = ["node", "node_modules/@playwright/test/cli.js", "test"]
SERIAL = ["--workers=1", "--retries=0"]
ENGINES = RELEASE_ENGINES
ALL_ENGINES = ("chromium", "firefox", "webkit")


def browser_command(group, positions=None):
    # Playwright ORs file patterns and exact source locations. Never add a bare
    # pattern alongside a location for the same file: that would run every test.
    targets = []
    for file in group.files:
        pattern = r"tests/e2e/" + re.escape(file) + "$"
        if positions and file in positions:
            require(positions[file], f"没有选中的浏览器用例：{file}")
            targets.extend(f"{pattern}:{line}:{column}" for line, column in sorted(positions[file]))
        else:
            targets.append(pattern)
    executable = CLI if group.engine == "chromium" else ["node", "scripts/test_desktop_compat.mjs"]
    return [*executable, *targets, *SERIAL]


def browser_targets(arguments):
    """Allow a developer to replay individual sites from the automatic plan."""
    files = {}
    for target in arguments:
        file, *location = target.split(":")
        path = "tests/e2e/" + file.removeprefix("tests/e2e/")
        if location:
            require(
                len(location) == 2 and all(re.fullmatch(r"[1-9]\d*", n) for n in location),
                f"请指定测试文件或 文件:行:列：{target}",
            )
            require(path not in files or files[path], f"同一文件不能同时指定全部和部分用例：{file}")
            site = {"line": int(location[0]), "column": int(location[1])}
            if site not in files.setdefault(path, []):
                files[path].append(site)
        else:
            require(not files.get(path), f"同一文件不能同时指定全部和部分用例：{file}")
            files[path] = []
    return list(files), {path: sites for path, sites in files.items() if sites}


def rendering_paths(environment):
    if os.uname().sysname != "Linux":
        return ()
    home = Path.home()
    return (
        Path("/etc/os-release"),
        Path("/var/lib/dpkg/status"),
        Path("/etc/fonts"),
        Path("/usr/share/fontconfig"),
        Path("/usr/share/fonts"),
        Path("/usr/local/share/fonts"),
        home / ".fonts",
        Path(environment.get("XDG_DATA_HOME") or home / ".local/share") / "fonts",
        Path(environment.get("XDG_CONFIG_HOME") or home / ".config") / "fontconfig",
    )


def browser_inputs(repo, environment, engines, use_build):
    base = verification_cache.inputs(repo, [], environment, category="browser")
    installed = {str(d): tool_tree(d) for d in browser_installations(repo, engines=engines)}
    extra = repo.parent / "tooling/browser-libs"
    if "webkit" in engines and extra.is_dir():
        installed[str(extra)] = tool_tree(extra)
    # The cloud runner has a private hostname. Check the underlying OS and font
    # contents as well as the kernel and architecture when resuming after a restart.
    for path in rendering_paths(environment):
        if path.exists():
            installed[str(path)] = tool_tree(path.resolve(strict=True))
    build = None
    if use_build:
        # Validate against the entire checkout first. Only omit the redundant all-source hash
        # from the group key; the exact built bytes, tools and common source remain required.
        receipt = frontend_build.validate(repo, frontend_build.default_receipt(repo))
        build = {**receipt, "inputs": {k: v for k, v in receipt["inputs"].items() if k != "source"}}
    shared = hashed(
        {
            "check": base,
            "installed": installed,
            "build": build,
            "platform": tuple(os.uname()),
            "timezone": time.tzname,
        }
    )
    root = repo / "tests/e2e"
    files = {}
    for path in root.rglob("*.spec.ts"):
        require(path.is_file() and path.resolve() == path, "Missing or redirected browser test file")
        files[path.relative_to(root).as_posix()] = digest(path)
    return shared, files


def discover(repo, runner, directory, environment, engine):
    report = directory / "catalog" / (engine + ".json")
    command = [*CLI, *SERIAL, "--list", "--reporter=json"]
    if engine != "chromium":
        command.extend(["--config", "playwright.compat.config.ts"])
    runner.run(
        command,
        report.with_suffix(".log"),
        env={**environment, "CAGELEDGER_COMPAT_BROWSER": engine, "PLAYWRIGHT_JSON_OUTPUT_FILE": str(report)},
        timeout_seconds=180,
    )
    return catalog_cases(repo, json.loads(report.read_text()), engine)


def execute_group(runner, environment, directory, port, group, command):
    with runner.guard_lock:
        require(runner.guard.check(admission=True), runner.guard.reason)
    ports_available(port)
    health = {}
    with tempfile.TemporaryDirectory(prefix="cl-batch-") as scratch:
        env = {
            **environment,
            "TMPDIR": scratch,
            "CAGELEDGER_E2E_OUTPUT_DIR": str(directory / "chromium"),
            "CAGELEDGER_COMPAT_OUTPUT_DIR": str(directory / "compat"),
            "CAGELEDGER_E2E_PORT": str(port),
            "CAGELEDGER_E2E_API_PORT": str(port + 1),
            "CAGELEDGER_DOCS_PORT": str(port + 2),
            "CAGELEDGER_E2E_BUILD": "1" if group.built else "0",
        }
        if group.engine != "chromium":
            env.update(CAGELEDGER_COMPAT_PORT=str(port), CAGELEDGER_MANAGED_COMPAT_ENGINE=group.engine)
        probe = database_probe(port, health, api_offset=0 if group.built else 1, temporary_root=scratch)
        failure = None
        try:
            runner.run(command, directory / "command.log", env=env, probe=probe)
        except CommandFailed as exc:
            if exc.returncode != 1:
                raise
            # Preserve isolation evidence on a normal test failure. Exceptions
            # from resource guards, signals or cleanup are never resumable.
            failure = exc
        require(health.get("owned_listener") is True, "Missing isolated browser server receipt")
    require(not Path(scratch).exists(), "Browser temporary directory remained")
    atomic_json(directory / "isolation.json", {**health, "removed": True, "built": group.built})
    if failure:
        raise failure


def preflight(runner, env, directory, engines, checks):
    if os.uname().sysname != "Linux":
        return
    for engine in engines:
        output = directory / "preflight" / engine
        log = output / "command.log"
        checks[engine] = {"log": str(log), "status": "failed"}
        runner.run(
            ["node", "scripts/test_desktop_compat.mjs", "--check-host"],
            log,
            env={**env, "CAGELEDGER_MANAGED_COMPAT_ENGINE": engine, "CAGELEDGER_COMPAT_OUTPUT_DIR": str(output)},
            timeout_seconds=180,
        )
        checks[engine].update(status="passed", proof=verification_cache.command_proof(log))


def plan_groups(runner, cache, state, selected, use_build, fingerprint):
    # Freeze the packing hints for a given input and catalog. A capacity change
    # alters dispatch, not the membership or cache identity of a completed group.
    key = hashed(["packing-v2", fingerprint, selected, use_build])
    path = cache / "packing" / (key + ".json")
    timings = load_timings(path)
    if "lanes" not in timings:
        with runner.guard_lock:
            lanes = worker_budget(runner.guard, "browser")["workers"]
        timings = {**browser_history(state, selected, use_build), "lanes": lanes}
        save_timings(path, timings)
    lanes = max(1, min(int(timings.pop("lanes")), CAPS["browser"]))
    planned = []
    for engine, catalog in selected.items():
        seconds = {key: timings[f"{engine}/{key}"] for key in catalog if f"{engine}/{key}" in timings}
        failed = {key for key in catalog if f"failed/{engine}/{key}" in timings}
        planned.extend(groups(engine, catalog, use_build, seconds=seconds, lanes=lanes, recent_failures=failed))
    if not any(not name.startswith("failed/") for name in timings):
        return planned, {}
    costs = estimates([f"{group.engine}/{key}" for group in planned for key in group.ids], timings)
    durations = {group: sum(costs[f"{group.engine}/{key}"] for key in group.ids) for group in planned}
    # Run exclusive checks together so they do not repeatedly drain the parallel queue.
    planned.sort(key=lambda group: (not group.exclusive, -durations[group]))
    return planned, durations


def run_batches(
    runner,
    environment,
    directory,
    cache,
    engines=ENGINES,
    *,
    use_build=False,
    targets=(),
    compat_targets=(),
    case_targets=None,
    strict_sites=False,
    no_reuse=False,
):
    chosen = set(engines)
    require(chosen and len(chosen) == len(engines) and chosen <= set(ALL_ENGINES), "Invalid browser engines")
    require(not compat_targets or chosen - {"chromium"}, "指定兼容性测试时需选择 WebKit 或 Firefox")
    require(
        not case_targets or (("chromium" in chosen or compat_targets) and set(case_targets) <= set(targets)),
        "用例须属于选定的测试文件，仅运行兼容性用例时还需指定兼容冒烟",
    )
    repo = runner.repo
    env = {k: v for k, v in environment.items() if not k.startswith("UI_DESKTOP_") and k != "UI_MOBILE_CAPTURE"}
    state = directory.parent
    report = {
        "preflight": {},
        "status": "running",
        "targets": list(targets),
        "compat_targets": list(compat_targets),
        "case_targets": case_targets or {},
        "catalogs": {},
        "engines": {},
        "groups": [],
        "peak_groups": 0,
    }
    summary = directory / "browser-results.json"
    executed = defaultdict(list)
    selected = {}
    positions = {}
    excluded = {}
    running = {}
    try:
        preflight(runner, env, directory, engines, report["preflight"])
        inputs = browser_inputs(repo, env, engines, use_build)
        report["input"] = fingerprint = hashed(inputs)
        for engine in engines:
            key = hashed(["catalog", fingerprint, engine])
            cached = None if no_reuse else lookup_catalog(cache, key, state, repo, engine)
            if cached is not None:
                path, catalog = cached
            else:
                (cache / (key + ".json")).unlink(missing_ok=True)
                catalog = discover(repo, runner, directory, env, engine)
                path = directory / "catalog" / (engine + ".json")
            report["catalogs"][engine] = {
                "path": str(path),
                "sha256": digest(path),
                "proof": verification_cache.command_proof(path.with_suffix(".log")),
                "count": len(catalog),
                "fingerprint": key,
                "reused": cached is not None,
                "exit_code": 0,
            }
            if case_targets:
                catalog, positions[engine], excluded[engine] = filter_catalog(
                    engine, json.loads(path.read_text()), catalog, case_targets, strict_sites=strict_sites
                )
            selected[engine] = selected_cases(engine, catalog, targets, compat_targets=compat_targets)
        require(any(selected.values()), "No browser tests selected")
        require(browser_inputs(repo, env, engines, use_build) == inputs, "Browser inputs changed during discovery")
        for info in report["catalogs"].values():
            if not info["reused"]:
                atomic_json(cache / (info["fingerprint"] + ".json"), info)

        contexts = report["case_contexts"] = {engine: context(inputs[0], engine, env) for engine in engines}
        keys, labels, atomic = identities(repo, inputs[1], report["catalogs"], selected, contexts, use_build)
        receipts = CaseCache(cache, state, selected, keys, atomic)
        pending, reused = receipts.lookup(use_build, no_reuse)
        priority = receipts.prioritize(pending)
        for row in reused:
            row["name"] = f"{row['engine']}-reused-{len(report['groups']) + 1:02d}"
            report["groups"].append(row)
            executed[row["engine"]].extend(row["ids"])
        for engine, catalog in selected.items():
            print(
                f"{engine} · 选中 {len(catalog)} 项 · 复用 {len(executed[engine])} 项 · "
                f"优先复测 {len(priority[engine])} 项 · 其余待测 {len(pending[engine])} 项",
                flush=True,
            )
        atomic_json(summary, report)

        def record(group, evidence, status):
            entry, started = running.pop(group)
            if status == "passed":
                executed[group.engine].extend(evidence["ids"])
            entry.update(**evidence, status=status, elapsed_seconds=round(time.monotonic() - started, 3))
            atomic_json(summary, report)
            print(f"{entry['name']} {status} · {entry['elapsed_seconds']}s", flush=True)

        def start(pool, group, budget):
            catalog = selected[group.engine]
            sequence = len(report["groups"]) + 1
            name = f"{group.engine}-{sequence:02d}"
            command = browser_command(group, positions.get(group.engine))
            key = hashed([keys[group.engine, case] for case in group.ids])
            # Playwright location filters can't distinguish iterations registered
            # at the same column. Use exact top-level titles for literal tables.
            skipped = [
                f"{file} › {title}" for file in group.files for title in excluded.get(group.engine, {}).get(file, ())
            ]
            # Repacking or a mixed failure can leave just a subset of a
            # registration, including a single iteration at a shared site.
            if any(file in group.files and case not in group.ids for case, (file, _) in catalog.items()):
                manifest = directory / (name + "-include.txt")
                manifest.write_text("".join(labels[group.engine, case] + "\n" for case in group.ids))
                command.extend(["--test-list", str(manifest)])
            elif skipped:
                manifest = directory / (name + "-exclude.txt")
                manifest.write_text("\n".join(skipped) + "\n")
                command.extend(["--test-list-invert", str(manifest)])
                key = hashed([key, "--test-list-invert", skipped])
            entry = {
                "name": name,
                "engine": group.engine,
                "built": group.built,
                "priority": wave is priority,
                "recent_failure": group.recent_failure,
                "exclusive": group.exclusive or wave is priority,
                "command": command,
                "status": "running",
                "fingerprint": key,
                "count": len(group.ids),
            }
            if group in durations:
                entry["estimated_seconds"] = round(durations[group], 3)
            running[group] = (entry, time.monotonic())
            report["groups"].append(entry)
            receipts.invalidate(group)
            entry.update(parallelism=budget, port=5713 + sequence * 4)
            report["peak_groups"] = max(report["peak_groups"], len(running))
            atomic_json(summary, report)
            kind = "构建" if group.built else "开发"
            print(f"{name} · {kind} · {len(group.ids)} 项 · 运行中 {len(running)} 组", flush=True)
            return pool.submit(execute_group, runner, env, directory / name, entry["port"], group, command)

        def finish(group, future):
            entry, _ = running[group]
            run = directory / entry["name"]
            failure = None
            try:
                future.result()
            except CommandFailed as exc:
                if exc.returncode != 1:
                    raise
                failure = exc
            try:
                evidence = inspect_group(run, group, selected[group.engine], failed=failure is not None)
            except Exception as invalid:
                if failure:
                    raise failure from invalid
                raise
            runner.healthy()
            with runner.guard_lock:
                require(runner.guard.check(), runner.guard.reason)
            require(browser_inputs(repo, env, engines, use_build) == inputs, "Browser inputs changed")
            receipts.save(group, run, entry["command"], evidence)
            record(group, evidence, "failed" if failure else "passed")
            if failure:
                raise failure

        # Drain previously failed cases before launching any slow, untested
        # groups. A failed priority wave prevents dispatching the next wave.
        for wave in (priority, pending):
            if any(wave.values()):
                planned, durations = plan_groups(runner, cache, state, wave, use_build, inputs[0])
                schedule_groups(runner, planned, start, finish, retry=wave is priority)
        verify_totals(selected, executed)
        verify_files(report)
        require(browser_inputs(repo, env, engines, use_build) == inputs, "Browser inputs changed")
        for engine, catalog in selected.items():
            if not catalog:
                continue
            report["engines"][engine] = {
                "selected": len(catalog),
                "verified": len(executed[engine]),
                "reused": sum(
                    g["count"] for g in report["groups"] if g["engine"] == engine and g["status"] == "reused"
                ),
            }
        runner.healthy()
        report["status"] = "passed"
        return report["engines"]
    except BaseException:
        report["status"] = "failed"
        for entry, started in running.values():
            entry.update(
                status="failed",
                directory=str(directory / entry["name"]),
                elapsed_seconds=round(time.monotonic() - started, 3),
            )
        raise
    finally:
        atomic_json(summary, report)
