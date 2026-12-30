import copy
import json
import sys
import tempfile
import threading
import unittest
from concurrent.futures import Future
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import verification_browsers as browsers
import verification_parallel as parallel
import verification_reports as reports
from release_runtime import atomic_json


def report(engine, catalog):
    specs = []
    for key, (file, tags) in catalog.items():
        test = {
            "projectName": engine,
            "expectedStatus": "passed",
            "status": "expected",
            "results": [{"status": "passed", "retry": 0, "duration": 12}],
        }
        specs.append(
            {"id": key, "title": key, "file": file, "tests": [test], "tags": tags, "ok": True, "line": 1, "column": 3}
        )
    return {
        "config": {"workers": 1, "fullyParallel": False, "projects": [{"name": engine, "retries": 0, "repeatEach": 1}]},
        "suites": [{"specs": specs}],
        "stats": {"expected": len(specs), "skipped": 0, "flaky": 0, "unexpected": 0, "duration": 120},
    }


def write_evidence(directory, group, catalog):
    cases = {key: catalog[key] for key in group.ids}
    atomic_json(directory / reports.evidence_files(group)[0], report(group.engine, cases))
    if group.engine != "chromium":
        atomic_json(directory / "compat/run-summary.json", {"runs": [{"browser": group.engine, "exitCode": 0}]})
    (directory / "command.log").write_text("Playwright done")
    atomic_json(directory / "command-cleanup.json", {"complete": True, "remaining": []})
    atomic_json(
        directory / "isolation.json",
        {"owned_listener": True, "removed": True, "built": group.built, "database": str(directory / "removed.sqlite")},
    )


class BrowserPlanTests(unittest.TestCase):
    def setUp(self):
        self.catalog = {
            "one": ("first.spec.ts", ["compat-one"]),
            "two": ("first.spec.ts", []),
            "three": ("other.spec.ts", []),
            "probe": ("scanner-focus.spec.ts", []),
        }

    def test_duration_packing_balances_file_totals_without_splitting_a_spec(self):
        catalog = {key: (f"{key}.spec.ts", []) for key in "abcd"}
        catalog["a2"] = ("a.spec.ts", [])
        timings = {"a": 60, "a2": 30, "b": 70, "c": 30, "d": 10}
        groups = list(reports.groups("chromium", catalog, True, seconds=timings, lanes=2))
        self.assertEqual([group.ids for group in groups], [("a", "a2", "d"), ("b", "c")])
        self.assertEqual([sum(timings[key] for key in group.ids) for group in groups], [100, 100])
        limited = list(reports.groups("chromium", catalog, True, seconds=timings, lanes=2, limit=2))
        self.assertTrue(all(len(group.ids) <= 2 for group in limited))
        self.assertCountEqual([key for group in limited for key in group.ids], catalog)
        self.assertEqual(len(list(reports.groups("chromium", catalog, False, seconds=timings, lanes=6))), 1)

    def test_packing_caps_batch_size_and_predicted_time_but_keeps_large_files_whole(self):
        catalog = {str(n): (f"flow-{n}.spec.ts", []) for n in range(65)}
        cold = list(reports.groups("chromium", catalog, True))
        self.assertTrue(all(len(group.ids) <= 24 for group in cold))
        self.assertCountEqual((key for group in cold for key in group.ids), catalog)
        # With six 160s files, total / 300 alone underestimates the required groups.
        subset = {key: catalog[key] for key in list(catalog)[:6]}
        subset.update({"a": ("large.spec.ts", []), "b": ("large.spec.ts", [])})
        times = dict.fromkeys(subset, 160)
        warm = list(reports.groups("chromium", subset, True, seconds=times))
        self.assertCountEqual((key for group in warm for key in group.ids), subset)
        self.assertIn(("a", "b"), [group.ids for group in warm])
        self.assertTrue(all(len(group.files) == 1 for group in warm))

    def test_recent_failures_and_scanner_are_exclusive_without_changing_probe_mode(self):
        catalog = {**self.catalog, "scan": ("scanner-multi.spec.ts", [])}
        parts = list(reports.groups("chromium", catalog, True, recent_failures={"one", "probe"}))
        by_key = {key: group for group in parts for key in group.ids}
        self.assertCountEqual((key for group in parts for key in group.ids), catalog)
        self.assertIs(by_key["one"], by_key["two"])
        self.assertTrue(all(by_key[k].exclusive for k in ("one", "two", "scan", "probe")))
        self.assertFalse(by_key["three"].exclusive)
        self.assertFalse(by_key["probe"].built)
        self.assertTrue(by_key["scan"].built)

    def test_partitions_never_split_a_file_or_replace_a_dev_only_probe(self):
        groups = list(reports.groups("chromium", self.catalog, True, limit=2))
        self.assertEqual(
            [(g.built, g.ids) for g in groups], [(False, ("probe",)), (True, ("one", "two")), (True, ("three",))]
        )
        self.assertEqual(groups[1].files, ("first.spec.ts",))
        for group in groups:
            args = browsers.browser_command(group)
            self.assertIn("--workers=1", args)
            self.assertIn("--retries=0", args)
        self.assertIn(r"tests/e2e/first\.spec\.ts$", browsers.browser_command(groups[1]))
        ids = [key for group in groups for key in group.ids]
        reports.verify_totals({"chromium": self.catalog}, {"chromium": ids})
        for faulty in (ids[:-1], ids + ids[:1], ids + ["extra"]):
            with self.assertRaises(RuntimeError):
                reports.verify_totals({"chromium": self.catalog}, {"chromium": faulty})

    def test_all_engines_use_the_checked_build_except_for_explicit_development_probes(self):
        catalog = {
            "scan": ("scanner-focus.spec.ts", []),
            "chart": ("dashboard-performance.spec.ts", []),
            "print": ("intake-print-layout.spec.ts", []),
            "login": ("desktop-compat.spec.ts", ["compat-desktop-login-1180"]),
            "dates": ("date-column-filters.spec.ts", ["compat-date-tree-keyboard"]),
        }
        for engine in browsers.ALL_ENGINES:
            with self.subTest(engine=engine):
                groups = list(reports.groups(engine, catalog, True))
                expected = {"scan", "chart", "print"}
                self.assertEqual({key for group in groups if not group.built for key in group.ids}, expected)
                built = {key for group in groups if group.built for key in group.ids}
                self.assertEqual(built, catalog.keys() - expected)
                development = list(reports.groups(engine, catalog, False))
                self.assertTrue(all(not group.built for group in development))
                self.assertCountEqual([key for group in development for key in group.ids], catalog.keys())

    def test_persistent_receipts_never_share_a_database_with_list_or_other_receipt_checks(self):
        catalog = {
            "report": ("husbandry.spec.ts", []),
            "partial": ("quantity-purchase.spec.ts", []),
            "history": ("intake-split-delivery.spec.ts", []),
            "order": ("intake-default-order.spec.ts", []),
            "selection": ("intake-cages-toolbar.spec.ts", []),
        }
        for built in (True, False):
            batches = list(reports.groups("chromium", catalog, built))
            self.assertEqual(
                [group.ids for group in batches], [("report",), ("history",), ("partial",), ("order", "selection")]
            )
            self.assertTrue(all(group.built == built for group in batches))

    def test_filter_does_not_expand_to_full_and_empty_compat_selection_stays_empty(self):
        target = ["tests/e2e/first.spec.ts"]
        selected = reports.selected_cases("chromium", self.catalog, target)
        self.assertEqual(set(selected), {"one", "two"})
        self.assertEqual(reports.selected_cases("webkit", {}, target), {})
        with self.assertRaisesRegex(RuntimeError, "未发现"):
            reports.selected_cases("chromium", self.catalog, target + ["absent.spec.ts"])

    def test_changed_files_and_explicit_compatibility_smoke_are_selected_once(self):
        primary = ["first.spec.ts", "tests/e2e/scanner-focus.spec.ts"]
        smoke = ["tests/e2e/smoke.spec.ts", "first.spec.ts"]
        compat = {
            "one": self.catalog["one"],
            "smoke": ("smoke.spec.ts", ["compat-startup-motion"]),
            "unrelated": ("unrelated.spec.ts", ["compat-desktop-scanner"]),
        }
        selected = reports.selected_cases("chromium", self.catalog, primary, compat_targets=smoke)
        self.assertEqual(set(selected), {"one", "two", "probe"})
        for engine in ("webkit", "firefox"):
            with self.subTest(engine=engine):
                selected = reports.selected_cases(engine, compat, primary, compat_targets=smoke)
                self.assertEqual(set(selected), {"one", "smoke"})
                reports.verify_totals({engine: selected}, {engine: ["smoke", "one"]})
                with self.assertRaisesRegex(RuntimeError, "coverage"):
                    reports.verify_totals({engine: selected}, {engine: ["one"]})
                with self.assertRaisesRegex(RuntimeError, "absent.spec.ts"):
                    reports.selected_cases(engine, compat, primary, compat_targets=[*smoke, "absent.spec.ts"])

    def test_exact_sites_and_required_tags_are_unioned_with_whole_files(self):
        raw = report("chromium", self.catalog)
        raw["suites"][0]["specs"][1].update(line=1, column=9)
        targets, filters = browsers.browser_targets(
            ["first.spec.ts:1:9", "tests/e2e/first.spec.ts:1:9", "other.spec.ts"]
        )
        self.assertEqual(len(filters[targets[0]]), 1)
        catalog, positions, _ = reports.filter_catalog("chromium", raw, self.catalog, filters)
        selected = reports.selected_cases("chromium", catalog, targets)
        self.assertEqual(set(selected), {"two", "three"})
        group = next(reports.groups("chromium", selected, True))
        cli = browsers.browser_command(group, positions)
        self.assertIn(r"tests/e2e/first\.spec\.ts$:1:9", cli)
        self.assertNotIn(r"tests/e2e/first\.spec\.ts$", cli)
        self.assertIn(r"tests/e2e/other\.spec\.ts$", cli)
        with self.assertRaisesRegex(RuntimeError, "differs"):
            reports.verify_report(group, raw, selected)
        filters[targets[0]].append({"tag": "compat-one"})
        for engine in browsers.ALL_ENGINES:
            catalog = self.catalog if engine == "chromium" else {"one": self.catalog["one"]}
            current = raw if engine == "chromium" else report(engine, catalog)
            selected, positions, _ = reports.filter_catalog(engine, current, catalog, filters)
            self.assertEqual(selected, catalog)
            self.assertIn((1, 3), positions["first.spec.ts"])
        with self.assertRaisesRegex(RuntimeError, "未发现"):
            reports.filter_catalog("webkit", current, catalog, filters, strict_sites=True)
        filters[targets[0]].append({"line": 99, "column": 1})
        with self.assertRaisesRegex(RuntimeError, "未发现"):
            reports.filter_catalog("chromium", raw, self.catalog, filters)
        with self.assertRaisesRegex(RuntimeError, "必测"):
            reports.filter_catalog("webkit", report("webkit", {}), {}, filters)
        for args in (
            ["x.spec.ts:4"],
            ["x.spec.ts:0:3"],
            ["x.spec.ts", "x.spec.ts:1:3"],
            ["x.spec.ts:1:3", "x.spec.ts"],
        ):
            with self.assertRaises(RuntimeError):
                browsers.browser_targets(args)

    def test_parameter_rows_share_a_source_site_but_not_compatibility_or_cache_identity(self):
        path = "tests/e2e/first.spec.ts"
        raw = report("chromium", self.catalog)
        selector = {"line": 1, "column": 3}
        full, _, _ = reports.filter_catalog("chromium", raw, self.catalog, {path: [selector]})
        self.assertEqual(full, self.catalog)
        selector.update(variants=["one", "two"], selectedTitles=["two"])
        partial, _, excluded = reports.filter_catalog("chromium", raw, self.catalog, {path: [selector]})
        self.assertEqual(excluded["first.spec.ts"], ["one"])
        self.assertEqual(reports.selected_cases("chromium", partial, [path]), {"two": self.catalog["two"]})
        webkit = {"one": self.catalog["one"]}
        filtered, _, _ = reports.filter_catalog("webkit", report("webkit", webkit), webkit, {path: [selector]})
        self.assertFalse(filtered)

        def key(catalog):
            group = next(reports.groups("chromium", reports.selected_cases("chromium", catalog, [path]), True))
            return group.key(("same", {"first.spec.ts": "bytes"}), ["same"], catalog, {})

        self.assertNotEqual(key(full), key(partial))
        selector["variants"].append("missing")
        with self.assertRaisesRegex(RuntimeError, "计划不一致"):
            reports.filter_catalog("chromium", raw, self.catalog, {path: [selector]})

    def test_complete_catalog_requires_authoritative_compat_tags_and_existing_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            e2e = root / "tests/e2e"
            atomic_json(e2e / "compatibility-catalog.json", ["@compat-one"])
            for file, _ in self.catalog.values():
                (e2e / file).touch()
            value = report("chromium", self.catalog)
            self.assertEqual(reports.catalog_cases(root, value, "chromium"), self.catalog)
            with self.assertRaisesRegex(RuntimeError, "Untagged"):
                reports.catalog_cases(root, report("webkit", self.catalog), "webkit")
            for bad_tags in ([], ["compat-one", "compat-one"], ["compat-not-in-catalog"]):
                invalid = copy.deepcopy(value)
                invalid["suites"][0]["specs"][0]["tags"] = bad_tags
                with self.assertRaises(RuntimeError):
                    reports.catalog_cases(root, invalid, "chromium")
            (e2e / "first.spec.ts").unlink()
            with self.assertRaises(RuntimeError):
                reports.catalog_cases(root, value, "chromium")

    def test_no_retry_skip_duplicate_wrong_engine_or_mislabelled_results(self):
        group = next(reports.groups("chromium", self.catalog, False))
        raw = report(group.engine, self.catalog)
        self.assertEqual(reports.verify_report(group, raw, self.catalog), list(group.ids))
        for path, value in (
            (("config", "workers"), 2),
            (("config", "projects", 0, "name"), "firefox"),
            (("config", "projects", 0, "retries"), 1),
            (("config", "shard"), {"current": 1, "total": 2}),
            (("stats", "skipped"), 1),
            (("stats", "unexpected"), 1),
            (("stats", "flaky"), 1),
            (("suites", 0, "specs", 0, "id"), "missing"),
            (("suites", 0, "specs", 0, "id"), "two"),
            (("suites", 0, "specs", 0, "file"), "other.spec.ts"),
            (("suites", 0, "specs", 0, "tags"), []),
            (("suites", 0, "specs", 0, "tests", 0, "results", 0, "retry"), 1),
            (("suites", 0, "specs", 0, "tests", 0, "results", 0, "error"), "broken"),
        ):
            changed = copy.deepcopy(raw)
            cursor = changed
            for item in path[:-1]:
                cursor = cursor[item]
            cursor[path[-1]] = value
            with self.subTest(path=path), self.assertRaises(RuntimeError):
                reports.verify_report(group, changed, self.catalog)


class BrowserReuseTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.cache = self.root / "cache"
        self.state = self.root / "state"
        self.catalog = {"one": ("scanner-focus.spec.ts", []), "two": ("other.spec.ts", ["compat-a"])}
        self.runner = Mock(repo=self.root)
        self.runner.guard_lock = threading.Lock()
        self.runner.guard.check.return_value = True

        def run_preflight(command, log, **_):
            self.assertEqual(command[-1], "--check-host")
            log.parent.mkdir(parents=True, exist_ok=True)
            log.write_text("validated")
            atomic_json(log.with_name("command-cleanup.json"), {"complete": True, "remaining": []})

        self.runner.run.side_effect = run_preflight
        self.calls = []
        self.fail_group = None
        self.fingerprint = "source-a"
        self.contents = {file: "original" for file, _ in self.catalog.values()}

    def test_packing_snapshot_preserves_group_identity_and_orders_longest_first(self):
        catalog = {"chromium": {key: (f"{key}.spec.ts", []) for key in "abcd"}}
        history = {f"chromium/{key}": value for key, value in zip("abcd", [100, 90, 60, 10], strict=True)}

        def plan(fingerprint):
            return browsers.plan_groups(self.runner, self.cache, self.state, catalog, True, fingerprint)

        with (
            patch.object(browsers, "worker_budget", return_value={"workers": 2}) as budget,
            patch.object(browsers, "browser_history", return_value=history) as hints,
        ):
            planned, seconds = plan("v1")
            self.assertEqual([seconds[group] for group in planned], [150, 110])
            self.assertEqual([group.ids for group in planned], [("b", "c"), ("a", "d")])
            budget.return_value = {"workers": 1}
            self.assertEqual(plan("v1"), (planned, seconds))
            hints.assert_called_once()
            self.assertEqual(len(plan("v2")[0]), 1)

    def test_only_verified_local_passing_results_are_used_for_timing(self):
        self.run_groups("historical")
        path = self.state / "historical/browser-results.json"
        summary = json.loads(path.read_text())
        selected = {"chromium": self.catalog}

        def history():
            return reports.browser_history(self.state, selected, True)

        self.assertEqual(history(), {"chromium/one": 0.012, "chromium/two": 0.012})
        self.assertEqual(reports.browser_history(self.state, selected, False), {"chromium/one": 0.012})
        summary["groups"][0]["status"] = "reused"
        atomic_json(path, summary)
        self.assertEqual(history(), {"chromium/two": 0.012})
        row = summary["groups"][1]
        raw = Path(row["report"])
        contents = json.loads(raw.read_text())
        raw.write_text(raw.read_text() + " ")
        self.assertEqual(history(), {})
        contents["stats"]["skipped"] = 1
        atomic_json(raw, contents)
        row["sha256"]["chromium/results.json"] = reports.digest(raw)
        atomic_json(path, summary)
        self.assertEqual(history(), {})
        path.write_text("{")
        self.assertEqual(history(), {})

    def run_groups(
        self,
        attempt,
        *,
        no_reuse=False,
        environment=None,
        engines=browsers.ALL_ENGINES,
        targets=(),
        compat_targets=(),
        case_targets=None,
        on_launch=None,
    ):
        def discover(repo, runner, directory, env, engine):
            values = self.catalog if engine == "chromium" else {"other": self.catalog["two"]}
            atomic_json(directory / "catalog" / (engine + ".json"), report(engine, values))
            (directory / "catalog" / (engine + ".log")).write_text("catalog")
            atomic_json(directory / "catalog" / (engine + "-cleanup.json"), {"complete": True, "remaining": []})
            return values

        def execute(runner, env, directory, port, group, command):
            self.calls.append((group.engine, group.built))
            if on_launch:
                on_launch(group, port, directory)
            if self.fail_group == (group.engine, group.built):
                raise RuntimeError("batch interrupted")
            catalog = self.catalog if group.engine == "chromium" else {"other": self.catalog["two"]}
            write_evidence(directory, group, catalog)

        with (
            patch.object(browsers, "browser_inputs", return_value=(self.fingerprint, self.contents)),
            patch.object(browsers, "discover", side_effect=discover),
            patch.object(browsers, "execute_group", side_effect=execute),
        ):
            return browsers.run_batches(
                self.runner,
                environment or {},
                self.state / attempt,
                self.cache,
                engines,
                use_build=True,
                no_reuse=no_reuse,
                targets=targets,
                compat_targets=compat_targets,
                case_targets=case_targets,
            )

    def test_case_targets_drive_execution_and_summary_without_broadening_on_resume(self):
        self.catalog["another"] = ("other.spec.ts", [])
        path = "tests/e2e/other.spec.ts"
        filters = {path: [{"line": 1, "column": 3, "variants": ["two", "another"], "selectedTitles": ["two"]}]}
        for attempt in ("narrow", "resume"):
            result = self.run_groups(attempt, engines=("chromium",), targets=[path], case_targets=filters)
            self.assertEqual(result["chromium"]["verified"], 1)
            summary = json.loads((self.state / attempt / "browser-results.json").read_text())
            self.assertEqual(summary["case_targets"], filters)
            group = summary["groups"][0]
            self.assertEqual(group["ids"], ["two"])
            self.assertIn(r"tests/e2e/other\.spec\.ts$:1:3", group["command"])
            self.assertEqual(Path(group["command"][-1]).read_text(), "other.spec.ts › another\n")
        self.assertEqual(len(self.calls), 1)
        result = self.run_groups("wide", engines=("chromium",), targets=[path])
        self.assertEqual(result["chromium"]["verified"], 2)
        self.assertEqual(len(self.calls), 2)

    def test_compatibility_only_locations_still_require_an_explicit_smoke(self):
        path = "tests/e2e/other.spec.ts"
        filters = {path: [{"line": 1, "column": 3}]}
        args = {"engines": ("webkit",), "targets": [path], "case_targets": filters}
        with self.assertRaisesRegex(RuntimeError, "兼容冒烟"):
            self.run_groups("no-smoke", **args)
        with self.assertRaisesRegex(RuntimeError, "选定的测试文件"):
            self.run_groups("outside", **{**args, "targets": ["other-path.spec.ts"]}, compat_targets=[path])
        result = self.run_groups("smoke", **args, compat_targets=[path])
        self.assertEqual(result, {"webkit": {"selected": 1, "verified": 1, "reused": 0}})
        summary = json.loads((self.state / "smoke/browser-results.json").read_text())
        self.assertIn(r"tests/e2e/other\.spec\.ts$:1:3", summary["groups"][0]["command"])

    def test_linux_preflight_precedes_the_first_browser_fingerprint(self):
        with (
            patch.object(browsers.os, "uname", return_value=Mock(sysname="Linux")),
            patch.object(browsers, "browser_inputs", side_effect=RuntimeError("fingerprint")),
            self.assertRaisesRegex(RuntimeError, "fingerprint"),
        ):
            browsers.run_batches(self.runner, {}, self.state, self.cache)
        calls = self.runner.run.call_args_list
        self.assertEqual(
            [call.kwargs["env"]["CAGELEDGER_MANAGED_COMPAT_ENGINE"] for call in calls], ["chromium", "webkit"]
        )
        self.assertTrue(all(call.args[0][-1] == "--check-host" for call in calls))
        self.assertNotEqual(calls[0].args[1], calls[1].args[1])
        summary = json.loads((self.state / "browser-results.json").read_text())
        self.assertEqual(summary["status"], "failed")
        reports.verify_files(summary)
        calls[0].args[1].write_text("changed")
        with self.assertRaisesRegex(RuntimeError, "preflight evidence"):
            reports.verify_files(summary)

    def test_ordinary_catalog_excludes_inherited_mobile_and_desktop_capture_flags(self):
        with patch.object(browsers, "browser_inputs", side_effect=RuntimeError("fingerprint")) as fingerprint:
            with self.assertRaisesRegex(RuntimeError, "fingerprint"):
                browsers.run_batches(
                    self.runner,
                    {"UI_MOBILE_CAPTURE": "1", "UI_DESKTOP_CAPTURE": "1", "TZ": "UTC"},
                    self.state,
                    self.cache,
                )
        self.assertEqual(fingerprint.call_args.args[1], {"TZ": "UTC"})

    def test_failed_preflight_records_engine_before_discovery(self):
        self.runner.run.side_effect = RuntimeError("missing dependencies")
        with (
            patch.object(browsers.os, "uname", return_value=Mock(sysname="Linux")),
            self.assertRaisesRegex(RuntimeError, "dependencies"),
        ):
            self.run_groups("blocked")
        summary = json.loads((self.state / "blocked/browser-results.json").read_text())
        self.assertEqual(summary["preflight"]["chromium"]["status"], "failed")
        self.assertEqual(summary["status"], "failed")
        self.assertFalse(summary["catalogs"])
        self.assertFalse(self.calls)

    def test_capacity_drop_drains_existing_groups_before_dispatch_and_recovers(self):
        active = {}
        starts = []
        queue = [reports.Group("chromium", True, (f"{n}.spec.ts",), (str(n),)) for n in range(5)]

        def start(pool, group, budget):
            future = active[group] = Future()
            starts.append((budget["workers"], len(active)))
            if group in (queue[1], queue[2], queue[4]):
                future.set_result(None)
            return future

        def finish(group, future):
            self.assertIs(active.pop(group), future)
            if active:
                next(iter(active.values())).set_result(None)

        budgets = [{"workers": n} for n in (2, 1, 1, 2)]
        with patch.object(parallel, "worker_budget", side_effect=budgets):
            parallel.schedule_groups(self.runner, queue, start, finish)
        self.assertEqual(starts, [(2, 1), (2, 2), (1, 1), (2, 1), (2, 2)])
        self.assertFalse(active)

    def test_exclusive_groups_leave_no_other_group_in_flight(self):
        catalog = {
            "first": ("husbandry.spec.ts", []),
            "timing": ("ui-performance.spec.ts", []),
            "probe": ("scanner-focus.spec.ts", []),
            "last": ("other.spec.ts", []),
        }
        groups = list(reports.groups("chromium", catalog, True))
        self.assertEqual([group.exclusive for group in groups], [False, True, True, False])
        events = []

        def start(pool, group, budget):
            events.append("start")
            return pool.submit(lambda: None)

        with patch.object(parallel, "worker_budget", return_value={"workers": 3}):
            parallel.schedule_groups(self.runner, groups, start, lambda *_: events.append("finish"))
        self.assertEqual(events, ["start", "finish"] * 4)

    def test_dispatch_error_still_collects_running_peer(self):
        groups = [reports.Group("chromium", True, (name,), (name,)) for name in ("one", "two", "three")]
        peer = Future()
        finish = Mock()

        def start(pool, group, budget):
            if group == groups[0]:
                return peer
            peer.set_result(None)
            raise OSError("cannot prepare report")

        with patch.object(parallel, "worker_budget", return_value={"workers": 2}), self.assertRaises(OSError):
            parallel.schedule_groups(self.runner, groups, start, finish)
        finish.assert_called_once_with(groups[0], peer)

    def test_built_groups_overlap_but_dev_probes_and_timing_tests_are_exclusive(self):
        self.catalog["timing"] = ("ui-performance.spec.ts", [])
        self.contents["ui-performance.spec.ts"] = "original"
        launched = []
        gate = threading.Barrier(2, timeout=5)

        def overlap(group, port, directory):
            launched.append((group.engine, port, directory))
            if group.engine in {"chromium", "firefox"} and not group.exclusive:
                gate.wait()

        with patch("verification_parallel.worker_budget", return_value={"workers": 2}):
            totals = self.run_groups("parallel", on_launch=overlap)
        summary = json.loads((self.state / "parallel/browser-results.json").read_text())
        self.assertEqual(summary["peak_groups"], 2)
        self.assertEqual(len({port for _, port, _ in launched}), 5)
        self.assertEqual(len({path for _, _, path in launched}), 5)
        self.assertEqual([row[0] for row in launched[:2]], ["chromium", "chromium"])
        self.assertEqual(sum(row["verified"] for row in totals.values()), 5)
        self.assertTrue(all("--workers=1" in row["command"] for row in summary["groups"]))
        reports.verify_files(summary)

    def test_failed_parallel_group_drains_its_peer_without_starting_another(self):
        gate = threading.Barrier(2, timeout=5)
        self.fail_group = ("chromium", True)
        with (
            patch("verification_parallel.worker_budget", return_value={"workers": 2}),
            self.assertRaisesRegex(RuntimeError, "interrupted"),
        ):
            self.run_groups("fail", on_launch=lambda group, *_: gate.wait() if group.built else None)
        summary = json.loads((self.state / "fail/browser-results.json").read_text())
        self.assertEqual(summary["status"], "failed")
        self.assertEqual([g["status"] for g in summary["groups"]], ["passed", "failed", "passed"])
        self.assertEqual(summary["groups"][1]["name"], "chromium-02")
        self.fail_group = None
        self.calls.clear()
        self.run_groups("resume")
        self.assertEqual(self.calls, [("chromium", True), ("webkit", True)])

    def test_untagged_business_change_runs_the_selected_webkit_smoke_without_firefox(self):
        self.assertEqual(browsers.ENGINES, ("chromium", "webkit"))
        targets = ["tests/e2e/scanner-focus.spec.ts"]
        smoke = ["other.spec.ts"]
        totals = self.run_groups("targeted", engines=browsers.ENGINES, targets=targets, compat_targets=smoke)
        self.assertEqual(self.calls, [("chromium", False), ("webkit", True)])
        self.assertEqual(totals["webkit"], {"selected": 1, "verified": 1, "reused": 0})
        summary = json.loads((self.state / "targeted/browser-results.json").read_text())
        self.assertEqual(summary["targets"], targets)
        self.assertEqual(summary["compat_targets"], smoke)
        self.assertEqual(set(summary["catalogs"]), {"chromium", "webkit"})
        self.assertEqual([g["ids"] for g in summary["groups"]], [["one"], ["other"]])
        reports.verify_files(summary)
        self.calls.clear()
        self.run_groups("repeat", engines=browsers.ENGINES, targets=targets, compat_targets=smoke)
        self.assertEqual(self.calls, [])
        self.run_groups("extended", targets=targets, compat_targets=smoke, no_reuse=True)
        self.assertEqual(self.calls, [("chromium", False), ("firefox", True), ("webkit", True)])

    def test_bad_engine_or_unmatched_smoke_fails_before_launch(self):
        for engines in ((), ("chrome",), ("webkit", "webkit"), ("chromium",), browsers.ENGINES):
            with self.subTest(engines=engines), self.assertRaises(RuntimeError):
                self.run_groups(
                    "invalid", engines=engines, targets=["scanner-focus.spec.ts"], compat_targets=["missing.spec.ts"]
                )
        self.assertEqual(self.calls, [])

    def test_rendering_overrides_invalidate_only_the_affected_engines(self):
        self.run_groups("baseline")
        self.calls.clear()
        webkit = {"WEBKIT_SKIA_GPU_PAINTING_THREADS": "1"}
        self.run_groups("webkit", environment=webkit)
        self.assertEqual(self.calls, [("webkit", True)])
        self.calls.clear()
        self.run_groups("same", environment={**webkit, "TMPDIR": "/other-scratch"})
        self.assertEqual(self.calls, [])
        self.run_groups("firefox", environment={**webkit, "MOZ_WEBRENDER": "1"})
        self.assertEqual(self.calls, [("firefox", True)])
        self.calls.clear()
        software = {**webkit, "LP_NUM_THREADS": "4"}
        self.run_groups("software", environment=software)
        self.assertEqual(self.calls, [("chromium", False), ("chromium", True), ("firefox", True), ("webkit", True)])
        self.calls.clear()
        self.run_groups("software-changed", environment={**software, "LP_NUM_THREADS": "2"})
        self.assertEqual(len(self.calls), 4)
        self.calls.clear()
        self.run_groups("restore")
        self.assertEqual(self.calls, [])

    def test_resume_only_completed_groups_and_rehash_all_evidence(self):
        self.fail_group = ("firefox", True)
        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            self.run_groups("first")
        summary = json.loads((self.state / "first/browser-results.json").read_text())
        self.assertEqual(summary["status"], "failed")
        self.assertEqual([g["status"] for g in summary["groups"]], ["passed", "passed", "failed"])
        failed = summary["groups"][-1]
        self.assertGreaterEqual(failed["elapsed_seconds"], 0)
        self.assertEqual(Path(failed["directory"]), self.state / "first" / failed["name"])
        self.fail_group = None
        self.calls.clear()
        result = self.run_groups("resume")
        self.assertEqual(result["chromium"], {"selected": 2, "verified": 2, "reused": 2})
        self.assertEqual(self.calls, [("firefox", True), ("webkit", True)])
        self.calls.clear()
        totals = self.run_groups("warm")
        self.assertEqual(self.calls, [])
        self.assertEqual(sum(r["reused"] for r in totals.values()), 4)
        # A whitespace-only change preserves the apparent result but not the trusted digest.
        path = Path(summary["groups"][1]["report"])
        path.write_text(path.read_text() + " ")
        self.run_groups("altered")
        self.assertEqual(self.calls, [("chromium", True)])
        self.calls.clear()
        self.fingerprint = "source-b"
        self.run_groups("changed")
        self.assertEqual(len(self.calls), 4)
        self.calls.clear()
        self.run_groups("forced", no_reuse=True)
        self.assertEqual(len(self.calls), 4)
        self.runner.guard.admit.assert_not_called()

    def test_changed_spec_invalidates_its_groups_across_engines_but_keeps_independent_checks(self):
        self.run_groups("cold")
        self.calls.clear()
        self.contents["other.spec.ts"] = "changed"
        self.run_groups("edited")
        self.assertEqual(self.calls, [("chromium", True), ("firefox", True), ("webkit", True)])
        self.calls.clear()
        self.contents["scanner-focus.spec.ts"] = "changed"
        self.run_groups("edit-probe")
        self.assertEqual(self.calls, [("chromium", False)])

    def test_checked_output_and_shared_sources_stay_in_every_group_key(self):
        path = self.root / "tests/e2e/other.spec.ts"
        path.parent.mkdir(parents=True)
        path.write_text("first")
        receipt = {"inputs": {"source": "v1", "node": "node"}, "outputs": {"app.js": "v1"}}
        with (
            patch.object(browsers.verification_cache, "inputs", return_value="shared") as shared,
            patch.object(browsers, "browser_installations", return_value=[]),
            patch.object(browsers, "rendering_paths", return_value=[self.root / "fonts"]),
            patch.object(browsers.frontend_build, "validate", return_value=receipt) as validate,
        ):

            def fingerprint():
                return browsers.browser_inputs(self.root, {}, ("chromium",), True)

            base, files = fingerprint()
            path.write_text("edited")
            receipt["inputs"]["source"] = "v2"
            same, changed = fingerprint()
            self.assertEqual(base, same)
            self.assertNotEqual(files, changed)
            font = self.root / "fonts" / "fallback.ttf"
            font.parent.mkdir()
            font.write_bytes(b"first")
            with_font = fingerprint()[0]
            self.assertNotEqual(base, with_font)
            font.write_bytes(b"other")
            self.assertNotEqual(with_font, fingerprint()[0])
            font.unlink()
            font.parent.rmdir()
            self.assertEqual(base, fingerprint()[0])
            receipt["outputs"]["app.js"] = "v2"
            self.assertNotEqual(base, fingerprint()[0])
            receipt["outputs"]["app.js"] = "v1"
            shared.return_value = "shared-v2"
            self.assertNotEqual(base, fingerprint()[0])
            validate.side_effect = RuntimeError("stale build")
            with self.assertRaisesRegex(RuntimeError, "stale build"):
                fingerprint()

    def test_a_forced_failure_never_leaves_old_success_usable(self):
        self.run_groups("cold")
        self.fail_group = ("chromium", False)
        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            self.run_groups("forced", no_reuse=True)
        self.fail_group = None
        self.calls.clear()
        self.run_groups("again")
        self.assertEqual(self.calls, [("chromium", False)])

    def test_artifacts_reject_missing_cleanup_and_symlinks(self):
        group = next(reports.groups("chromium", self.catalog, False))
        run = self.state / "first"
        write_evidence(run, group, self.catalog)
        evidence = reports.inspect_group(run, group, self.catalog)
        reports.save_group(self.cache, "key", run, evidence)

        def cached():
            return reports.lookup_group(self.cache, "key", self.state, group, self.catalog)

        self.assertIsNotNone(cached())
        log = run / "command.log"
        log.rename(run / "old")
        log.symlink_to(run / "old")
        self.assertIsNone(cached())
        log.unlink()
        (run / "old").rename(log)
        self.assertIsNotNone(cached())
        atomic_json(run / "command-cleanup.json", {"complete": False, "remaining": [456]})
        self.assertIsNone(cached())
        (self.cache / "key.json").write_text("{")
        self.assertIsNone(cached())

    def test_catalog_receipt_checks_full_hash_paths_and_authoritative_tags(self):
        e2e = self.root / "tests/e2e"
        atomic_json(e2e / "compatibility-catalog.json", ["@compat-a"])
        for name, _ in self.catalog.values():
            (e2e / name).touch()
        path = self.state / "first" / "catalog" / "chromium.json"
        atomic_json(path, report("chromium", self.catalog))
        log = path.with_suffix(".log")
        cleanup = path.with_name("chromium-cleanup.json")
        log.write_text("catalog")
        atomic_json(cleanup, {"complete": True, "remaining": []})
        receipt = {
            "fingerprint": "test",
            "path": str(path),
            "exit_code": 0,
            "sha256": reports.digest(path),
            "proof": {"log_sha256": reports.digest(log), "cleanup_sha256": reports.digest(cleanup)},
        }

        def lookup():
            return reports.lookup_catalog(self.cache, "test", self.state, self.root, "chromium")

        atomic_json(self.cache / "test.json", receipt)
        self.assertEqual(lookup(), (path, self.catalog))
        summary = {"catalogs": {"chromium": receipt}, "groups": []}
        reports.verify_files(summary)
        log.write_text("changed")
        with self.assertRaisesRegex(RuntimeError, "Catalog command evidence changed"):
            reports.verify_files(summary)
        self.assertIsNone(lookup())
        log.write_text("catalog")
        cleanup.unlink()
        self.assertIsNone(lookup())
        atomic_json(cleanup, {"complete": True, "remaining": []})
        self.assertEqual(lookup(), (path, self.catalog))
        atomic_json(e2e / "compatibility-catalog.json", ["@compat-new"])
        self.assertIsNone(lookup())
        atomic_json(e2e / "compatibility-catalog.json", ["@compat-a"])
        atomic_json(self.cache / "test.json", {**receipt, "exit_code": 1})
        self.assertIsNone(lookup())
        atomic_json(self.cache / "test.json", receipt)
        path.write_text(path.read_text() + " ")
        self.assertIsNone(lookup())

    def test_earlier_screenshot_is_required_through_final_group(self):
        group = next(reports.groups("chromium", self.catalog, False))
        run = self.state / "first"
        write_evidence(run, group, self.catalog)
        screenshot = run / "chromium" / "evidence.png"
        screenshot.write_bytes(b"fixture")
        path = run / reports.evidence_files(group)[0]
        content = json.loads(path.read_text())
        result = content["suites"][0]["specs"][0]["tests"][0]["results"][0]
        result["attachments"] = [{"path": str(screenshot)}]
        atomic_json(path, content)
        evidence = reports.inspect_group(run, group, self.catalog)
        reports.save_group(self.cache, "key", run, evidence)
        summary = {"catalogs": {}, "groups": [evidence]}
        reports.verify_files(summary)
        screenshot.write_bytes(b"changed")
        with self.assertRaisesRegex(RuntimeError, "evidence changed"):
            reports.verify_files(summary)
        self.assertIsNone(reports.lookup_group(self.cache, "key", self.state, group, self.catalog))
        screenshot.unlink()
        with self.assertRaisesRegex(RuntimeError, "attachment"):
            reports.inspect_group(run, group, self.catalog)

    def test_pressure_stops_next_group_before_launch(self):
        self.runner.guard.check.return_value = False
        self.runner.guard.reason = "insufficient headroom"
        group = next(reports.groups("chromium", self.catalog, True))
        with self.assertRaisesRegex(RuntimeError, "headroom"):
            browsers.execute_group(self.runner, {}, self.state, 5713, group, [])
        self.runner.run.assert_not_called()
