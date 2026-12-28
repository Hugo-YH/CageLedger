import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import verification_cache as cache


class VerificationEvidenceTests(unittest.TestCase):
    def test_only_complete_matching_scope_and_unchanged_log_can_be_reused(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            log = root / "run.log"
            job = [sys.executable, "scripts/run_python_tests.py", "tests.domain"]
            log.write_text(
                '...\nRan 3 tests in 0.1s\n\nOK\nCAGELEDGER_UNIT ["tests.domain.a","tests.domain.b","tests.domain.c"]\n'
            )
            cleanup = root / "run-cleanup.json"
            original = json.dumps({"complete": True, "remaining": [], "leader": 12})
            cleanup.write_text(original)
            cache.remember(root / "cache", "input-v1", job, log)
            self.assertIsNotNone(cache.lookup(root / "cache", "input-v1", job))
            self.assertIsNone(cache.lookup(root / "cache", "input-v2", job))
            self.assertIsNone(cache.lookup(root / "cache", "input-v1", job + ["tests.other"]))
            cleanup.write_text(json.dumps({"complete": True, "remaining": [], "leader": 43}))
            self.assertIsNone(cache.lookup(root / "cache", "input-v1", job))
            cleanup.unlink()
            self.assertIsNone(cache.lookup(root / "cache", "input-v1", job))
            cleanup.write_text(original)
            self.assertIsNotNone(cache.lookup(root / "cache", "input-v1", job))
            log.write_text("interrupted or altered evidence")
            self.assertIsNone(cache.lookup(root / "cache", "input-v1", job))

    def test_zero_or_skipped_tests_do_not_produce_reusable_success(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            job = [sys.executable, "scripts/run_python_tests.py", "tests.domain"]
            log = root / "run.log"
            log.write_text("Ran 0 tests in 0s\nOK\n")
            with self.assertRaisesRegex(RuntimeError, "零个"):
                cache.remember(root / "cache", "zero", job, log)
            log.write_text("Ran 4 tests in 0s\nOK (skipped=2)\n")
            cache.remember(root / "cache", "skipped", job, log)
            self.assertIsNone(cache.lookup(root / "cache", "skipped", job))

    def test_source_or_runtime_changes_invalidate_but_commit_identity_is_not_an_input(self):
        repo = Path("/source")
        job = ["node", "node_modules/vitest/vitest.mjs", "run", "src/one.test.ts"]
        with (
            patch.object(cache, "source_fingerprint", return_value="content-a") as source,
            patch.object(cache, "command", return_value='{"version":"v22","path":"/node"}'),
            patch.object(cache, "digest", return_value="installed-a") as digest,
        ):
            first = cache.inputs(repo, job, {})
            self.assertEqual(cache.inputs(repo, job, {}), first)
            source.return_value = "content-b"
            self.assertNotEqual(cache.inputs(repo, job, {}), first)
            source.return_value = "content-a"
            digest.return_value = "installed-b"
            self.assertNotEqual(cache.inputs(repo, job, {}), first)

    def test_vitest_ignores_python_and_browser_entry_points_and_includes_shared_files(self):
        job = ["node", "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=1"]
        with tempfile.TemporaryDirectory() as temporary:
            repo = Path(temporary)
            subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
            for name in (
                "node",
                "node_modules/.package-lock.json",
                "tests/test_backend.py",
                "tests/fixtures/vite-data-boundary.mjs",
                "server.py",
                "server_app/config.py",
                "server_app/domains/example.py",
                "scripts/verify_local.py",
                "tests/e2e/flow.spec.ts",
                "tests/e2e/fixtures.ts",
                "src/setup.ts",
                "tests/fixtures/shared.json",
                "server_app/resource.json",
                "vite.config.ts",
                "package-lock.json",
                "src/ui.test.ts",
            ):
                p = repo / name
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("initial")
            with (
                patch.object(cache, "command", return_value=json.dumps({"path": str(repo / "node")})),
                patch.object(cache, "metadata", return_value="installed"),
            ):

                def key():
                    return cache.inputs(repo, job, {})

                def browser():
                    return cache.inputs(repo, [], {}, category="browser")

                first = key()
                for name in (
                    "server.py",
                    "server_app/config.py",
                    "server_app/domains/example.py",
                    "tests/test_backend.py",
                    "tests/test_new.py",
                    "tests/e2e/flow.spec.ts",
                    "tests/fixtures/vite-data-boundary.mjs",
                ):
                    previous = cache.source_fingerprint(repo)
                    shared = browser()
                    (repo / name).write_text("backend-only")
                    self.assertEqual(key(), first)
                    # The real API must invalidate every browser group. Standalone
                    # Python tests do not run in the HTTP server or browser.
                    if name.startswith("server"):
                        self.assertNotEqual(browser(), shared)
                    else:
                        self.assertEqual(browser(), shared)
                    self.assertNotEqual(cache.source_fingerprint(repo), previous)
                for name in (
                    "src/setup.ts",
                    "tests/fixtures/shared.json",
                    "server_app/resource.json",
                    "scripts/verify_local.py",
                    "tests/e2e/fixtures.ts",
                    "vite.config.ts",
                    "package-lock.json",
                    "src/ui.test.ts",
                    "tests/fixtures/other.mjs",
                ):
                    with self.subTest(name=name):
                        path = repo / name
                        shared = browser()
                        path.write_text("modified")
                        self.assertNotEqual(key(), first)
                        self.assertNotEqual(browser(), shared)
                        if name.endswith("other.mjs"):
                            path.unlink()
                        else:
                            path.write_text("initial")
                        self.assertEqual(key(), first)

    def test_only_whole_frontend_results_can_seed_cache(self):
        command = ["node", "node_modules/vitest/vitest.mjs", "run"]
        with tempfile.TemporaryDirectory() as temporary:
            log = Path(temporary) / "vitest.log"
            for incomplete in ("Tests 1 passed (2)", "Tests 1 passed | 3 skipped (4)", "Tests 1 passed | 1 todo (2)"):
                log.write_text(incomplete)
                self.assertFalse(cache.test_evidence(command, log))
            for invalid in ("Tests 0 passed (0)", "no results", "Ran 3 tests in 1s\nOK"):
                log.write_text(invalid)
                with self.assertRaisesRegex(RuntimeError, "Vitest"):
                    cache.test_evidence(command, log)
            log.write_text(" Tests  12 passed (12)\n")
            self.assertTrue(cache.test_evidence(command, log))

    def test_import_cache_files_do_not_invalidate_installed_dependency_signature(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "library.py").write_text("version = 1\n")
            first = cache.metadata(root)
            (root / "__pycache__").mkdir()
            (root / "__pycache__/library.pyc").write_bytes(b"generated bytecode")
            self.assertEqual(cache.metadata(root), first)
            (root / "library.py").write_text("version = 2\n")
            self.assertNotEqual(cache.metadata(root), first)
