"""Linux cgroup-v2 resource guard for managed development verification."""

import json
from datetime import UTC, datetime
from pathlib import Path

from release_host_guard import HostGuard

STALL_THRESHOLDS = {"cpu_stall_pct": 15, "io_stall_pct": 3, "memory_stall_pct": 0.25}


def quiet(stalls):
    return all(stalls.get(key) is not None and stalls[key] < threshold for key, threshold in STALL_THRESHOLDS.items())


def pressure(cgroup):
    """Read the last ten seconds of cgroup stalls. PSI is optional on Linux."""
    result = {}
    for resource in ("cpu", "memory", "io"):
        try:
            lines = (cgroup / f"{resource}.pressure").read_text().splitlines()
        except FileNotFoundError:
            value = None
        else:
            some = next((line for line in lines if line.startswith("some ")), "")
            value = float(dict(field.split("=") for field in some.split()[1:])["avg10"])
            if not 0 <= value <= 100:
                raise ValueError("Invalid cgroup pressure")
        result[f"{resource}_stall_pct"] = value
    return result


def io_bytes(cgroup):
    try:
        devices = (cgroup / "io.stat").read_text().splitlines()
        counters = [dict(field.split("=") for field in line.split()[1:]) for line in devices]
        return sum(int(row["rbytes"]) + int(row["wbytes"]) for row in counters)
    except (OSError, ValueError, KeyError):
        return None


class LinuxTestGuard(HostGuard):
    """Keep the existing heartbeat, latched failure and evidence contract."""

    def __init__(self, output, *, cgroup=Path("/sys/fs/cgroup"), **kwargs):
        super().__init__(output, **kwargs)
        self.cgroup = Path(cgroup)
        self.baseline_events = None
        self.baseline_swap = None
        self.cpu_window = None
        self.throttled_pct = None
        self.last_cpu_pressure = None
        self.cpu_usage = None
        self.io_rate = None
        self.quiet_since = None

    def _cpu_pressure(self, now):
        """CPU and I/O rates include our own workers. Only actual stalls constrain dispatch."""
        try:
            stats = dict(line.split() for line in (self.cgroup / "cpu.stat").read_text().splitlines())
            periods, throttled = int(stats["nr_periods"]), int(stats["nr_throttled"])
            usage = int(stats["usage_usec"]) if "usage_usec" in stats else None
            if not 0 <= throttled <= periods or (usage is not None and usage < 0):
                raise ValueError("Invalid CPU counters")
        except (OSError, ValueError, KeyError):
            self.cpu_window = None
            self.throttled_pct = self.cpu_usage = self.io_rate = None
            return None
        if self.cpu_window is None:
            self.cpu_window = (now, periods, throttled, usage, io_bytes(self.cgroup))
            return None
        start, previous, blocked, previous_usage, previous_bytes = self.cpu_window
        if now - start >= 5:
            current = io_bytes(self.cgroup)
            self.cpu_window = (now, periods, throttled, usage, current)
            self.throttled_pct = self.cpu_usage = None
            if 0 <= throttled - blocked <= periods - previous:
                self.throttled_pct = 100 * (throttled - blocked) / max(1, periods - previous)
            if usage is not None and previous_usage is not None and usage >= previous_usage:
                self.cpu_usage = (usage - previous_usage) / (now - start) / 1_000_000
            self.io_rate = None
            if previous_bytes is not None and current is not None and current >= previous_bytes:
                self.io_rate = (current - previous_bytes) / (now - start) / 1024**2
        return self.throttled_pct

    def check(self, admission=False):
        if self.reason:
            return False
        try:
            now = self.monotonic()
            if self.last_check is not None and now - self.last_check > 90:
                raise RuntimeError("host telemetry heartbeat expired")
            limit = int((self.cgroup / "memory.max").read_text().strip())
            used = int((self.cgroup / "memory.current").read_text().strip())
            statistics = dict(line.split() for line in (self.cgroup / "memory.stat").read_text().splitlines())
            inactive_file = int(statistics["inactive_file"])
            swap = int((self.cgroup / "memory.swap.current").read_text().strip())
            events = dict(line.split() for line in (self.cgroup / "memory.events").read_text().splitlines())
            events = {key: int(events[key]) for key in ("oom", "oom_kill", "max")}
            if limit <= 0 or min(used, inactive_file, swap) < 0 or any(value < 0 for value in events.values()):
                raise ValueError("Invalid cgroup metrics")
            # Like Docker's working-set metric, exclude reclaimable inactive file cache.
            # Image builds populate this cache without consuming application working memory.
            working = max(0, used - inactive_file)
            free = max(0, limit - working)
            if self.baseline_events is None:
                self.baseline_events = events
                self.baseline_swap = swap
            if any(events[key] > self.baseline_events[key] for key in ("oom", "oom_kill")):
                self.reason = "cgroup OOM event"
            elif free < max(1024**3, limit * (0.35 if admission else 0.20)):
                self.reason = "cgroup memory headroom insufficient"
            elif swap - self.baseline_swap > 512 * 1024**2:
                self.reason = "cgroup swap growth exceeded 512 MiB"
            # Focused work starts with a single admission check. It may earn
            # a higher dispatch budget over time, never a host permit. Require
            # continuous admission-level headroom and at most 64 MiB swap range.
            broken_window = not self.admitted and (
                self.last_check is None
                or not 0 <= now - self.last_check <= 10
                or free < max(1024**3, limit * 0.35)
                or abs(swap - self.baseline_swap) > 32 * 1024**2
            )
            self.last_check = now
            try:
                stalls = pressure(self.cgroup)
            except (OSError, KeyError, ValueError):
                stalls = {"pressure_unavailable": True}
            throttled = self._cpu_pressure(now)
            if (throttled or 0) >= 25 or (stalls.get("cpu_stall_pct") or 0) >= 40:
                self.last_cpu_pressure = now
            if (
                broken_window
                or throttled is None
                or throttled >= 10
                or self.cpu_usage is None
                or self.io_rate is None
                or not quiet(stalls)
            ):
                self.quiet_since = None
            elif self.quiet_since is None:
                self.quiet_since = now
            self.sample = {
                "at": datetime.now(UTC).isoformat(),
                "memory_limit_bytes": limit,
                "memory_used_bytes": used,
                "memory_working_bytes": working,
                "cpu_throttled_pct": throttled,
                "seconds_since_cpu_pressure": now - self.last_cpu_pressure
                if self.last_cpu_pressure is not None
                else None,
                "quiet_seconds": now - self.quiet_since if self.quiet_since is not None else 0,
                "cpu_usage_cores": self.cpu_usage,
                "io_mib_per_second": self.io_rate,
                **stalls,
                "inactive_file_bytes": inactive_file,
                "swap_mib": swap / 1024**2,
                "events": events,
                "blocked": self.reason,
            }
            with (self.output / "host-processes.jsonl").open("a") as stream:
                stream.write(json.dumps(self.sample) + "\n")
        except RuntimeError as error:
            self.reason = str(error)
        except Exception:
            self.reason = "Linux cgroup-v2 telemetry unavailable"
        self._write_permit(self.admitted and not self.reason, self.reason)
        return not self.reason
