"""Size a Vitest run or a wave of independent, single-worker browser groups."""

import os
from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait

from linux_test_guard import LinuxTestGuard
from release_runtime import require

GIB = 1024**3
CAPS = {"vitest": 4, "browser": 3}


def _cpu_capacity(cgroup):
    # Affinity reflects the effective cpuset. Host load and CPU usage include our own workers.
    affinity = len(os.sched_getaffinity(0))
    quota, period = (cgroup / "cpu.max").read_text().split()
    if int(period) <= 0 or not affinity:
        raise ValueError("Invalid CPU capacity")
    return affinity if quota == "max" else min(affinity, int(quota) // int(period))


def _memory_stall(cgroup):
    # Per-cgroup PSI is optional even on cgroup v2.
    try:
        lines = (cgroup / "memory.pressure").read_text().splitlines()
    except FileNotFoundError:
        return None
    for line in lines:
        if line.startswith("some "):
            metrics = dict(field.split("=") for field in line.split()[1:])
            percent = float(metrics["avg10"])
            if 0 <= percent <= 100:
                return percent
    raise ValueError("Invalid memory pressure")


def worker_budget(guard, workload):
    """Call after the normal guard check. This scheduling hint never grants admission."""
    cap = CAPS[workload]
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
        # Keep LinuxTestGuard's running reserve free. Each slot budgets a 3 GiB heap plus overhead.
        available = max(0, ceiling - sample["memory_working_bytes"] - max(GIB, limit // 5))
        stall = _memory_stall(guard.cgroup)
        swap_growth = sample["swap_mib"] - guard.baseline_swap / 1024**2
        max_events = sample["events"]["max"] - guard.baseline_events["max"]
    except (AttributeError, KeyError, OSError, TypeError, ValueError):
        return dict(result, reason="telemetry-unavailable")
    result.update(
        cpu_cores=cores,
        cpu_throttled_pct=sample.get("cpu_throttled_pct"),
        available_bytes=available,
        memory_stall_pct=stall,
        swap_growth_mib=swap_growth,
        max_events=max_events,
    )
    if max_events > 0 or swap_growth > 64 or (stall is not None and stall >= 1):
        return dict(result, reason="memory-pressure")
    if (sample.get("cpu_throttled_pct") or 0) >= 25:
        return dict(result, reason="cpu-pressure")
    limits = {"cpu": cores // 2, "memory": available // (4 * GIB), "cap": cap}
    reason = min(limits, key=limits.get)
    return dict(result, workers=max(1, limits[reason]), reason=reason)


def schedule_groups(runner, groups, start, finish):
    """Only child process execution runs off-thread. The caller owns the reports and cache."""
    pending = deque(groups)
    active = {}
    failure = None
    with ThreadPoolExecutor(max_workers=CAPS["browser"]) as pool:
        while pending or active:
            if pending and not failure:
                runner.healthy()
                with runner.guard_lock:
                    require(runner.guard.check(), runner.guard.reason)
                    budget = worker_budget(runner.guard, "browser")
                while pending and len(active) < budget["workers"]:
                    if any(f.done() for f in active):
                        break
                    if active and (pending[0].exclusive or any(g.exclusive for g in active.values())):
                        break
                    group = pending.popleft()
                    try:
                        future = start(pool, group, budget)
                    except Exception as error:
                        failure = error
                        break
                    if future is not None:
                        active[future] = group
            if not active:
                break
            completed, _ = wait(active, return_when=FIRST_COMPLETED)
            for future in completed:
                group = active.pop(future)
                try:
                    finish(group, future)
                except Exception as error:
                    # Stop scheduling, but collect cleanup and valid receipts from in-flight peers.
                    failure = failure or error
    if failure:
        raise failure
