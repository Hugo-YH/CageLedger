"""Case receipts must survive repacking, but never authorize missing or failed tests."""

import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from tests import test_verification_browsers as checks

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import verification_case_cache as receipts
import verification_release as release
import verification_reports as reports
from release_runtime import CommandFailed, atomic_json, digest

SOURCE = """import { test } from "./fixtures";
function helper() { return 1; }
function indirectly() { return helper(); }
test("first", async () => { indirectly(); });
test("second", async () => { return 2; });
"""
FILE = "independent.spec.ts"
OTHER = "extra.spec.ts"


class CaseCacheTests(unittest.TestCase):
    def setUp(self):
        # Exercise the real scheduler, AST, manifests and report readers. Only
        # discovery, host probes and the actual browser process are synthetic.
        self.host = host = checks.BrowserReuseTests()
        host.setUp()
        self.addCleanup(host.doCleanups)
        host.catalog = {"first": (FILE, ["compat-one"]), "second": (FILE, [])}
        self.root = host.root / "tests/e2e"
        atomic_json(self.root / "compatibility-catalog.json", ["@compat-one"])
        (self.root / FILE).write_text(SOURCE)
        (self.root / OTHER).write_text('test("extra", async () => {});')
        self.fail = None
        self.launched = []
        original = checks.report
        emit = checks.write_evidence

        def catalog(engine, entries):
            data = original(engine, entries)
            for spec in data["suites"][0]["specs"]:
                lines = (self.root / spec["file"]).read_text().splitlines()
                marker = 'test("' + spec["title"] + '"'
                line = next(i for i, text in enumerate(lines, 1) if marker in text)
                spec.update(line=line, column=1)
            return data

        def execute(directory, group, catalog):
            emit(directory, group, catalog)
            self.launched.append(group.ids)
            if self.fail in group.ids:
                report = directory / reports.evidence_files(group)[0]
                data = json.loads(report.read_text())
                failing = next(spec for spec in data["suites"][0]["specs"] if spec["id"] == self.fail)
                failing["ok"] = False
                test = failing["tests"][0]
                test["status"] = "unexpected"
                test["results"][0].update(status="failed", errors=[{"message": "fixture assertion"}])
                data["stats"].update(expected=len(group.ids) - 1, unexpected=1)
                atomic_json(report, data)
                raise CommandFailed(directory / "command.log", 1)

        self.enterContext(patch.object(checks, "report", side_effect=catalog))
        self.enterContext(patch.object(checks, "write_evidence", side_effect=execute))

    def run_attempt(self, name, **options):
        self.launched.clear()
        self.host.contents = {file: digest(self.root / file) for file, _ in self.host.catalog.values()}
        return self.host.run_groups(name, engines=("chromium",), **options)["chromium"]

    def summary(self, name):
        return json.loads((self.host.state / name / "browser-results.json").read_text())

    def test_body_line_shift_helper_calls_shared_setup_and_expanded_plan(self):
        self.run_attempt("original")
        (self.root / FILE).write_text(SOURCE.replace("indirectly();", "\n  indirectly();\n"))
        self.assertEqual(self.run_attempt("moved")["reused"], 1)
        self.assertEqual(self.launched, [("first",)])
        command = self.summary("moved")["groups"][-1]["command"]
        self.assertIn("--test-list", command)
        self.assertEqual(Path(command[-1]).read_text(), FILE + " › first\n")
        code = SOURCE.replace("return 1", "return 3")
        (self.root / FILE).write_text(code)
        self.assertEqual(self.run_attempt("helper")["reused"], 1)
        self.assertEqual(self.launched, [("first",)])
        self.host.catalog["extra"] = (OTHER, [])
        self.assertEqual(self.run_attempt("expanded")["reused"], 2)
        self.assertEqual(self.launched, [("extra",)])
        (self.root / FILE).write_text(code + "test.beforeEach(async () => {});\n")
        self.assertEqual(self.run_attempt("hook")["reused"], 1)
        self.assertEqual(self.launched, [("first", "second")])

    def test_mixed_failure_resumes_passed_sibling_and_runs_failed_id_before_new_work(self):
        self.fail = "second"
        with self.assertRaises(CommandFailed):
            self.run_attempt("broken")
        first = self.summary("broken")
        self.assertEqual(first["status"], "failed")
        self.assertEqual(first["groups"][0]["failed_ids"], ["second"])
        history = reports.browser_history(self.host.state, {"chromium": self.host.catalog}, True)
        self.assertEqual(history, {"chromium/first": 0.012, "failed/chromium/second": 0.012})
        self.host.catalog["extra"] = (OTHER, [])
        (self.root / FILE).write_text(SOURCE.replace("return 2", "return 4"))
        with self.assertRaises(CommandFailed):
            self.run_attempt("still-broken")
        self.assertEqual(self.launched, [("second",)])  # Do not dispatch the slow queue yet.
        self.fail = None
        result = self.run_attempt("fixed")
        self.assertEqual(result, {"selected": 3, "verified": 3, "reused": 1})
        self.assertEqual(self.launched, [("second",), ("extra",)])
        rows = [row for row in self.summary("fixed")["groups"] if row["status"] == "passed"]
        self.assertTrue(rows[0]["exclusive"] and rows[0]["priority"] and rows[0]["recent_failure"])
        self.assertEqual(rows[0]["parallelism"]["workers"], 1)
        self.assertFalse(rows[1]["priority"] or rows[1]["recent_failure"])
        self.assertEqual(self.run_attempt("warm")["reused"], 3)
        self.assertFalse(self.launched)
        path = self.host.state / "warm/browser-results.json"
        step = {"status": "passed", "evidence": str(path), "engines": self.summary("warm")["engines"]}
        step["sha256"] = digest(path)
        release._check_browsers(self.host.root, {}, path.parent, ("chromium",), step)
        (self.root / FILE).write_text(SOURCE)
        with self.assertRaisesRegex(RuntimeError, "inputs changed"):
            release._check_browsers(self.host.root, {}, path.parent, ("chromium",), step)
        (self.root / FILE).write_text(SOURCE.replace("return 2", "return 4"))
        Path(first["groups"][0]["report"]).write_text("{}")
        self.assertEqual(self.run_attempt("damaged")["reused"], 2)
        self.assertEqual(self.launched, [("first",)])

    def test_serial_setup_stays_atomic_and_interrupted_runs_cannot_reuse(self):
        (self.root / FILE).write_text(SOURCE + 'test.describe.configure({mode:"serial"});')
        self.fail = "second"
        with self.assertRaises(CommandFailed):
            self.run_attempt("serial")
        self.fail = None
        self.assertEqual(self.run_attempt("serial-again")["reused"], 0)
        self.assertEqual(self.launched, [("first", "second")])
        self.host.fail_group = ("chromium", True)
        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            self.run_attempt("interrupted", no_reuse=True)
        self.host.fail_group = None
        self.assertEqual(self.run_attempt("after-stop")["reused"], 0)

    def test_incomplete_mixed_run_and_skips_never_become_successes(self):
        self.fail = "second"
        with self.assertRaises(CommandFailed):
            self.run_attempt("failure")
        row = self.summary("failure")["groups"][0]
        for status in ("skipped", "interrupted", "passed"):
            data = json.loads(Path(row["report"]).read_text())
            data["suites"][0]["specs"][1]["tests"][0]["results"][0]["status"] = status
            with self.assertRaises(RuntimeError):
                reports.mixed_failures(data, "chromium")
        with self.assertRaisesRegex(RuntimeError, "failed browser case"):
            folder = Path(row["directory"])
            metadata = folder / receipts.BATCH
            receipts.inspect_origin(
                folder, digest(metadata), "chromium", True, json.loads(metadata.read_text())["keys"]
            )

    def test_shared_mutations_and_serial_hooks_preserve_the_file_boundary(self):
        path = "tests/e2e/" + FILE
        for setup in (
            "test.beforeAll(async () => {});",
            'test.describe("state", () => { let count = 0; });',
            "const ids: string[] = []; test.afterEach(() => { ids.splice(0); });",
            "const state = { id: 0 }; function setId() { state.id = 1; }",
        ):
            with self.subTest(setup=setup):
                (self.root / FILE).write_text(SOURCE + setup)
                result = receipts.analyze(
                    self.host.root, "verification_cases.mjs", {"files": {path: {}}, "fingerprint": True}
                )
                self.assertNotIn(path, result)

    def test_nested_titles_use_actual_playwright_path(self):
        spec = {"title": "parameter 2", "file": FILE}
        raw = [{"title": FILE, "suites": [{"title": "suite", "specs": [spec]}]}]
        self.assertEqual(list(receipts.titles(raw)), [(spec, (FILE, "suite", "parameter 2"))])
