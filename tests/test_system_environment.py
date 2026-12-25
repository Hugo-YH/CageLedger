import http.cookiejar
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

from server_app.domains.administration.system import (
    parse_proc_cpuinfo,
    parse_proc_meminfo,
    system_environment,
)
from server_app.performance import _STAGE_NAMES, record_stage

ROOT = Path(__file__).resolve().parent.parent


class SystemEnvironmentParsingTests(unittest.TestCase):
    def test_administrator_stage_labels_match_the_fixed_server_buckets(self):
        labels = json.loads(
            (ROOT / "src/react/features/settings/performanceStageLabels.json").read_text(encoding="utf-8")
        )
        self.assertEqual(set(labels), _STAGE_NAMES)
        self.assertEqual(len(set(labels.values())), len(labels))
        self.assertTrue(all(label.strip() for label in labels.values()))

    def test_parse_proc_cpuinfo_extracts_first_model_name(self):
        text = "\n".join(
            [
                "processor : 0",
                "model name : Intel(R) Core(TM) i9-14900K",
                "",
                "processor : 1",
                "model name : Intel(R) Core(TM) i9-14900K",
            ]
        )
        self.assertEqual(parse_proc_cpuinfo(text), "Intel(R) Core(TM) i9-14900K")

    def test_parse_proc_cpuinfo_missing_model(self):
        self.assertEqual(parse_proc_cpuinfo("processor : 0\n"), "")

    def test_parse_proc_meminfo_converts_kib_to_bytes(self):
        text = "MemTotal:       16777216 kB\nMemFree:         8000000 kB\n"
        self.assertEqual(parse_proc_meminfo(text), 16777216 * 1024)

    def test_parse_proc_meminfo_missing_total(self):
        self.assertEqual(parse_proc_meminfo("MemFree: 1000 kB\n"), 0)

    def test_system_environment_shape(self):
        with patch("server_app.performance._STAGES", {}):
            record_stage("payload.decode", 2.5, rows=3, size_bytes=4)
            record_stage("quantity_read.locks", 3.2)
            record_stage("unknown.private", 4000)
            payload = system_environment()
        self.assertEqual(set(payload["performance"]["stages"]), {"payload.decode", "quantity_read.locks"})
        self.assertEqual(
            set(payload),
            {"cpu", "memory", "system", "python", "database", "performance"},
        )
        self.assertEqual(set(payload["cpu"]), {"model", "architecture", "cores", "load"})
        self.assertGreaterEqual(payload["cpu"]["cores"], 1)
        self.assertEqual(len(payload["cpu"]["load"]), 3)
        self.assertEqual(set(payload["memory"]), {"totalBytes"})
        self.assertEqual(
            set(payload["system"]),
            {"platform", "release", "version", "hostname", "container"},
        )
        self.assertEqual(
            set(payload["python"]),
            {"version", "implementation", "compiler", "executable", "bits64"},
        )
        self.assertTrue(payload["python"]["version"])
        self.assertIsInstance(payload["python"]["bits64"], bool)
        self.assertEqual(set(payload["database"]), {"ok", "journalMode", "sizeBytes", "tables", "path"})
        self.assertIsInstance(payload["database"]["ok"], bool)
        self.assertEqual(
            set(payload["performance"]),
            {"uptimeSeconds", "requests", "cache", "database", "pdf", "thresholds", "stages", "documentWork"},
        )
        self.assertEqual(set(payload["performance"]["thresholds"]), {"slowRequestMs", "slowDatabaseMs"})
        self.assertEqual(set(payload["performance"]["pdf"]), {"cache", "jobs", "renders", "renderer"})
        assert_shared_performance_shape(self, payload["performance"])
        self.assertEqual(
            payload["performance"]["stages"]["payload.decode"],
            {"operations": 1, "rows": 3, "bytes": 4, "sampleCount": 1, "p50Ms": 2.5, "p95Ms": 2.5, "maxMs": 2.5},
        )


class SystemEnvironmentApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory(prefix="cageledger-env-")
        cls.port = available_port()
        env = {
            **os.environ,
            "CAGELEDGER_HOST": "127.0.0.1",
            "CAGELEDGER_PORT": str(cls.port),
            "CAGELEDGER_DB": str(Path(cls.temp_dir.name) / "cageledger.sqlite"),
            "CAGELEDGER_IACUC_INDEX": str(Path(cls.temp_dir.name) / "iacuc-index.json"),
            "CAGELEDGER_DEV_ASSETS": "1",
        }
        cls.server = subprocess.Popen(
            [sys.executable, "server.py"],
            cwd=ROOT,
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
        )
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        wait_for_server(cls.server, cls.base_url)
        cls.admin_opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    @classmethod
    def tearDownClass(cls):
        cls.server.terminate()
        try:
            cls.server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.server.kill()
            cls.server.wait(timeout=5)
        cls.server.stderr.close()
        cls.temp_dir.cleanup()

    def test_environment_requires_login(self):
        with self.assertRaises(urllib.error.HTTPError) as context:
            request_json(self.base_url, "/api/system/environment")
        self.assertEqual(context.exception.code, 401)

    def test_admin_reads_environment(self):
        request_json(
            self.base_url,
            "/api/auth/login",
            method="POST",
            body={"username": "admin", "password": "admin123"},
            opener=self.admin_opener,
        )
        status, payload, _ = request_json(self.base_url, "/api/system/environment", opener=self.admin_opener)
        self.assertEqual(status, 200)
        self.assertEqual(
            set(payload),
            {"cpu", "memory", "system", "python", "database", "performance"},
        )
        self.assertEqual(set(payload["cpu"]), {"model", "architecture", "cores", "load"})
        self.assertEqual(len(payload["cpu"]["load"]), 3)
        self.assertEqual(set(payload["memory"]), {"totalBytes"})
        self.assertEqual(
            set(payload["system"]),
            {"platform", "release", "version", "hostname", "container"},
        )
        self.assertEqual(
            set(payload["python"]),
            {"version", "implementation", "compiler", "executable", "bits64"},
        )
        self.assertEqual(set(payload["database"]), {"ok", "journalMode", "sizeBytes", "tables", "path"})
        self.assertTrue(payload["database"]["ok"])
        self.assertTrue(payload["database"]["journalMode"])
        self.assertGreaterEqual(payload["database"]["tables"], 0)
        self.assertIsNotNone(payload["database"]["sizeBytes"])
        self.assertGreaterEqual(payload["performance"]["requests"]["total"], 1)
        self.assertGreaterEqual(payload["performance"]["database"]["operations"], 1)
        assert_shared_performance_shape(self, payload["performance"])

    def test_room_admin_is_rejected(self):
        request_json(
            self.base_url,
            "/api/auth/login",
            method="POST",
            body={"username": "admin", "password": "admin123"},
            opener=self.admin_opener,
        )
        request_json(
            self.base_url,
            "/api/users",
            method="POST",
            body={
                "username": "env-room-admin",
                "password": "room123",
                "displayName": "环境测试员",
                "role": "room_admin",
                "roomIds": [],
            },
            opener=self.admin_opener,
        )
        room_opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        request_json(
            self.base_url,
            "/api/auth/login",
            method="POST",
            body={"username": "env-room-admin", "password": "room123"},
            opener=room_opener,
        )
        with self.assertRaises(urllib.error.HTTPError) as context:
            request_json(self.base_url, "/api/system/environment", opener=room_opener)
        self.assertEqual(context.exception.code, 403)
        self.assertEqual(json.load(context.exception), {"error": "需要管理员权限"})

    def test_admin_reads_durable_performance_history(self):
        request_json(
            self.base_url,
            "/api/auth/login",
            method="POST",
            body={"username": "admin", "password": "admin123"},
            opener=self.admin_opener,
        )
        status, payload, _ = request_json(
            self.base_url,
            "/api/system/performance-history?hours=24",
            opener=self.admin_opener,
        )
        self.assertEqual(status, 200)
        self.assertEqual(set(payload), {"items", "intervalSeconds", "retentionDays"})
        self.assertGreaterEqual(len(payload["items"]), 1)
        self.assertEqual(
            set(payload["items"][-1]),
            {
                "observedAt",
                "intervalSeconds",
                "appVersion",
                "processStartedAt",
                "requestCount",
                "slowRequestCount",
                "requestP95Ms",
                "databaseOperationCount",
                "databaseLockErrorCount",
                "databaseP95Ms",
                "cacheHitRate",
                "pdfActiveJobs",
                "databaseSizeBytes",
                "stages",
                "documentWork",
            },
        )
        assert_shared_performance_shape(self, payload["items"][-1])


def assert_shared_performance_shape(case, payload):
    budget = payload["documentWork"]
    case.assertEqual(set(budget), {"capacity", "active", "waiting", "rejected"})
    for value in budget.values():
        case.assertIsInstance(value, int)
        case.assertGreaterEqual(value, 0)
    case.assertGreaterEqual(budget["capacity"], 1)
    case.assertLessEqual(budget["active"], budget["capacity"])

    stages = payload["stages"]
    case.assertIsInstance(stages, dict)
    case.assertLessEqual(set(stages), _STAGE_NAMES)
    for metrics in stages.values():
        case.assertEqual(set(metrics), {"operations", "rows", "bytes", "sampleCount", "p50Ms", "p95Ms", "maxMs"})
        for key in ("operations", "rows", "bytes", "sampleCount"):
            case.assertIsInstance(metrics[key], int)
            case.assertGreaterEqual(metrics[key], 0)
        case.assertLessEqual(metrics["sampleCount"], 512)
        case.assertLessEqual(metrics["sampleCount"], metrics["operations"])
        latencies = [metrics[key] for key in ("p50Ms", "p95Ms", "maxMs")]
        if metrics["sampleCount"]:
            for latency in latencies:
                case.assertIsInstance(latency, (int, float))
                case.assertGreaterEqual(latency, 0)
            case.assertEqual(latencies, sorted(latencies))
        else:
            case.assertEqual(latencies, [None, None, None])


def available_port():
    with socket.socket() as candidate:
        candidate.bind(("127.0.0.1", 0))
        return candidate.getsockname()[1]


def wait_for_server(process, base_url):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if process.poll() is not None:
            details = process.stderr.read() if process.stderr else ""
            raise RuntimeError(f"CageLedger test server exited early: {details}")
        try:
            request_json(base_url, "/api/health")
            return
        except (OSError, urllib.error.URLError):
            time.sleep(0.1)
    raise RuntimeError("CageLedger test server did not become ready")


def request_json(base_url, path, method="GET", body=None, opener=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = urllib.request.Request(
        f"{base_url}{path}",
        data=data,
        method=method,
        headers={"Content-Type": "application/json"} if data is not None else {},
    )
    open_request = opener.open if opener else urllib.request.urlopen
    response = open_request(request, timeout=5)
    with response:
        return response.status, json.load(response), response.headers


if __name__ == "__main__":
    unittest.main()
