"""Safety and precision boundaries of the default verification commands."""

import argparse
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import verification_cache as cache
import verification_cloud as cloud
import verification_jobs as jobs
import verification_preview as preview
import verification_release as release
import verify_local as verify
from verification_baseline import daily_base
from verification_inputs import JobInputs
from verification_results import vitest_counts
from verification_units import python_methods


def options(mode, *targets, full=False):
    return argparse.Namespace(
        mode=mode, targets=list(targets), grep=None, with_firefox=False, full=full, daily=False, base=None
    )


class EntryTests(unittest.TestCase):
    def test_no_implicit_all_or_preview_for_ambiguous_scope(self):
        blocked = {"scope": "blocked", "reasons": ["unmapped"], "changed": ["x"]}
        with (
            patch.object(verify, "daily_base", return_value="start"),
            patch.object(verify, "release_plan", return_value=blocked),
        ):
            for mode in ("all-unit", "all-python", "check", "quality", "browser", "e2e", "compat", "affected"):
                with self.subTest(mode=mode):
                    plan, commands, engines, *_ = verify.selection(options(mode))
                    self.assertIs(plan, blocked)
                    self.assertEqual((commands, engines), ([], ()))
            with patch.object(sys, "argv", ["verify", "affected"]), patch.object(verify, "host_task_lock") as lock:
                with self.assertRaisesRegex(RuntimeError, "unmapped"):
                    verify.main()
                lock.assert_not_called()
        for mode, args in (("full", []), ("python", ["tests"]), ("unit", ["src"]), ("e2e", [".*"]), ("related", ["."])):
            with self.subTest(mode=mode), self.assertRaises(RuntimeError):
                verify.selection(options(mode, *args))

    def test_browser_aliases_are_bound_to_explicit_files_and_locations(self):
        for mode in ("browser", "e2e", "compat"):
            _, _, engines, files, compat, sites = verify.selection(options(mode, "demo.spec.ts:5:1"))
            self.assertIn("tests/e2e/demo.spec.ts", files)
            self.assertEqual(sites[files[0]], [{"line": 5, "column": 1}])
            self.assertTrue(engines)
            if mode == "compat":
                self.assertEqual(compat, files)

    def test_task_base_and_history_repair_are_scoped(self):
        with patch.dict("os.environ", {"CAGELEDGER_TASK_BASE": "branch-start"}):
            self.assertEqual(daily_base(None), "branch-start")
            self.assertEqual(daily_base(None, "override"), "override")
        with (
            patch.object(cloud, "baseline", return_value=(None, None)),
            patch.object(cloud, "git", side_effect=["gitea\n", "true\n"]),
            patch.object(cloud.subprocess, "run") as run,
        ):
            cloud.repair(Path("/repo"))
            self.assertEqual(
                run.call_args.args[0][2:], ["fetch", "--tags", "--no-recurse-submodules", "--unshallow", "gitea"]
            )
        with (
            patch.object(cloud, "baseline", return_value=("v1.0.0", "commit")),
            patch.object(cloud.subprocess, "run") as run,
        ):
            cloud.repair(Path("/repo"))
            run.assert_not_called()

    def test_linting_the_runner_is_not_running_tests(self):
        raw = [
            ["python", "-m", "ruff", "check", "--", "scripts/run_python_tests.py"],
            ["node_modules/.bin/eslint", "--", "scripts/verification_vitest.mjs"],
        ]
        self.assertEqual(list(jobs.split_jobs(raw)), raw)
        self.assertEqual([cache.kind(cmd) for cmd in raw], ["static", "static"])
        split = list(
            jobs.split_jobs(
                verify.commands(
                    "python", ["tests.test_api_inventory", "tests.test_money_fields", "tests.test_release_pipeline"]
                )
            )
        )
        self.assertEqual(len(split), 3)
        self.assertEqual([jobs.exclusive(job) for job in split], [False, False, True])
        self.assertTrue(jobs.exclusive(verify.commands("python", ["tests.test_unknown"])[0]))

    def test_python_narrowing_respects_setup_inheritance_and_consumers(self):
        path = "tests/test_case.py"
        before = "class A(unittest.TestCase):\n def test_one(self): pass\n def test_two(self): pass"
        after = before.replace("pass", "self.assertTrue(True)", 1)
        self.assertEqual(python_methods(path, before, after), ["tests.test_case.A.test_one"])
        for extra in ("\n def setUpClass(self): pass", "\nclass B(A): pass", "\n def helper(self): self.test_one()"):
            self.assertEqual(python_methods(path, before + extra, after + extra), [])
        self.assertEqual(python_methods(path, before, after + "\n def setUp(self): pass"), [])

    def test_vitest_selection_requires_exact_passing_locations(self):
        job = verify.commands("unit", ["src/a.test.ts:9"])[0]

        def read(entries):
            payload = {"files": [{"file": "src/a.test.ts", "cases": entries}], "errors": 0, "reason": "passed"}
            return vitest_counts(job, "Tests  1 passed | 1 skipped (2)\nCAGELEDGER_VITEST " + json.dumps(payload))

        filtered = ["other", 13, "skipped", 0]
        self.assertEqual(read([["ok", 9, "passed", 0], filtered]), {"passed": 1, "skipped": 0, "deselected": 1})
        for item in (["ok", 10, "passed", 0], ["ok", 9, "skipped", 0], ["ok", 9, "passed", 1]):
            with self.subTest(item=item), self.assertRaises(RuntimeError):
                read([item, filtered])

    def test_vitest_worker_normalization_is_limited_to_the_managed_option(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            (repo / "a.test.ts").write_text("export {}")
            inputs = JobInputs(repo, {})
            inputs.node = "node"
            inputs.tracked = {"a.test.ts"}
            for mode, targets in (("unit", ["a.test.ts:9"]), ("related", ["src/a.ts"]), ("all-unit", [])):
                with self.subTest(mode=mode):
                    serial = verify.commands(mode, targets, grep="--maxWorkers=1" if targets else None)[0]
                    parallel = serial.copy()
                    slot = serial.index("--maxWorkers=1")
                    parallel[slot] = "--maxWorkers=2"
                    key = inputs.key(serial)
                    self.assertIsNotNone(key)
                    self.assertEqual(inputs.key(parallel), key)
                    self.assertEqual(cache.cache_command(parallel), serial)
                    self.assertEqual(parallel[slot], "--maxWorkers=2")
                    if targets:
                        self.assertNotEqual(inputs.key([*parallel[:-1], "--maxWorkers=2"]), key)
                    for invalid in ("--maxWorkers=0", "--maxWorkers=13", "--maxWorkers=01", "--maxWorkers=50%"):
                        self.assertNotEqual(inputs.key([*parallel[:slot], invalid, *parallel[slot + 1 :]]), key)
                    for extra in (["--maxWorkers=2"], ["--retry=1"], ["--pool=forks"]):
                        self.assertNotEqual(inputs.key(serial + extra), inputs.key(parallel + extra))
            for job in (
                ["node", "other.mjs", "run", "--maxWorkers=2"],
                ["node", "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2"],
                ["node", "node_modules/vitest/vitest.mjs", "watch", "--maxWorkers=2"],
            ):
                self.assertEqual(cache.cache_command(job), job)

    def test_vitest_reuses_rebound_worker_budget_and_records_the_original_execution(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            store = repo / "cache"
            (repo / "a.test.ts").write_text("export {}")
            job = verify.commands("unit", ["a.test.ts:9"])[0]
            runner = Mock()
            runner.guard_lock = threading.Lock()
            runner.guard.check.return_value = True
            serial = {"workers": 1, "reason": "pressure"}
            parallel = {"workers": 2, "reason": "cpu"}

            def run(command, log, env):
                self.assertIn("--maxWorkers=2", command)
                log.parent.mkdir(parents=True)
                log.with_name("command-cleanup.json").write_text('{"complete": true, "remaining": []}')
                report = {"files": [{"file": "a.test.ts", "cases": [["ok", 9, "passed", 0]]}], "errors": 0}
                log.write_text("Tests  1 passed (1)\nCAGELEDGER_VITEST " + json.dumps(dict(report, reason="passed")))

            runner.run.side_effect = run
            steps = []
            with (
                patch.object(JobInputs, "tracked", {"a.test.ts"}),
                patch.object(JobInputs, "node", "node"),
                patch.object(jobs, "worker_budget", side_effect=[serial, parallel, serial]),
                patch("verification_parallel.worker_budget", return_value=serial),
            ):
                for name in ("initial", "resumed"):
                    pending = jobs.prepared(repo, [job], runner.guard, {}, store, False)
                    summary = {"steps": []}
                    jobs.execute(runner, repo, repo / name, store, pending, {}, lambda _: {}, summary, False)
                    steps.extend(summary["steps"])
            first, reused = steps
            runner.run.assert_called_once()
            self.assertEqual([first["status"], reused["status"]], ["passed", "reused"])
            for field in ("command", "parallelism", "evidence", "proof", "fingerprint", "tests"):
                self.assertEqual(reused[field], first[field])
            self.assertEqual((reused["requested_command"], reused["requested_parallelism"]), (job, serial))
            self.assertEqual(reused["parallelism"], parallel)
            with patch.object(verify, "planned_commands", return_value=[job]):
                release._check_commands({}, [reused])
            key = first["fingerprint"]
            for altered in (["a.test.ts:10"], ["a.test.ts:9", "other.test.ts"]):
                self.assertIsNone(cache.lookup(store, key, verify.commands("unit", altered)[0]))
            self.assertIsNone(cache.lookup(store, key, [*job, "--maxWorkers=2"]))
            self.assertIsNone(cache.lookup(store, key, [*job, "--testNamePattern", "ok"]))
            receipt = store / (key + ".json")
            original = receipt.read_text()
            altered = json.loads(original)
            altered["parallelism"]["workers"] = 1
            receipt.write_text(json.dumps(altered))
            self.assertIsNone(cache.lookup(store, key, job))
            receipt.write_text(original)
            self.assertIsNotNone(cache.lookup(store, key, job))
            Path(first["evidence"]).write_text("changed")
            self.assertIsNone(cache.lookup(store, key, job))

    def test_reject_missing_ids_and_skips_at_every_layer(self):
        with tempfile.TemporaryDirectory() as temp:
            log = Path(temp) / "test.log"
            job = verify.commands("python", ["tests.test_first", "tests.test_second"])[0]
            log.write_text('Ran 1 test in 0.1s\nOK\nCAGELEDGER_UNIT ["tests.test_first.A.test_one"]')
            with self.assertRaisesRegex(RuntimeError, "目标"):
                cache.test_counts(job, log)
            for label in ("skipped", "todo", "cancelled", "fail"):
                log.write_text(
                    "# tests 1\n# pass 1\n# skipped 0\n# todo 0\n# cancelled 0\n# fail 0\n" + f"# {label} 1\n"
                )
                with self.assertRaises(RuntimeError):
                    cache.test_counts(["node", "--test", "demo.mjs"], log)

    def test_independent_shard_keys_include_imported_fixtures(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp)
            (repo / "tests").mkdir()
            paths = {
                "tests/test_a.py": "from tests import test_b",
                "tests/test_b.py": "n=1",
                "tests/test_c.py": "n=2",
                "AGENTS.md": "development instructions",
                "server.py": "pass",
            }
            for name, text in paths.items():
                (repo / name).write_text(text)

            def key():
                inputs = JobInputs(repo, {})
                inputs.tracked = set(paths)
                inputs.python = "py"
                inputs.rendering = "render"
                return inputs.key(verify.commands("python", ["tests.test_a"])[0])

            first = key()
            self.assertIsNotNone(first)
            (repo / "tests/test_c.py").write_text("n=3")
            (repo / "AGENTS.md").write_text("updated instructions")
            self.assertEqual(key(), first)
            (repo / "tests/test_b.py").write_text("n=2")
            self.assertNotEqual(key(), first)
            (repo / "tests/test_b.py").write_text('source = "AGENTS.md"')
            another = key()
            (repo / "AGENTS.md").write_text("changed input")
            self.assertNotEqual(key(), another)

    def test_contract_documents_preserve_global_checks_once(self):
        plan = {"scope": "docs", "changed": ["wiki/API接口清单.md", "docs/contracts/ui-component-standard.md"]}
        for scope in ("docs", "affected"):
            with self.subTest(scope=scope):
                commands = verify.planned_commands({**plan, "scope": scope, "areas": ["api-contract"]})
                for name in ("check:api", "check:ui-contract"):
                    self.assertEqual(commands.count(["npm", "run", name]), 1)

    def test_preview_uses_the_managed_chromium_or_reports_uncertain_hits(self):
        job = verify.commands("python", ["tests.test_example"])[0]
        with (
            patch.object(preview, "pdf_browser", return_value="/pinned/chromium") as executable,
            patch.object(preview, "prepared", return_value=[(job, job, None, "key", {"status": "passed"})]) as prep,
        ):

            def forecast():
                return preview.preview(verify.ROOT, {"scope": "affected"}, [], [job], False)["cache"]

            self.assertEqual(forecast()["reusable_commands"], [1])
            self.assertEqual(prep.call_args.args[3]["CAGELEDGER_CHROMIUM_BIN"], "/pinned/chromium")
            executable.side_effect = RuntimeError("missing")
            prediction = forecast()
            self.assertTrue(prediction["warnings"])
            self.assertEqual(prediction["reusable_commands"], [])

    def test_api_links_read_the_reviewed_client_and_boundary_in_both_directions(self):
        from verification_dependencies import api_links

        owner = "server_app/web/read_quantity_actions.py"
        client = "src/react/api/quantitySheets.ts"
        links = api_links(Path(__file__).resolve().parents[1], {owner, client})
        self.assertIn(client, links[owner])
        self.assertIn(owner, links[client])

    def test_batches_keep_every_vitest_site_once_without_splitting_a_file(self):
        targets = [f"src/item{i}.test.ts" for i in range(12)] + ["src/tail.test.ts:4", "src/tail.test.ts:7"]
        batches = list(jobs.split_jobs(verify.commands("unit", targets)))
        self.assertEqual(len(batches), 2)
        self.assertEqual([t for batch in batches for t in batch[3 : batch.index("--maxWorkers=1")]], targets)
        self.assertIn(targets[-2], batches[-1])
        self.assertIn(targets[-1], batches[-1])

    def test_full_regression_is_only_selected_by_explicit_flag(self):
        plan = {"scope": "full", "head": "a" * 40, "changed": []}
        with patch.object(verify, "release_plan", return_value=plan) as planner:
            _, commands, engines, *_ = verify.selection(options("affected", full=True))
            planner.assert_called_once_with(verify.ROOT, None, force_full=True)
            self.assertEqual(engines, ("chromium", "webkit"))
            self.assertIn("discover", commands[2])

    def test_git_boundary_must_remain_frozen_even_with_same_workspace(self):
        current = {"base_commit": "b", "base": "v1.0.0", "head": "c", "changed": ["test"]}
        with patch.object(verify, "changes", return_value=(current, set(), [])):
            verify.check_boundary(options("affected"), current)
            with self.assertRaisesRegex(RuntimeError, "基线"):
                verify.check_boundary(options("affected"), {**current, "base_commit": "a"})
