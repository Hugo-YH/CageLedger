"""Resource budgets and adaptive dispatch under the managed host guard."""

import os
from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

from linux_test_guard import STALL_THRESHOLDS, LinuxTestGuard, pressure, quiet
from release_runtime import require

GIB = 1024**3
# A full observation period and measured low contention are needed to scale up.
CAPS = {"vitest": 12, "python": 8, "browser": 6, "quality": 6, "build": 2}
COLD_CAPS = {"vitest": 4, "python": 2, "browser": 3, "quality": 2, "build": 1}
# CPU and working memory (GiB) per isolated task, including child processes.
COSTS = {"vitest": (2, 4), "python": (1.5, 3), "browser": (2, 4), "quality": (1.5, 4), "build": (3, 5)}


def _cpu_capacity(cgroup):
    affinity = len(os.sched_getaffinity(0))
    quota, period = (cgroup / "cpu.max").read_text().split()
    if int(period) <= 0 or not affinity or (quota != "max" and int(quota) <= 0):
        raise ValueError("Invalid CPU capacity")
    return affinity if quota == "max" else min(affinity, int(quota) // int(period))


def worker_budget(guard, workload):
    """Call after the normal guard check. This scheduling hint never grants admission."""
    cpu_cost, memory_cost = COSTS[workload]
    result = {"workload": workload, "workers": 1}
    if not isinstance(guard, LinuxTestGuard):
        return dict(result, reason="native-serial")
    if guard.reason or not guard.sample:
        return dict(result, reason="guard-unavailable")
    sample = guard.sample
    try:
        cores = _cpu_capacity(guard.cgroup)
        limit = sample["memory_limit_bytes"]
        high = (guard.cgroup / "memory.high").read_text().strip()
        ceiling = limit if high == "max" else min(limit, int(high))
        available = max(0, ceiling - sample["memory_working_bytes"] - max(GIB, limit // 5))
        stalls = pressure(guard.cgroup)
        swap_growth = sample["swap_mib"] - guard.baseline_swap / 1024**2
        max_events = sample["events"]["max"] - guard.baseline_events["max"]
    except (AttributeError, KeyError, OSError, TypeError, ValueError):
        return dict(result, reason="telemetry-unavailable")
    throttled = sample.get("cpu_throttled_pct")
    result.update(
        cpu_cores=cores,
        cpu_throttled_pct=throttled,
        seconds_since_cpu_pressure=sample.get("seconds_since_cpu_pressure"),
        cpu_usage_cores=sample.get("cpu_usage_cores"),
        io_mib_per_second=sample.get("io_mib_per_second"),
        quiet_seconds=sample.get("quiet_seconds", 0),
        available_bytes=available,
        swap_growth_mib=swap_growth,
        max_events=max_events,
        **stalls,
    )
    memory = stalls["memory_stall_pct"] or 0
    cpu = stalls["cpu_stall_pct"] or 0
    io = stalls["io_stall_pct"] or 0
    if max_events > 0 or swap_growth > 64 or memory >= 1:
        return dict(result, reason="memory-pressure")
    if (throttled or 0) >= 25 or cpu >= 40:
        return dict(result, reason="cpu-pressure")
    recovery = result["seconds_since_cpu_pressure"]
    if workload == "browser" and guard.admitted and recovery is not None and recovery < 60:
        # A single quiet sample after a saturated group is insufficient to
        # launch two isolated servers and renderers together again.
        return dict(result, reason="browser-recovery")
    if io >= 10:
        return dict(result, reason="io-pressure")
    observed = workload in {"vitest", "python", "quality"} and result["quiet_seconds"] >= 60
    stable = (guard.admitted or observed) and result["quiet_seconds"] >= 10 and quiet(stalls)
    cap = (CAPS if stable else COLD_CAPS)[workload]
    limits = {"cpu": int(cores // cpu_cost), "memory": available // (memory_cost * GIB), "cap": cap}
    reason = min(limits, key=limits.get)
    workers = max(1, limits[reason])
    if (throttled or 0) >= 10 or any((stalls[key] or 0) >= value for key, value in STALL_THRESHOLDS.items()):
        workers, reason = max(1, workers // 2), "moderate-pressure"
    return dict(result, workers=workers, reason=reason, cap=cap, stable=stable)


def schedule_tasks(runner, workload, tasks, start, finish, *, exclusive=None, limit=None):
    """Run in queue order, rechecking the live budget as tasks finish.

    start(pool, task, budget) returns a Future or None for a cache hit. Both callbacks
    run on the caller thread, so they can update evidence without additional locks.
    """
    capacity = CAPS[workload] if limit is None else min(limit, CAPS[workload])
    require(capacity > 0, "Invalid task capacity")
    pending = deque(tasks)
    active = {}
    failure = None
    with ThreadPoolExecutor(max_workers=capacity) as pool:
        while pending or active:
            if pending and not failure:
                try:
                    runner.healthy()
                    with runner.guard_lock:
                        require(runner.guard.check(), runner.guard.reason)
                        budget = worker_budget(runner.guard, workload)
                    if budget["workers"] > capacity:
                        budget = dict(budget, workers=capacity, reason="task-limit")
                    while pending and len(active) < budget["workers"]:
                        if any(f.done() for f in active):
                            break
                        if active and exclusive and (exclusive(pending[0]) or any(map(exclusive, active.values()))):
                            break
                        task = pending.popleft()
                        future = start(pool, task, budget)
                        if future is not None:
                            active[future] = task
                except Exception as error:
                    failure = error
            if not active:
                break
            completed, _ = wait(active, return_when=FIRST_COMPLETED)
            for future in completed:
                task = active.pop(future)
                try:
                    finish(task, future)
                except Exception as error:
                    # Stop scheduling, but collect cleanup and valid receipts from in-flight peers.
                    failure = failure or error
    if failure:
        raise failure


def schedule_groups(runner, groups, start, finish, *, retry=False):
    # Reproduce previously failed cases without competing browser groups.
    schedule_tasks(
        runner, "browser", groups, start, finish, exclusive=lambda group: group.exclusive, limit=1 if retry else None
    )
