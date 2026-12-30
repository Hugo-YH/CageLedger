import sys
import tempfile
import threading
import unittest
from concurrent.futures import Future
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from linux_test_guard import LinuxTestGuard
from release_host_guard import HostGuard
from verification_parallel import CAPS, COLD_CAPS, schedule_tasks, worker_budget
from verification_timing import balanced_shards, load_timings, ordered, save_timings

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

    def test_browser_recovers_after_a_minute_without_requiring_optional_psi(self):
        self.guard.admitted = True
        for now, periods, throttled, workers in [(1, 100, 0, 2), (6, 150, 20, 1), (11, 200, 20, 1), (66, 750, 20, 2)]:
            self.write({"cpu.stat": f"nr_periods {periods}\nnr_throttled {throttled}"})
            with patch.object(self.guard, "monotonic", return_value=now):
                self.assertTrue(self.guard.check())
            plan = worker_budget(self.guard, "browser")
            self.assertEqual(plan["workers"], workers)
            if now == 11:
                self.assertEqual(plan["reason"], "browser-recovery")
                self.assertEqual(worker_budget(self.guard, "vitest")["workers"], 2)

    def test_native_host_stays_serial_and_guard_failures_remain_latched(self):
        host = HostGuard(self.root / "mac")
        for kind in CAPS:
            self.assertEqual(worker_budget(host, kind)["workers"], 1)
        self.affinity.assert_not_called()
        self.write({"memory.events": "max 2\noom 1\noom_kill 1"})
        self.assertFalse(self.guard.check())
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 1)
        self.assertEqual(self.guard.reason, "cgroup OOM event")

    def test_larger_linux_requires_measured_quiet_capacity_before_expanding(self):
        self.affinity.return_value = set(range(32))
        self.write(
            {
                "cpu.max": "max 100000",
                "memory.max": 128 * GIB,
                "io.stat": "8:0 rbytes=1 wbytes=2",
                **{f"{name}.pressure": "some avg10=0.00" for name in ("cpu", "memory", "io")},
            }
        )
        self.guard.admitted = True
        for offset in (0, 5, 15):
            self.write({"cpu.stat": f"nr_periods {100 + offset}\nnr_throttled 0\nusage_usec {20_000_000 * offset}"})
            with patch.object(self.guard, "monotonic", return_value=offset):
                self.assertTrue(self.guard.check())
            expected = CAPS if offset == 15 else COLD_CAPS
            self.assertEqual({kind: worker_budget(self.guard, kind)["workers"] for kind in CAPS}, expected)
        self.assertEqual(self.guard.sample["cpu_usage_cores"], 20)
        self.write({"io.pressure": "some avg10=3.00"})
        self.assertEqual(worker_budget(self.guard, "vitest")["workers"], 2)
        self.write({"io.pressure": "some avg10=10.00"})
        self.assertEqual(worker_budget(self.guard, "python")["reason"], "io-pressure")
        self.write({"io.pressure": "some avg10=0.00", "cpu.pressure": "some avg10=40.00"})
        self.assertEqual(worker_budget(self.guard, "quality")["reason"], "cpu-pressure")
        self.write({"cpu.pressure": "some avg10=NaN"})
        self.assertEqual(worker_budget(self.guard, "browser")["workers"], 1)

    def test_focused_work_can_scale_after_observation_without_granting_a_browser_permit(self):
        self.affinity.return_value = set(range(32))
        self.write(
            {
                "cpu.max": "max 100000",
                "memory.max": 128 * GIB,
                "io.stat": "8:0 rbytes=1 wbytes=2",
                **{f"{name}.pressure": "some avg10=0.00" for name in ("cpu", "memory", "io")},
            }
        )
        for offset in [*range(0, 66, 5), 76]:
            self.write({"cpu.stat": f"nr_periods {100 + offset}\nnr_throttled 0\nusage_usec {10_000_000 * offset}"})
            with patch.object(self.guard, "monotonic", return_value=offset):
                self.assertTrue(self.guard.check())
            for kind in CAPS:
                expected = CAPS if offset == 65 and kind in {"python", "vitest", "quality"} else COLD_CAPS
                self.assertEqual(worker_budget(self.guard, kind)["workers"], expected[kind])
            self.assertFalse(self.guard.admitted)

    def test_worker_budget_is_per_workload_and_respects_the_effective_quota(self):
        self.assertEqual(
            {name: worker_budget(self.guard, name)["workers"] for name in CAPS},
            {"vitest": 2, "python": 2, "browser": 2, "quality": 2, "build": 1},
        )
        self.write({"cpu.max": "100000 100000"})
        self.assertTrue(all(worker_budget(self.guard, name)["workers"] == 1 for name in CAPS))


class SchedulingTests(unittest.TestCase):
    def test_cached_and_exclusive_tasks_keep_the_budget_and_primary_thread_callbacks(self):
        runner = Mock(guard_lock=threading.Lock())
        runner.guard.check.return_value = True
        events = []

        def start(pool, task, budget):
            self.assertIs(threading.current_thread(), threading.main_thread())
            events.append(("start", task, budget["workers"]))
            if task == "hit":
                return None
            return pool.submit(str, task)

        def finish(task, future):
            self.assertIs(threading.current_thread(), threading.main_thread())
            events.append(("done", future.result()))

        with patch("verification_parallel.worker_budget", return_value={"workers": 6}):
            schedule_tasks(
                runner,
                "quality",
                ["hit", "single", "rest"],
                start,
                finish,
                limit=2,
                exclusive=lambda task: task == "single",
            )
        self.assertEqual(
            events,
            [
                ("start", "hit", 2),
                ("start", "single", 2),
                ("done", "single"),
                ("start", "rest", 2),
                ("done", "rest"),
            ],
        )

    def test_guard_failure_drains_an_active_peer_without_dispatching_more(self):
        runner = Mock(guard_lock=threading.Lock())
        runner.guard.reason = "pressure"
        runner.guard.check.side_effect = [True, False]
        peers = []
        finished = []

        def start(pool, task, budget):
            future = Future()
            peers.append(future)
            if task == 2:
                future.set_result(None)
            return future

        def finish(task, future):
            future.result()
            finished.append(task)
            if task == 2:
                peers[0].set_result(None)

        with (
            patch("verification_parallel.worker_budget", return_value={"workers": 2}),
            self.assertRaisesRegex(RuntimeError, "pressure"),
        ):
            schedule_tasks(runner, "python", [1, 2, 3], start, finish)
        self.assertEqual(finished, [2, 1])

    def test_timing_medians_balance_work_and_ignore_untrusted_files(self):
        path = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve() / "times.json"
        for value in (20, 12, 10, 500, 9, 11):
            save_timings(path, {"a": value, "b": 8, "c": 6, "d": 4, "x": -1, "bad": float("nan")})
        weights = load_timings(path)
        self.assertEqual(weights, {"a": 11, "b": 8, "c": 6, "d": 4})
        self.assertEqual(ordered("dbca", weights), list("abcd"))
        self.assertEqual(balanced_shards("dbca", 2, weights), [["a", "d"], ["b", "c"]])
        self.assertEqual(balanced_shards("abc", 8, {}), [["a"], ["b"], ["c"]])
        self.assertEqual(ordered("dac", {"a": 20, "c": 2}), list("adc"))
        redirect = path.with_name("link")
        redirect.symlink_to(path)
        self.assertFalse(load_timings(redirect))
        save_timings(redirect, {"a": 1})
        self.assertEqual(load_timings(path), weights)
        path.write_text("{")
        self.assertFalse(load_timings(path))
