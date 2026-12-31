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

    def test_container_shellcheck_includes_the_sourced_local_docker_helper(self):
        script, helper = "scripts/build_container_package.sh", "scripts/docker_local.sh"
        self.write(script)
        self.write(helper)
        for changed in ([script], [script, helper]):
            jobs = verify.quality_jobs(self.repo, {"scope": "affected", "changed": changed})
            self.assertIn(["shellcheck", "--", script, helper], jobs)

    def test_builder_setup_covers_the_archive_runtime_and_smoke_consumers(self):
        tests = {
            "tests/test_" + name + ".py"
            for name in ("cloud_builder", "container_package", "runtime_image", "release_smoke")
        }
        for path in tests:
            self.write(path)
        self.save()
        self.git("tag", "v1.0.1")
        self.write("scripts/setup_cloud_builder.py")
        plan = impact.release_plan(self.repo)
        self.assertEqual(plan["scope"], "affected")
        self.assertTrue(tests.issubset(plan["backend"]))
        self.assertEqual(plan["image"]["scenarios"], ["core"])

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
        self.assertNotIn("tests/test_feedback_api.py", plan["backend"])
        self.assertIn("tests/e2e/local.spec.ts", plan["browser"])
        self.assertIn("tests/e2e/husbandry.spec.ts", plan["browser"])
        self.assertNotIn("tests/e2e/date-column-filters.spec.ts", plan["compatibility"])
        self.assertNotIn("tests/test_intake_arrival_rounds.py", plan["backend"])
        self.assertIn(impact.SMOKE, plan["compatibility"])
        self.assertNotIn("src/react/api/releaseAnnouncement.test.ts", plan["frontend"])
        self.assertEqual(verify.planned_commands(plan)[-1], ["npm", "run", "build:shared"])

    def test_log_field_addition_keeps_image_coverage_for_unaffected_source_callers(self):
        log = "server_app/runtime_logging.py"
        before = (
            "_FIELDS = frozenset({'route'})\n"
            "def _safe_fields(values): return {k: v for k, v in values.items() if k in _FIELDS}\n"
            "def emit_event(event, **kw): return _safe_fields(kw)\n"
        )
        self.write(log, before)
        self.write("tests/test_runtime_logging.py", "from server_app.runtime_logging import emit_event")
        upload = "server_app/web/intake_ai.py"
        self.write(upload, "from server_app.runtime_logging import emit_event\nemit_event('upload', route='test')")
        self.save()
        base = self.git("rev-parse", "HEAD")
        self.write(log, before.replace("'route'", "'route', 'threadCpuMs'"))
        plan = impact.release_plan(self.repo, base)
        self.assertEqual(plan["scope"], "affected")
        self.assertEqual(plan["backend"], ["tests/test_runtime_logging.py"])
        self.assertEqual(plan["dependencies"][log]["added_fields"], ["threadCpuMs"])
        self.assertNotIn("recognition", plan["areas"])
        self.assertEqual(plan["image"]["reasons"]["upload"], [upload])

    def test_restore_fixture_subprocess_and_shared_import_select_the_api_drill(self):
        self.write("tests/test_restore_drill_api.py")
        self.write("tests/test_restore_drill_quantity.py")
        self.save()
        base = self.git("rev-parse", "HEAD")
        self.write("tests/restore_drill_fixture.py", "from server_app.runtime_logging import emit_event")
        self.assertEqual(impact.release_plan(self.repo, base)["backend"], ["tests/test_restore_drill_api.py"])
        self.save()
        base = self.git("rev-parse", "HEAD")
        self.write("server_app/runtime_logging.py", "def emit_event(): pass")
        plan = impact.release_plan(self.repo, base)
        self.assertEqual(plan["scope"], "affected")
        self.assertEqual(plan["backend"], ["tests/test_restore_drill_api.py"])

    def test_moves_keep_both_domains_and_deleted_tests_escalate(self):
        self.git("mv", "src/react/features/billing/husbandry/model.ts", "src/react/features/feedback/model.ts")
        self.assertEqual(impact.release_plan(self.repo)["areas"], ["feedback", "husbandry"])
        self.git("rm", "-q", "tests/test_husbandry_reports.py")
        self.assertEqual(impact.release_plan(self.repo)["scope"], "blocked")

    def test_version_only_changes_do_not_disguise_dependency_or_build_changes(self):
        self.write("package.json", json.dumps({**self.package, "build": 2, "version": "1.0.1"}))
        self.lock["version"] = self.lock["packages"][""]["version"] = "1.0.1"
        self.write("package-lock.json", json.dumps(self.lock))
        self.assertEqual(impact.release_plan(self.repo)["areas"], ["version"])
        self.lock["packages"]["node_modules/a"]["version"] = "1.0.1"
        self.write("package-lock.json", json.dumps(self.lock))
        self.assertEqual(impact.release_plan(self.repo)["scope"], "blocked")
        self.git("restore", "package-lock.json")
        self.write("package.json", json.dumps({**self.package, "scripts": {"start": "new"}}))
        self.assertEqual(impact.release_plan(self.repo)["scope"], "blocked")

    def test_archive_and_literal_chunk_rules_have_scoped_targets_but_code_changes_still_block(self):
        targets = {
            "tests/test_" + name + ".py" for name in ("data_quality_archive", "data_quality_upgrade", "audit_storage")
        }
        suites = impact.expand_tests(targets, impact.areas_for("scripts/archive_data_quality_issues.py"))
        self.assertEqual(suites["backend"], targets)
        path = "vite.config.ts"
        text = (ROOT / path).read_text()
        self.write(path, text)
        self.git("add", path)
        self.git("commit", "-qm", "existing config")
        self.write(path, text.replace('"vendor-react"', '"react-core"'))
        self.assertTrue(impact._chunk_groups_only(self.repo, "HEAD", path))
        self.write(path, text.replace('"vendor-react"', "dynamicName()"))
        self.assertFalse(impact._chunk_groups_only(self.repo, "HEAD", path))
        self.write(path, text + "\nchangeServer();\n")
        self.assertFalse(impact._chunk_groups_only(self.repo, "HEAD", path))

    def test_no_baseline_unknown_and_incomplete_mappings_block_without_full(self):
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
            self.assertEqual(plan["scope"], "blocked")
            self.assertIn(file, plan["reasons"][0])
            (self.repo / file).unlink()
        self.git("tag", "-d", "v1.0.0")
        self.assertEqual(impact.release_plan(self.repo)["scope"], "blocked")
        self.assertEqual(impact.release_plan(self.repo, "HEAD")["scope"], "clean")

    def test_heading_rename_checks_old_and_new_labels_without_business_suites(self):
        view = "src/react/features/billing/BillingView.tsx"
        original = 'function billingTitle(mode: string) { if (mode === "husbandry") return "饲养运行报表"; return "结算列表"; }'
        self.write(view, original)
        self.write("src/react/features/billing/billingViews.test.tsx")
        self.write("tests/e2e/billing-toolbar-alignment.spec.ts")
        self.write("tests/e2e/old-heading.spec.ts", 'test("check", () => open("饲养运行报表"));')
        self.write("tests/e2e/new-heading.spec.ts", 'test("check", () => open("饲养运行数据"));')
        table = "tests/e2e/headings.spec.ts"
        self.write(
            table,
            """for (const [group, label] of [["其他","甲"], ["饲养运行数据","乙"]]) {
  test(`list ${label}`, () => open(group, label));
}""",
        )
        self.write("tests/test_billing_logic.py")
        self.save()
        self.write(view, original.replace("饲养运行报表", "饲养运行数据"))
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["display_only"], [view])
        self.assertEqual(plan["areas"], ["billing-title"])
        self.assertFalse(plan["backend"])
        self.assertEqual(plan["frontend"], ["src/react/features/billing/billingViews.test.tsx"])
        self.assertEqual(
            set(plan["browser"]),
            {
                "tests/e2e/billing-toolbar-alignment.spec.ts",
                "tests/e2e/old-heading.spec.ts",
                "tests/e2e/new-heading.spec.ts",
                table,
                impact.SMOKE,
            },
        )
        self.assertEqual(plan["browser_cases"][table][0]["selectedTitles"], ["list 乙"])
        self.assertEqual(plan["browser_cases"][table][0]["variants"], ["list 甲", "list 乙"])
        self.assertEqual(plan["image"]["scenarios"], ["core"])
        self.assertEqual(impact.release_plan(self.repo, "HEAD", force_full=True)["scope"], "full")

    def test_display_only_is_per_file_and_never_masks_a_logic_change(self):
        view = "src/react/features/billing/HusbandryView.tsx"
        original = 'const view = <section aria-label="旧标题" data-key="id"><h1>旧标题</h1></section>;'
        self.write(view, original)
        self.save()
        renamed = original.replace("旧标题", "新标题")
        self.write(view, renamed)
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["display_only"], [view])
        self.assertEqual(plan["backend"], [])
        self.assertIn("tests/e2e/husbandry.spec.ts", plan["browser"])
        self.assertEqual(plan["image"]["scenarios"], ["core"])
        self.write(view, renamed.replace('data-key="id"', 'data-key="other"'))
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertFalse(plan["display_only"])
        self.assertIn("tests/test_husbandry_reports.py", plan["backend"])
        self.assertIn("monthly", plan["image"]["scenarios"])
        self.write(view, renamed)
        self.write("server_app/domains/husbandry/monthly_cages.py", "def cages(): return 1")
        mixed = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(mixed["display_only"], [view])
        self.assertIn("tests/test_husbandry_reports.py", mixed["backend"])
        self.assertEqual(mixed["image"]["reasons"]["monthly"], ["server_app/domains/husbandry/monthly_cages.py"])
        self.write("server_app/db.py")
        self.assertEqual(impact.release_plan(self.repo, "HEAD")["scope"], "blocked")

    def test_feature_display_values_keep_audit_checks_but_changed_keys_expand_to_settings(self):
        path = "server_app/domains/system_features/service.py"
        self.write(path, 'MODULES = {"billing": "饲养费管理"}')
        for item in (
            "src/react/features/settings/SystemFeaturesView.test.tsx",
            "tests/test_system_features.py",
            "tests/test_audit_storage.py",
            "tests/e2e/system-features.spec.ts",
            "tests/e2e/permissions.spec.ts",
        ):
            self.write(item)
        self.save()
        self.write(path, 'MODULES = {"billing": "饲养管理"}')
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["areas"], ["feature-labels"])
        self.assertEqual(plan["backend"], ["tests/test_system_features.py"])
        self.assertIn("tests/e2e/system-features.spec.ts", plan["browser"])
        self.write(path, 'MODULES = {"billing2": "饲养管理"}')
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["areas"], ["settings"])
        self.assertIn("tests/test_audit_storage.py", plan["backend"])

    def test_menu_and_fixture_rename_share_one_plan_with_direct_tests_and_version(self):
        menu = "src/react/features/shell/workspaceNavigation.ts"
        fixture = "tests/e2e/fixtures.ts"
        labels = 'export const entry = { view: "billing", label: "饲养费管理" };'
        helper = 'export function openList(page) { return openNavigationEntry(page, "饲养费管理", "已保存"); }'
        self.write(menu, labels)
        self.write(fixture, helper)
        self.write("src/react/features/shell/ReactWorkspace.test.tsx")
        self.write("tests/e2e/login-navigation.spec.ts", 'import {test} from "./fixtures";')
        self.write("tests/e2e/list.spec.ts", 'import {openList} from "./fixtures";')
        self.save()
        self.write(menu, labels.replace("饲养费管理", "饲养管理"))
        self.write(fixture, helper.replace("饲养费管理", "饲养管理"))
        self.write("src/react/version.ts", 'export const APP_VERSION = "1.0.1";')
        self.write("tests/e2e/extra.spec.ts", 'test("extra", run);')
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["areas"], ["navigation", "version"])
        self.assertEqual(plan["display_only"], [menu])
        self.assertEqual(plan["dependencies"][fixture]["consumers"], ["tests/e2e/list.spec.ts"])
        self.assertEqual(plan["changed_tests"], ["tests/e2e/extra.spec.ts"])
        self.assertTrue(
            {"tests/e2e/list.spec.ts", "tests/e2e/extra.spec.ts", "tests/e2e/release-announcement.spec.ts"}
            <= set(plan["browser"])
        )
        self.assertFalse(plan["backend"])
        self.assertEqual(plan["image"]["scenarios"], ["core"])
        self.assertNotIn("tests/e2e/feedback-diagnostics.spec.ts", plan["browser"])

    def test_fixture_navigation_rename_traces_named_indirect_and_wildcard_consumers(self):
        fixture = "tests/e2e/fixtures.ts"
        text = """
        export const test = base.extend({ page: setup });
        function openGroup(page) { return openNavigationGroup(page, "饲养费管理", "#nav-billing"); }
        export function openBilling(page) { return openGroup(page); }
        export function openOther(page) { return openSettingsView(page, "设置"); }
        """
        self.write(fixture, text)
        self.write("tests/e2e/alias.spec.ts", 'import {openBilling as go} from "./fixtures"; go();')
        self.write("tests/e2e/barrel.ts", 'export { openBilling as open } from "./fixtures";')
        self.write("tests/e2e/indirect.spec.ts", 'import { open } from "./barrel"; open();')
        self.write("tests/e2e/namespace.spec.ts", 'import * as all from "./fixtures"; all.openBilling();')
        self.write("tests/e2e/lazy.spec.ts", 'const load = () => import("./fixtures");')
        self.write("tests/e2e/unrelated.spec.ts", 'import {test, openOther} from "./fixtures";')
        self.save()
        renamed = text.replace("饲养费管理", "饲养管理")
        self.write(fixture, renamed)
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["scope"], "affected")
        self.assertEqual(plan["dependencies"][fixture]["symbols"], ["openBilling"])
        self.assertEqual(
            set(plan["browser"]),
            {
                "tests/e2e/alias.spec.ts",
                "tests/e2e/indirect.spec.ts",
                "tests/e2e/namespace.spec.ts",
                "tests/e2e/lazy.spec.ts",
                impact.SMOKE,
            },
        )
        self.assertEqual(plan["backend"], [])
        self.assertEqual(plan["image"]["scenarios"], ["core"])
        for change in (renamed.replace("#nav-billing", "#other"), renamed.replace("page: setup", "page: unsafe")):
            self.write(fixture, change)
            self.assertEqual(impact.release_plan(self.repo, "HEAD")["scope"], "blocked")
        self.write(fixture, renamed)
        self.write("tests/e2e/unknown.spec.ts", "function load(name) { return import(name); }")
        self.assertEqual(impact.release_plan(self.repo, "HEAD")["scope"], "blocked")

    def test_case_plan_unions_helper_alias_literal_and_direct_edit_and_preserves_startup(self):
        menu = "src/react/features/billing/BillingView.tsx"
        fixture = "tests/e2e/fixtures.ts"
        path = "tests/e2e/list.spec.ts"
        title = 'function billingTitle() { return "旧标题"; }'
        helper = 'export function openList(p) { return openNavigationEntry(p, "旧菜单", "列表"); }'
        tests = """import {openList as go, test as it} from "./fixtures";
const visit = (p) => go(p);
function navigate(p) { return visit(p); }
it.beforeEach(async () => login());
it.describe("list", () => {
  it("nested", async () => navigate(page));
  it("new", async () => expectText("新标题"));
  it("old", async () => expectText(/旧标题工作区/));
  it("edit", async () => click(1));
  it("other", async () => logout());
});"""
        self.write(menu, title)
        self.write("src/react/features/billing/billingViews.test.tsx")
        self.write("tests/e2e/billing-toolbar-alignment.spec.ts")
        self.write(fixture, helper)
        self.write(path, tests)
        self.write(impact.SMOKE, 'import {openList} from "./fixtures";\ntest("more", () => openList(page));')
        self.save()
        self.write(menu, title.replace("旧标题", "新标题"))
        self.write(fixture, helper.replace("旧菜单", "新菜单"))
        self.write(path, tests.replace("click(1)", "click(2)"))
        plan = impact.release_plan(self.repo, "HEAD")
        cases = plan["browser_cases"]
        self.assertEqual(
            [(s["line"], s["column"], s["title"]) for s in cases[path]],
            [(6, 3, "nested"), (7, 3, "new"), (8, 3, "old"), (9, 3, "edit")],
        )
        self.assertEqual(cases[impact.SMOKE][-1], {"tag": "compat-startup-motion"})
        self.assertEqual(cases[impact.SMOKE][0]["line"], 2)
        self.assertEqual(impact.release_plan(self.repo, "HEAD"), plan)

    def test_synced_parent_rename_deduplicates_only_covered_unobserved_setup(self):
        fixture = "tests/e2e/fixtures.ts"
        helper = 'export function openBillingNavigation(p) { return openNavigationGroup(p, "旧名", "#nav"); }'
        self.write(fixture, helper)
        pages = [f"src/react/features/shell/{view}.tsx" for view in ("ReactWorkspace", "MobileNavigation")]
        for page in pages:
            self.write(page, 'const menu = {label: "旧名"};')
        self.write("src/react/features/shell/ReactWorkspace.test.tsx")
        self.write("tests/e2e/login-navigation.spec.ts")
        prefix = 'import {test, openBillingNavigation as go} from "./fixtures";\n'
        entry = 'test("menu", async () => { const menu = await go(page); await expect(menu).toBeVisible(); });'
        setup = 'test("setup", async () => { await go(page); await save(); });'
        self.write("tests/e2e/intake.spec.ts", prefix + entry)
        self.write("tests/e2e/save.spec.ts", prefix + setup)
        other = "tests/e2e/mixed.spec.ts"
        self.write(other, prefix + setup + "\n" + entry)
        self.save()
        self.write(fixture, helper.replace("旧名", "新名"))
        for page in pages:
            self.write(page, 'const menu = {label: "新名"};')
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["menu_checks"], {"openBillingNavigation": ["tests/e2e/intake.spec.ts"]})
        self.assertNotIn("tests/e2e/save.spec.ts", plan["browser"])
        self.assertEqual([s["title"] for s in plan["browser_cases"][other]], ["menu"])
        self.write("tests/e2e/intake.spec.ts", prefix + 'test("different", async () => otherPage());')
        without = impact.release_plan(self.repo, "HEAD")
        self.assertFalse(without["menu_checks"])
        self.assertIn("tests/e2e/save.spec.ts", without["browser"])

    def test_changed_test_and_helper_are_narrow_but_hook_serial_and_business_changes_win(self):
        path = "tests/e2e/husbandry.spec.ts"
        tests = """function read() { return 1; }
test.beforeEach(() => login());
test("first", () => read()); test("second", () => other());"""
        self.write(path, tests)
        self.save()

        def cases(source):
            self.write(path, source)
            plan = impact.release_plan(self.repo, "HEAD")
            self.assertIn(path, plan["browser"])
            return plan["browser_cases"].get(path)

        self.assertEqual(cases(tests.replace("return 1", "return 2"))[0]["title"], "first")
        inserted = tests.replace('test("first"', 'test("added", () => check());\ntest("first"')
        self.assertEqual(cases(inserted), [{"line": 3, "column": 1, "title": "added"}])
        self.assertEqual(cases(tests.replace("other()", "different()")), [{"line": 3, "column": 30, "title": "second"}])
        self.assertIsNone(cases(tests.replace("login()", "otherLogin()")))
        self.assertIsNone(cases(tests.split(' test("second"')[0]))
        self.assertIsNone(cases('test.describe.configure({mode: "serial"});\n' + tests))
        self.write("src/react/features/billing/husbandry/model.ts", "changed")
        self.assertIsNone(cases(tests.replace("return 1", "return 2")))

    def test_capture_and_benchmark_are_static_only_and_never_mask_a_regular_registration(self):
        scripts = {
            "tests/e2e/desktopTiming.ts": "export const route = '管理';",
            "tests/e2e/desktop-benchmark.spec.ts": """
                import { route } from "./desktopTiming";
                const mode = process.env.UI_DESKTOP_BENCH;
                if (mode && process.env.UI_DESKTOP_BUILD) test(route, () => {});
            """,
            "tests/e2e/desktop-navigation.spec.ts": 'if (process.env.UI_DESKTOP_CAPTURE === "1") test("a", fn);',
            "tests/e2e/mobile-coverage.spec.ts": 'if (process.env.UI_MOBILE_CAPTURE === "1") test("a", fn);',
            "tests/e2e/documentation-capture.capture.ts": 'test("docs", fn);',
            "tests/e2e/ui-ux-review.capture.ts": 'test("review", fn);',
        }
        for path, source in scripts.items():
            self.write(path, source)
        plan = impact.release_plan(self.repo)
        self.assertEqual(plan["scope"], "affected")
        self.assertEqual(set(plan["opt_in"]), scripts.keys() - {"tests/e2e/desktopTiming.ts"})
        self.assertFalse(plan["browser"])
        self.assertIn(["npm", "run", "typecheck"], verify.planned_commands(plan))
        self.assertEqual(plan["image"]["scenarios"], ["core"])
        regular = "tests/e2e/desktop-navigation.spec.ts"
        self.write(regular, scripts[regular] + '\ntest("ordinary", fn);')
        plan = impact.release_plan(self.repo)
        self.assertNotIn(regular, plan["opt_in"])
        self.assertEqual(set(plan["browser"]), {regular, impact.SMOKE})
        self.assertEqual(plan["changed_tests"], [regular])

    def test_explicit_non_ancestor_is_rejected(self):
        self.write("tests/test_change.py")
        self.save()
        child = self.git("rev-parse", "HEAD")
        self.git("checkout", "-q", "v1.0.0")
        self.assertIn("祖先", str(impact.release_plan(self.repo, child)["uncovered"]))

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
        self.git("rm", "-q", "tests/e2e/desktop-compat.spec.ts")
        self.save()
        self.git("tag", "v1.0.1")
        self.write("src/react/features/feedback/FeedbackView.tsx", "new")
        self.assertIn("兼容测试缺失", str(impact.release_plan(self.repo)["uncovered"]))

    def test_dry_run_has_no_side_effects_and_firefox_requires_opt_in(self):
        self.write("tests/e2e/local.spec.ts")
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
        self.assertNotIn("tests/e2e/desktop-navigation.spec.ts", impact.expand_tests(files, {"navigation"})["browser"])
        self.assertNotIn("tests/e2e/quantity-purchase.spec.ts", impact.expand_tests(files, {"husbandry"})["browser"])
        for path, key in (
            ("server_app/web/read_quantity_actions.py", "tests/test_husbandry_monthly_cages.py"),
            ("server_app/web/read_quantity_actions.py", "tests/e2e/husbandry.spec.ts"),
            ("server_app/domains/quantity/service.py", "tests/test_xlsx_literal_text.py"),
            ("server_app/domains/state/intake_commands.py", "tests/e2e/quantity-purchase.spec.ts"),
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

    def test_calendar_function_and_contracts_do_not_select_receipts(self):
        shared = "server_app/shared/quantity_balances.py"
        for path in (
            "tests/test_api_contracts.py",
            "tests/test_api_inventory.py",
            "src/react/features/shell/ReactWorkspace.test.tsx",
            "tests/e2e/login-navigation.spec.ts",
            "tests/e2e/intake-split-delivery.spec.ts",
            "tests/e2e/quantity.spec.ts",
            "src/react/print/quantitySheetsPrint.test.ts",
            "tests/test_quantity_balance_reconciliation.py",
        ):
            self.write(path)
        self.write(shared, "def other(): return 1")
        self.write(
            "server_app/domains/intake/arrival_rounds.py", "from server_app.shared.quantity_balances import other"
        )
        self.save()
        base = self.git("rev-parse", "HEAD")
        self.write(shared, "def other(): return 1\ndef sheet_calendar(): return 3")
        for caller in ("server_app/domains/husbandry/monthly_cages.py", "server_app/pdf/quantity_document.py"):
            self.write(caller, "from server_app.shared.quantity_balances import sheet_calendar as calendar")
        self.write("server_app/domains/husbandry/workbook.py", "def export(): pass")
        self.write("docs/contracts/api-inventory.json", "{}")
        self.write("docs/contracts/frontend-lifecycle.json", "{}")
        self.write("src/react/features/shell/workspaceNavigation.ts")
        plan = impact.release_plan(self.repo, base)
        self.assertEqual(plan["scope"], "affected")
        self.assertEqual(plan["dependencies"][shared]["symbols"], ["sheet_calendar"])
        self.assertEqual(plan["mapping"][shared], ["husbandry", "quantity-calendar"])
        self.assertEqual(plan["image"]["scenarios"], ["core", "monthly", "reports"])
        self.assertIn("tests/test_api_inventory.py", plan["backend"])
        self.assertIn("tests/test_quantity_balance_reconciliation.py", plan["backend"])
        self.assertIn("tests/e2e/login-navigation.spec.ts", plan["browser"])
        self.assertIn("tests/e2e/husbandry.spec.ts", plan["browser"])
        self.assertNotIn("tests/e2e/intake-split-delivery.spec.ts", plan["browser"])
        self.assertNotIn("tests/test_intake_arrival_rounds.py", plan["backend"])
        self.assertIn(["node", "--test", "scripts/tests/frontend_lifecycle.test.mjs"], verify.planned_commands(plan))
        self.write("tests/e2e/intake-split-delivery.spec.ts", "edited test")
        after = impact.release_plan(self.repo, base)
        self.assertIn("tests/e2e/intake-split-delivery.spec.ts", after["browser"])
        self.assertIn("tests/e2e/intake-split-delivery.spec.ts", after["changed_tests"])
        self.assertEqual(after["image"], plan["image"])

    def test_shared_helper_tracks_transitive_callers_aliases_and_unknowns(self):
        shared = "server_app/shared/demo.py"
        initial = "def _private(): return 1\ndef exported(): return _private()\ndef unrelated(): return 5"
        self.write(shared, initial)
        self.write("server_app/domains/husbandry/monthly_cages.py", "from ...shared.demo import exported as use")
        self.write("server_app/domains/feedback/service.py", "from server_app.shared.demo import unrelated")
        self.write("tests/test_direct.py", "from server_app.shared import demo")
        self.save()
        base = self.git("rev-parse", "HEAD")
        self.write(shared, initial.replace("return 1", "return 2"))
        plan = impact.release_plan(self.repo, base)
        self.assertEqual(plan["areas"], ["husbandry"])
        self.assertEqual(plan["image"]["scenarios"], ["core", "monthly"])
        self.assertIn("tests/test_direct.py", plan["backend"])
        self.write(shared, "VALUE = 1\n" + initial)
        self.assertEqual(impact.release_plan(self.repo, base)["areas"], ["feedback", "husbandry"])
        self.write("server_app/unmapped.py", "import server_app.shared.demo as shared")
        self.save()
        base = self.git("rev-parse", "HEAD")
        self.write(shared, initial)
        plan = impact.release_plan(self.repo, base)
        self.assertEqual(plan["scope"], "blocked")
        self.assertIn("server_app/unmapped.py", str(plan["reasons"]))
        self.assertEqual(plan["image"]["scenarios"], [])

    def test_shared_typescript_reexports_and_lazy_callers_are_resolved(self):
        self.write("tsconfig.json", "{}")
        self.write("src/react/utils/shared.ts", "export const label = () => 1;")
        self.write("src/react/hooks/useShared.ts", 'export {label} from "../utils/shared";')
        self.write(
            "src/react/features/feedback/Action.ts", 'export const load = () => import("../../hooks/useShared");'
        )
        self.write("src/react/features/feedback/Action.test.ts", 'import "../../utils/shared";')
        self.save()
        self.write("src/react/utils/shared.ts", "export const label = () => 2;")
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["areas"], ["feedback"])
        self.assertEqual(plan["image"]["scenarios"], ["core"])
        self.assertIn("src/react/features/feedback/Action.test.ts", plan["frontend"])
        self.assertIn(
            "src/react/features/feedback/Action.ts", plan["dependencies"]["src/react/utils/shared.ts"]["consumers"]
        )

    def test_contract_only_does_not_request_a_business_browser_or_image_suite(self):
        self.write("docs/contracts/frontend-lifecycle.json", "{}")
        plan = impact.release_plan(self.repo)
        self.assertEqual(plan["browser"], [])
        self.assertEqual(plan["image"]["scenarios"], ["core"])
        self.assertNotIn("build:shared", str(verify.planned_commands(plan)))
        self.assertEqual(impact.release_plan(self.repo, force_full=True)["scope"], "full")

    def test_package_reexports_cannot_hide_second_consumer(self):
        self.write("server_app/shared/text.py", "def clean(): return 1")
        self.write("server_app/shared/__init__.py", "from .text import clean")
        self.write("server_app/domains/feedback/helpers.py", "from server_app.shared import clean")
        self.write("server_app/domains/husbandry/monthly_cages.py", "from server_app.shared.text import clean")
        self.save()
        self.write("server_app/shared/text.py", "def clean(): return 2")
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["areas"], ["feedback", "husbandry"])
        self.assertEqual(plan["image"]["scenarios"], ["core", "monthly"])

    def test_changed_unittest_and_vitest_bodies_select_single_registration(self):
        unit = "src/demo.test.ts"
        api = "tests/test_demo.py"
        old = "class A(unittest.TestCase):\n def test_one(self): pass\n def test_two(self): pass"
        js = 'import { it } from "vitest";\nit("one", () => a());\nit("two", () => b());'
        self.write(unit, js)
        self.write(api, old)
        self.write("tests/test_fixture_consumer.py", "from tests import test_demo")
        self.save()
        self.write(api, old.replace("pass", "self.assertTrue(True)", 1))
        self.write(unit, js.replace("b()", "c()"))
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["backend_cases"][api], ["tests.test_demo.A.test_one"])
        self.assertEqual(plan["frontend_cases"][unit][0]["line"], 3)
        self.assertIn("tests/test_fixture_consumer.py", plan["backend"])
        self.assertEqual(verify.unit_targets(plan, "frontend"), [unit + ":3"])
        self.write(unit, js + "\nbeforeEach(setup);")
        self.assertNotIn(unit, impact.release_plan(self.repo, "HEAD")["frontend_cases"])

    def test_unmapped_module_recovers_via_dynamic_import(self):
        self.write(
            "server_app/domains/feedback/service.py",
            'import importlib\ndemo=importlib.import_module("server_app.helpers")',
        )
        self.write("server_app/helpers.py", "def example(): return 1")
        self.save()
        self.write("server_app/helpers.py", "def example(): return 2")
        plan = impact.release_plan(self.repo, "HEAD")
        self.assertEqual(plan["areas"], ["feedback"])
        self.assertIn("tests/test_feedback_api.py", plan["backend"])
