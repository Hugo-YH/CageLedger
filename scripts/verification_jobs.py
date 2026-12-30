"""Schedule independent checks under one host budget. Workers only own child processes."""

import tempfile
import time
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path

import verification_cache as cache
from release_runtime import atomic_json, hashed, require
from verification_inputs import JobInputs
from verification_parallel import schedule_tasks, worker_budget
from verification_results import explicit_browser_counts
from verification_timing import load_timings, ordered, save_timings


def workload(job):
    return {"static": "quality", "quality": "quality", "backend-unit": "python", "frontend-unit": "vitest"}.get(
        cache.kind(job), "build"
    )


def split_jobs(jobs):
    # One isolated module per shard. Keep setUpModule/shared case factories together.
    for job in jobs:
        if job[1:2] == ["scripts/run_python_tests.py"]:
            targets = defaultdict(list)
            seen = set()
            for name in job[2:]:
                require(name not in seen, "重复 Python 目标")
                seen.add(name)
                targets[".".join(name.split(".")[:2])].append(name)
            for names in targets.values():
                yield [*job[:2], *names]
        elif job[1:3] == ["node_modules/vitest/vitest.mjs", "run"] and not job[3].startswith("--"):
            # Keep all sites from a file together. Limit the rerun cost after one failed file,
            # while keeping enough files in each process for Vitest's own worker pool.
            end = job.index("--maxWorkers=1")
            files = defaultdict(list)
            for target in job[3:end]:
                files[target.partition(":")[0]].append(target)
            paths = list(files)
            for offset in range(0, len(paths), 12):
                targets = [target for path in paths[offset : offset + 12] for target in files[path]]
                yield [*job[:3], *targets, *job[end:]]
        else:
            yield job


PARALLEL_MODULES = {
    "test_api_contracts",
    "test_api_inventory",
    "test_husbandry_monthly_cages",
    "test_quantity_balance_reconciliation",
    "test_quantity_opening_balance",
    "test_money_fields",
    "test_linux_test_guard",
    "test_verification_cache",
    "test_verification_parallel",
    "test_verification_impact",
    "test_verification_incremental",
    "test_verification_artifact",
    "test_verification_browsers",
}


def exclusive(job):
    if workload(job) == "python":
        # Only modules reviewed for private databases, ephemeral listeners and
        # fixtures or pure in-memory work can share a wave. New modules are exclusive.
        return job[1:2] != ["scripts/run_python_tests.py"] or job[2].split(".")[1] not in PARALLEL_MODULES
    return workload(job) in {"vitest", "build"} or job[:3] == ["npm", "run", "check:quality"]


def bind(job, guard):
    if workload(job) != "vitest":
        return job, None
    budget = worker_budget(guard, "vitest")
    job = job.copy()
    job[job.index("--maxWorkers=1")] = f"--maxWorkers={budget['workers']}"
    return job, budget


def prepared(repo, jobs, guard, env, directory, no_reuse):
    inputs = JobInputs(repo, env)
    entries = []
    for job in split_jobs(jobs):
        actual, budget = bind(job, guard)
        key = inputs.key(actual)
        prior = None if no_reuse else cache.lookup(directory, key, actual)
        entries.append((job, actual, budget, key, prior))
    return entries


def isolated_run(runner, job, log, env):
    if workload(job) != "python":
        runner.run(job, log, env=env)
        return
    with tempfile.TemporaryDirectory(prefix="cl-python-") as temp:
        runner.run(job, log, env={**env, "TMPDIR": temp, "TMP": temp, "TEMP": temp, "CAGELEDGER_EPHEMERAL_DB": "1"})
    require(not Path(temp).exists(), "Python 分片临时目录未清理")


def failure_marker(cache_dir, template):
    # Scheduling hint only. Use the unbound command so a different Vitest
    # worker budget or a fix to the source does not lose the failure.
    return cache_dir / "last-failures" / (hashed(template) + ".json")


def execute(runner, root, directory, cache_dir, jobs, environment, environment_for, summary, no_reuse):
    steps = summary["steps"]
    path = cache_dir / "job-times.json"
    times = load_timings(path)
    samples = {}
    active = {}
    markers = [failure_marker(cache_dir, job[0]) for job in jobs]
    waves = defaultdict(list)
    for i, (job, *_) in enumerate(jobs):
        waves[workload(job)].append(i)
    # Start independent, audited Python shards alongside static checks. Use
    # the stricter common cost (1.5 cores, 4 GiB) and a single dispatcher.
    if (
        waves.get("quality")
        and waves.get("python")
        and all(cache.kind(jobs[i][0]) == "static" for i in waves["quality"])
    ):
        shared = [i for i in waves["python"] if not exclusive(jobs[i][0])]
        waves["quality"].extend(shared)
        waves["python"] = [i for i in waves["python"] if i not in shared]
    summary["peak_jobs"] = 0

    def checkpoint():
        atomic_json(directory / "results.json", {**summary, "status": "running"})

    def complete(index, future=None):
        entry, begin = active.pop(index)
        try:
            if future is not None:
                future.result()
                with runner.guard_lock:
                    require(runner.guard.check(), runner.guard.reason)
            job = entry["command"]
            log = Path(entry["evidence"])
            entry["proof"] = cache.command_proof(log)
            counts = cache.test_counts(job, log)
            if job[1] in {"node_modules/@playwright/test/cli.js", "scripts/test_desktop_compat.mjs"}:
                counts = explicit_browser_counts(job, environment)
            if counts:
                entry["tests"] = counts
                require(counts["skipped"] == 0, "跳过用例不能通过验收")
            entry["status"] = "passed" if future else "reused"
            if future and cache.kind(job):
                require(cache.test_evidence(job, log), "缺少完整的验证证据")
                samples[hashed(jobs[index][0])] = time.monotonic() - begin
            markers[index].unlink(missing_ok=True)
        except BaseException:
            entry["status"] = "failed"
            atomic_json(markers[index], {"evidence": entry["evidence"]})
            raise
        finally:
            entry.update(ended=datetime.now(UTC).isoformat(), elapsed_seconds=round(time.monotonic() - begin, 3))
            print(f"[{index + 1}/{len(jobs)}] {entry['status']} · {entry['elapsed_seconds']}s", flush=True)
            checkpoint()

    def start(pool, index, budget):
        original, job, vitest, key, prior = jobs[index]
        if vitest and not prior:
            actual, vitest = bind(original, runner.guard)
            if actual != job:
                job = actual
                key = JobInputs(root, environment).key(job)
                prior = None if no_reuse else cache.lookup(cache_dir, key, job)
        log = Path(prior["log"]) if prior else directory / f"step-{index + 1}" / "command.log"
        entry = dict(
            command=job,
            evidence=str(log),
            fingerprint=key,
            parallelism=vitest or budget,
            status="running",
            started=datetime.now(UTC).isoformat(),
        )
        steps.append(entry)
        active[index] = (entry, time.monotonic())
        if prior:
            require(cache.lookup(cache_dir, key, job) == prior, "复用前证据已变化")
            if vitest and "parallelism" in prior:
                # Release evidence describes the process that wrote the log.
                entry.update(
                    command=prior["command"],
                    parallelism=prior["parallelism"],
                    requested_command=job,
                    requested_parallelism=vitest,
                )
            return complete(index)
        if key:
            (cache_dir / (key + ".json")).unlink(missing_ok=True)
        summary["peak_jobs"] = max(summary["peak_jobs"], len(active))
        print(f"[{index + 1}/{len(jobs)}] {' '.join(job)}", flush=True)
        return pool.submit(isolated_run, runner, job, log, environment_for(job))

    try:
        # Barrier before the shared build (it regenerates release notes), then
        # browser groups use the checked artifact. No nested worker pools.
        for kind in ("quality", "vitest", "python", "build"):
            indexes = waves.get(kind, [])
            if not indexes:
                continue
            if kind != "build":
                indexes = ordered(indexes, {i: times.get(hashed(jobs[i][0])) for i in indexes})
            if kind == "python":
                indexes.sort(key=lambda i: exclusive(jobs[i][0]))
            # Respect build dependencies and resource barriers. A failure in
            # an earlier wave still stops later waves.
            if kind != "build":
                indexes.sort(key=lambda i: not markers[i].is_file())
            schedule_tasks(runner, kind, indexes, start, complete, exclusive=lambda i: exclusive(jobs[i][0]))
        require(len(steps) == len(jobs) and all(s["status"] in {"passed", "reused"} for s in steps), "检查未全部执行")
    finally:
        # Commit surviving shards even if a peer failed. Never cache a mid-run
        # mutation, an altered log, a skipped test or an interrupted command.
        fresh = JobInputs(root, environment)
        for entry in steps:
            if entry["status"] not in {"passed", "reused"}:
                continue
            job, key, log = entry["command"], entry["fingerprint"], Path(entry["evidence"])
            require(cache.command_proof(log) == entry["proof"], "验证期间检查日志或进程清理记录已变化")
            if key:
                require(fresh.key(job) == key, "检查输入已变化")
                if entry["status"] == "passed":
                    cache.remember(cache_dir, key, job, log, parallelism=entry["parallelism"])
        save_timings(path, samples)
