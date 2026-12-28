import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from linux_test_guard import LinuxTestGuard
from release_host_guard import HostGuard
from verification_parallel import worker_budget

GIB = 1024**3


class WorkerBudgetTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.affinity = self.enterContext(patch("os.sched_getaffinity", create=True, return_value=set(range(5))))
        self.write(
            {
                "cpu.max": "400000 100000",
                "memory.max": 16 * GIB,
                "memory.high": "max",
                "memory.current": 10 * GIB,
                "memory.stat": f"inactive_file {7 * GIB}",
                "memory.swap.current": 0,
                "memory.events": "max 2\noom 0\noom_kill 0",
            }
        )
        self.guard = LinuxTestGuard(self.root / "logs", cgroup=self.root)
        self.assertTrue(self.guard.check(admission=True))

    def write(self, metrics):
        for key, value in metrics.items():
            (self.root / key).write_text(str(value))

    def test_cloud_quota_with_reclaimable_cache_and_no_psi(self):
        for kind in ("vitest", "browser"):
            plan = worker_budget(self.guard, kind)
            self.assertEqual(plan["cpu_cores"], 4)
            self.assertEqual(plan["workers"], 2)
            self.assertIsNone(plan["memory_stall_pct"])

    def test_affinity_fractional_quotas_and_per_workload_caps(self):
        self.write({"cpu.max": "max 100000", "memory.max": 64 * GIB})
        self.assertTrue(self.guard.check())
        self.affinity.return_value = {0, 2}
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 1)
        self.affinity.return_value = set(range(64))
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 3)
        self.assertEqual(worker_budget(self.guard, "vitest")["workers"], 4)
        self.write({"cpu.max": "399999 100000"})
        self.assertEqual(worker_budget(self.guard, "vitest")["workers"], 1)

    def test_reserves_running_headroom_and_respects_memory_high(self):
        self.write({"memory.high": 12 * GIB})
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 1)
        self.write({"memory.high": "max", "memory.stat": "inactive_file 0"})
        self.assertTrue(self.guard.check(admission=True))
        self.assertEqual(worker_budget(self.guard, "vitest")["workers"], 1)

    def test_pressure_reduces_new_waves_before_a_guard_stop(self):
        self.write({"memory.pressure": "some avg10=1.00 avg60=0.10 avg300=0.02 total=1000"})
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 1)
        self.write({"memory.pressure": "some avg10=0.00"})
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 2)
        self.write({"memory.swap.current": 80 * 1024**2})
        self.assertTrue(self.guard.check())
        self.assertEqual(worker_budget(self.guard, "vitest")["workers"], 1)
        self.write({"memory.swap.current": 0, "memory.events": "max 3\noom 0\noom_kill 0"})
        self.assertTrue(self.guard.check())
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 1)

    def test_no_boost_on_missing_or_invalid_capacity(self):
        for quota in ("max 0", "not-a-quota", "400000 0"):
            self.write({"cpu.max": quota})
            self.assertEqual(worker_budget(self.guard, "vitest")["workers"], 1)
        (self.root / "cpu.max").unlink()
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 1)

    def test_recent_cpu_throttling_reduces_concurrency_until_it_clears(self):
        for offset, periods, throttled, workers in (
            (1, 100, 30, 2),
            (6, 150, 45, 1),
            (7, 160, 45, 1),
            (11, 200, 45, 2),
        ):
            self.write({"cpu.stat": f"nr_periods {periods}\nnr_throttled {throttled}"})
            with patch.object(self.guard, "monotonic", return_value=offset):
                self.assertTrue(self.guard.check())
            self.assertEqual(worker_budget(self.guard, "browser")["workers"], workers)

    def test_native_host_stays_serial_and_guard_failures_remain_latched(self):
        host = HostGuard(self.root / "mac")
        self.assertEqual(worker_budget(host, "vitest")["workers"], 1)
        self.assertEqual(worker_budget(host, "browser")["workers"], 1)
        self.affinity.assert_not_called()
        self.write({"memory.events": "max 2\noom 1\noom_kill 1"})
        self.assertFalse(self.guard.check())
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 1)
        self.assertEqual(self.guard.reason, "cgroup OOM event")
