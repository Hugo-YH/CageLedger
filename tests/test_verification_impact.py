"""Exercise selection in real Git worktrees without running a release or touching application data."""

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import verification_impact as impact
import verify_local as verify

ROOT = Path(__file__).resolve().parents[1]


class ImpactTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name)
        self.git("init", "-q")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "user.name", "Test")
        for path in (
            "src/react/features/billing/husbandry/model.ts",
            "src/react/features/billing/husbandry/model.test.ts",
            "tests/test_husbandry_reports.py",
            "tests/test_intake_arrival_rounds.py",
            "tests/e2e/husbandry.spec.ts",
            "tests/e2e/date-column-filters.spec.ts",
            impact.SMOKE,
            "src/react/api/releaseAnnouncement.test.ts",
            "tests/e2e/release-announcement.spec.ts",
            "src/react/features/feedback/FeedbackView.test.tsx",
            "tests/test_feedback_api.py",
            "tests/e2e/feedback-diagnostics.spec.ts",
            "tests/e2e/desktop-compat.spec.ts",
            "src/styles/features/feedback.css",
            "tests/test_verification_workflow.py",
        ):
            self.write(path)
        self.package = {"version": "1.0.0", "build": 1, "scripts": {"start": "demo"}}
        self.lock = {"version": "1.0.0", "packages": {"": {"version": "1.0.0"}, "node_modules/a": {"version": "1.0.0"}}}
        self.write("package.json", json.dumps(self.package))
        self.write("package-lock.json", json.dumps(self.lock))
        self.save()
        self.git("tag", "v1.0.0")

    def git(self, *args):
        return impact.git(self.repo, *args).strip()

    def write(self, relative, text="initial"):
        path = self.repo / relative
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(text)

    def save(self):
        self.git("add", ".")
        self.git("commit", "-qm", "sample")

    def test_since_stable_includes_committed_staged_unstaged_and_untracked_changes(self):
        self.write("src/react/features/billing/husbandry/model.ts", "changed")
        self.save()
        self.git("tag", "v2.0.0-rc1")
        self.write("tests/test_local.py")
        self.git("add", "tests/test_local.py")
        self.write("src/styles/features/feedback.css", "changed")
        self.write("tests/e2e/local.spec.ts")
        plan = impact.release_plan(self.repo)
        self.assertEqual(plan["base"], "v1.0.0")
        self.assertEqual(len(plan["changed"]), 4)
        self.assertEqual(plan["scope"], "affected")
        self.assertIn("tests/test_husbandry_reports.py", plan["backend"])
        self.assertIn("tests/test_local.py", plan["backend"])
        self.assertIn("tests/e2e/local.spec.ts", plan["browser"])
        self.assertIn("tests/e2e/husbandry.spec.ts", plan["browser"])
        self.assertIn("tests/e2e/date-column-filters.spec.ts", plan["compatibility"])
        self.assertIn(impact.SMOKE, plan["compatibility"])
        self.assertNotIn("src/react/api/releaseAnnouncement.test.ts", plan["frontend"])
        self.assertEqual(verify.planned_commands(plan)[-1], ["npm", "run", "build:shared"])

    def test_moves_keep_both_domains_and_deleted_tests_escalate(self):
        self.git("mv", "src/react/features/billing/husbandry/model.ts", "src/react/features/feedback/model.ts")
        self.assertEqual(impact.release_plan(self.repo)["areas"], ["feedback", "husbandry"])
        self.git("rm", "-q", "tests/test_husbandry_reports.py")
        self.assertEqual(impact.release_plan(self.repo)["scope"], "full")

    def test_version_only_changes_do_not_disguise_dependency_or_build_changes(self):
        self.write("package.json", json.dumps({**self.package, "build": 2, "version": "1.0.1"}))
        self.lock["version"] = self.lock["packages"][""]["version"] = "1.0.1"
        self.write("package-lock.json", json.dumps(self.lock))
        self.assertEqual(impact.release_plan(self.repo)["areas"], ["version"])
        self.lock["packages"]["node_modules/a"]["version"] = "1.0.1"
        self.write("package-lock.json", json.dumps(self.lock))
        self.assertEqual(impact.release_plan(self.repo)["scope"], "full")
        self.git("restore", "package-lock.json")
        self.write("package.json", json.dumps({**self.package, "scripts": {"start": "new"}}))
        self.assertEqual(impact.release_plan(self.repo)["scope"], "full")

    def test_no_baseline_unknown_and_shared_changes_keep_full_checks(self):
        self.assertEqual(impact.release_plan(self.repo, force_full=True)["scope"], "full")
        for file in [
            "server_app/db.py",
            "server_app/persistence/migrate.py",
            "src/new-module.ts",
            "tests/e2e/fixtures.ts",
            "vite.config.ts",
        ]:
            self.write(file)
            plan = impact.release_plan(self.repo)
            self.assertEqual(plan["scope"], "full")
            self.assertIn(file, plan["reasons"][0])
            (self.repo / file).unlink()
        self.git("tag", "-d", "v1.0.0")
        self.assertEqual(impact.release_plan(self.repo)["scope"], "full")
        self.assertEqual(impact.release_plan(self.repo, "HEAD")["scope"], "affected")

    def test_explicit_non_ancestor_is_rejected(self):
        self.write("tests/test_change.py")
        self.save()
        child = self.git("rev-parse", "HEAD")
        self.git("checkout", "-q", "v1.0.0")
        with self.assertRaisesRegex(RuntimeError, "祖先"):
            impact.release_plan(self.repo, child)

    def test_documentation_only_and_direct_test_selection_never_request_all_browsers(self):
        self.write("docs/note.md")
        plan = impact.release_plan(self.repo)
        self.assertEqual(plan["scope"], "docs")
        with patch.object(verify, "ROOT", self.repo):
            self.assertNotIn("build:shared", str(verify.planned_commands(plan)))
        self.write("tests/test_focused.py")
        plan = impact.release_plan(self.repo)
        self.assertEqual(plan["backend"], ["tests/test_focused.py"])
        self.assertEqual(plan["browser"], [])
        self.assertEqual(verify.planned_commands(plan)[-1][-1], "tests.test_focused")

    def test_css_and_version_skip_unrelated_api_but_mixed_business_changes_restore_it(self):
        self.write("src/styles/features/feedback.css", "new")
        self.write("src/react/version.ts")
        plan = impact.release_plan(self.repo)
        self.assertEqual(plan["backend"], [])
        self.assertIn("tests/e2e/feedback-diagnostics.spec.ts", plan["browser"])
        self.write("server_app/domains/feedback/service.py")
        self.assertIn("tests/test_feedback_api.py", impact.release_plan(self.repo)["backend"])

    def test_missing_explicit_compatibility_file_blocks_the_plan(self):
        self.git("rm", "-q", "tests/e2e/date-column-filters.spec.ts")
        self.save()
        self.git("tag", "v1.0.1")
        self.write("src/react/features/billing/husbandry/model.ts", "new")
        with self.assertRaisesRegex(RuntimeError, "兼容测试缺失"):
            impact.release_plan(self.repo)

    def test_dry_run_has_no_side_effects_and_firefox_requires_opt_in(self):
        for options, expected in (
            ([], ["chromium", "webkit"]),
            (["--with-firefox"], ["chromium", "firefox", "webkit"]),
        ):
            stream = io.StringIO()
            with (
                patch.object(verify, "ROOT", self.repo),
                patch.object(verify, "host_task_lock") as lock,
                patch.object(sys, "argv", ["verify_local.py", "affected", "--dry-run", *options]),
                contextlib.redirect_stdout(stream),
            ):
                verify.main()
            lock.assert_not_called()
            self.assertEqual(json.loads(stream.getvalue())["engines"], expected)

    def test_repository_mappings_select_real_suites_and_keep_cross_layer_coverage(self):
        files = {str(p.relative_to(ROOT)) for d in ["src", "tests"] for p in (ROOT / d).rglob("*") if p.is_file()}
        for name in impact.AREAS:
            with self.subTest(area=name):
                impact.expand_tests(files, {name})
        # Capture-only specs register zero tests during ordinary browser verification.
        layout = impact.expand_tests(files, impact.areas_for("src/styles/features/billing.css"))
        self.assertIn("tests/e2e/mobile-quantity.spec.ts", layout["browser"])
        for area in ("billing-layout", "billing"):
            self.assertNotIn("tests/e2e/mobile-billing-flow.spec.ts", impact.expand_tests(files, {area})["browser"])
        for path, key in (
            ("server_app/pdf/animal_inspection.py", "tests/test_animal_inspection_performance.py"),
            ("server_app/domains/administration/audit.py", "tests/test_audit_storage.py"),
            ("server_app/domains/administration/performance_history.py", "tests/test_performance_history.py"),
            ("server_app/domains/intake/arrival_rounds.py", "tests/e2e/intake-split-delivery.spec.ts"),
            ("src/react/print/settlement.ts", "tests/test_pdf_exports.py"),
            ("server_app/domains/quantity/service.py", "tests/test_quantity_transfer_links.py"),
            ("src/react/features/workflows/BillingWorkflowPanel.tsx", "tests/test_billing_workflow_freeze.py"),
        ):
            suites = impact.expand_tests(files, impact.areas_for(path))
            self.assertIn(key, set().union(*suites.values()), path)
        self.assertNotIn("security", impact.areas_for("server_app/domains/intake/recognition_image_authority.py"))
