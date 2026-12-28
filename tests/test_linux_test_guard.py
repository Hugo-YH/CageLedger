import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from linux_test_guard import LinuxTestGuard


class LinuxTestGuardTests(unittest.TestCase):
    def test_cpu_and_io_window_uses_cgroup_deltas_and_optional_pressure(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for name, value in {
            "memory.max": str(8 * 1024**3),
            "memory.current": "0",
            "memory.stat": "inactive_file 0",
            "memory.swap.current": "0",
            "memory.events": "oom 0\noom_kill 0\nmax 0",
            "io.stat": "8:0 rbytes=100 wbytes=0",
            "cpu.stat": "usage_usec 100\nnr_periods 10\nnr_throttled 1",
            "cpu.pressure": "some avg10=2.0",
            "io.pressure": "some avg10=0.5\nfull avg10=0.1",
        }.items():
            (root / name).write_text(value)
        times = iter([0, 5, 10])
        guard = LinuxTestGuard(root / "logs", cgroup=root, monotonic=lambda: next(times))
        self.assertTrue(guard.check())
        self.assertIsNone(guard.sample["io_mib_per_second"])
        self.assertEqual(guard.sample["io_stall_pct"], 0.5)
        self.assertIsNone(guard.sample["memory_stall_pct"])
        (root / "io.stat").write_text(f"8:0 rbytes=100 wbytes={2 * 1024**2}\n8:1 rbytes={3 * 1024**2} wbytes=0")
        (root / "cpu.stat").write_text("usage_usec 10000100\nnr_periods 60\nnr_throttled 6")
        self.assertTrue(guard.check())
        self.assertEqual(guard.sample["io_mib_per_second"], 1)
        self.assertEqual(guard.sample["cpu_usage_cores"], 2)
        self.assertEqual(guard.sample["cpu_throttled_pct"], 10)
        (root / "cpu.stat").write_text("broken")
        (root / "io.pressure").write_text("some avg10=invalid")
        self.assertTrue(guard.check())
        self.assertTrue(guard.sample["pressure_unavailable"])
        self.assertIsNone(guard.sample["cpu_usage_cores"])
        self.assertIsNone(guard.sample["io_mib_per_second"])

    def test_memory_pressure_and_failure_latch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, value in {
                "memory.max": str(8 * 1024**3),
                "memory.current": "0",
                "memory.stat": "inactive_file 0\n",
                "memory.swap.current": "0",
                "memory.events": "oom 0\noom_kill 0\nmax 0\n",
            }.items():
                (root / name).write_text(value)
            guard = LinuxTestGuard(root / "logs", cgroup=root)
            self.assertTrue(guard.check(admission=True))
            (root / "memory.current").write_text(str(7 * 1024**3))
            self.assertFalse(guard.check())
            (root / "memory.current").write_text("0")
            self.assertFalse(guard.check())

    def test_missing_telemetry_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            guard = LinuxTestGuard(Path(directory) / "logs", cgroup=Path(directory))
            self.assertFalse(guard.check())

    def test_new_oom_event_blocks(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, value in {
                "memory.max": str(8 * 1024**3),
                "memory.current": "0",
                "memory.stat": "inactive_file 0\n",
                "memory.swap.current": "0",
                "memory.events": "oom 2\noom_kill 1\nmax 3\n",
            }.items():
                (root / name).write_text(value)
            guard = LinuxTestGuard(root / "logs", cgroup=root)
            self.assertTrue(guard.check())
            (root / "memory.events").write_text("oom 3\noom_kill 2\nmax 4\n")
            self.assertFalse(guard.check())

    def test_reclaimable_build_cache_is_not_an_oom(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, value in {
                "memory.max": str(8 * 1024**3),
                "memory.current": str(8 * 1024**3),
                "memory.stat": f"inactive_file {6 * 1024**3}\n",
                "memory.swap.current": "0",
                "memory.events": "oom 0\noom_kill 0\nmax 10\n",
            }.items():
                (root / name).write_text(value)
            guard = LinuxTestGuard(root / "logs", cgroup=root)
            self.assertTrue(guard.check(admission=True))
            (root / "memory.events").write_text("oom 0\noom_kill 0\nmax 11\n")
            self.assertTrue(guard.check())
            (root / "memory.stat").write_text("inactive_file 0\n")
            self.assertFalse(guard.check())
