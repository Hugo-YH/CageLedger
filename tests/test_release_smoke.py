"""Image checks must stay aligned with the release plan and the archived revision."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

import release_smoke as smoke
import verification_release as verification
from verification_image import image_plan
from verification_impact import areas_for


class ImageScopeTests(unittest.TestCase):
    def select(self, *paths):
        return image_plan({"scope": "affected"}, {p: sorted(areas_for(p)) for p in paths})["scenarios"]

    def test_no_unrelated_legacy_receipt_or_upload_tasks(self):
        self.assertEqual(self.select("src/react/version.ts", "src/styles/features/husbandry.css"), ["core"])
        self.assertEqual(self.select("server_app/domains/husbandry/monthly_cages.py"), ["core", "monthly"])
        self.assertEqual(self.select("server_app/domains/husbandry/reports.py"), ["core", "reports"])
        self.assertEqual(self.select("server_app/pdf/quantity_document.py"), ["core", "monthly"])
        for module in ("ledger", "report_daily", "projection", "workbook", "repository", "routes"):
            self.assertEqual(self.select(f"server_app/domains/husbandry/{module}.py"), ["core", "monthly", "reports"])
        self.assertEqual(self.select("server_app/web/intake_ai.py"), ["core", "upload"])
        self.assertEqual(self.select("server_app/domains/intake/recognition_uploads.py"), ["core", "upload"])
        for path in (
            "domains/intake/arrival_rounds",
            "domains/state/intake_commands",
            "repositories/intake_codes",
            "repositories/intake_transactions",
        ):
            self.assertEqual(self.select(f"server_app/{path}.py"), ["core", "receipts"])

    def test_mixed_plans_union_distinct_scenarios_and_full_is_explicit(self):
        self.assertEqual(
            self.select(
                "server_app/domains/intake/arrival_rounds.py",
                "server_app/web/intake_ai.py",
                "server_app/domains/husbandry/monthly_cages.py",
            ),
            ["core", "monthly", "receipts", "upload"],
        )
        plan = image_plan({"scope": "full", "reasons": ["unmapped"]}, {})
        self.assertEqual(plan["scenarios"], sorted(smoke.SCENARIOS))
        self.assertEqual(plan["reasons"]["receipts"], ["unmapped"])


class SmokeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name).resolve()
        self.source = {"app_version": "4.1.0", "revision": "a" * 40, "app_build": 5}
        self.scenarios = ["core", "monthly"]

    def test_mounts_only_the_probe_and_runs_network_isolated_without_shell_interpolation(self):
        recipe = smoke.dockerfile(self.source, self.scenarios)
        self.assertIn("FROM release-image AS smoke", recipe)
        self.assertIn("RUN --network=none --mount=type=bind", recipe)
        args = json.loads(recipe.split(",ro ", 1)[1])
        self.assertEqual([args[i + 1] for i, arg in enumerate(args) if arg == "--scenario"], self.scenarios)
        self.assertIn(self.source["revision"], args)
        for invalid in ([], ["monthly"], ["core", "typo"]):
            with self.assertRaises(RuntimeError):
                smoke.dockerfile(self.source, invalid)

    def test_evidence_must_match_the_only_probe_result_and_all_selected_scenarios(self):
        log = self.directory / "command.log"
        valid = dict(
            status="passed",
            platform="linux/arm64",
            revision=self.source["revision"],
            version="4.1.0",
            build=5,
            scenarios=self.scenarios,
            temporary_directory_removed=True,
            home_docs_login=True,
            assets_verified=True,
            anonymous_bootstrap=401,
            monthly_cages={"cageDays": 3514},
        )
        marker = "#8 1.0 " + smoke.MARKER
        line = marker + json.dumps(valid) + "\n"
        log.write_text(line)
        self.assertEqual(smoke.evidence(log, self.source, self.scenarios), valid)
        for bad in (
            {"revision": "b" * 40},
            {"build": 6},
            {"temporary_directory_removed": False},
            {"platform": "linux/amd64"},
            {"scenarios": ["core"]},
            {"unique_codes": 36},
            {"monthly_cages": None},
        ):
            log.write_text(marker + json.dumps({**valid, **bad}))
            with self.subTest(bad=bad), self.assertRaises(RuntimeError):
                smoke.evidence(log, self.source, self.scenarios)
        for unexpected in ("", line + line):
            log.write_text(unexpected)
            with self.assertRaises(RuntimeError):
                smoke.evidence(log, self.source, self.scenarios)

    def command(self, name, command, output="ok"):
        log = self.directory / name / "command.log"
        smoke.atomic_json(log.with_name("command-cleanup.json"), {"complete": True, "remaining": []})
        log.write_text(output)
        return {"command": command, "status": "passed", "evidence": str(log), "proof": smoke.command_proof(log)}

    def selection(self, **changes):
        plan = {
            "head": self.source["revision"],
            "base_commit": "b" * 40,
            "scope": "affected",
            "changed": [],
            "image": {"scenarios": self.scenarios},
            **changes,
        }
        record = {
            "plan": plan,
            "handoff": {"ref": "refs/heads/main", "head": plan["head"], "confirmed": True},
            "status": "completed",
            "source": "source-hash",
            "scope": "affected",
            "daily": False,
            "engines": [],
            "targets": plan.get("browser", []),
            "steps": [self.command("static", ["npm", "run", "check:architecture", "--", "--enforce"])],
        }
        return plan, record

    def test_binding_ignores_only_a_commit_of_previously_verified_content(self):
        plan, record = self.selection()
        path = self.directory / "results.json"
        path.write_text(json.dumps(record))
        smoke.validate_selection(plan, self.source, path, "source-hash")
        prior = "c" * 40
        path.write_text(
            json.dumps({**record, "plan": {**plan, "head": prior}, "handoff": {**record["handoff"], "head": prior}})
        )
        with patch.object(verification, "command", return_value=prior) as git:
            smoke.validate_selection(plan, self.source, path, "source-hash")
            self.assertEqual(git.call_args.args[0], ["git", "merge-base", prior, plan["head"]])
            git.return_value = "d" * 40
            with self.assertRaisesRegex(RuntimeError, "交接提交"):
                smoke.validate_selection(plan, self.source, path, "source-hash")
        for data in (
            {"handoff": None},
            {"handoff": {**record["handoff"], "head": prior}},
            {"handoff": {**record["handoff"], "ref": "refs/heads/beta"}},
            {"handoff": {**record["handoff"], "confirmed": False}},
            {"source": "changed"},
            {"status": "failed"},
            {"scope": "check"},
            {"daily": True},
            {"steps": []},
            {"steps": [*record["steps"], *record["steps"]]},
            {"steps": [{**record["steps"][0], "status": "failed"}]},
            {"steps": [{**record["steps"][0], "command": ["npm", "run", "typecheck"]}]},
            {"targets": ["other.spec.ts"]},
            {"engines": ["chromium"]},
            {"plan": {**plan, "image": {"scenarios": ["core"]}}},
            {"plan": {**plan, "base_commit": "other"}},
        ):
            path.write_text(json.dumps({**record, **data}))
            with self.assertRaises(RuntimeError):
                smoke.validate_selection(plan, self.source, path, "source-hash")
        path.write_text(json.dumps(record))
        Path(record["steps"][0]["evidence"]).write_text("changed")
        with self.assertRaises(RuntimeError):
            smoke.validate_selection(plan, self.source, path, "source-hash")

    def test_blocked_and_empty_scopes_cannot_attest_a_release(self):
        path = self.directory / "results.json"
        for scope in ("blocked", "clean"):
            plan, record = self.selection(scope=scope)
            smoke.atomic_json(path, record)
            with self.assertRaises(RuntimeError):
                smoke.validate_selection(plan, self.source, path, "source-hash")
        # Without a source receipt the image can still be inspected independently.
        smoke.validate_selection(plan, self.source, None, "source-hash")
        with self.assertRaises(RuntimeError):
            smoke.validate_selection({**plan, "scope": "blocked"}, self.source, None, "source-hash")

    def test_image_diagnostics_stay_local_but_a_bound_release_checks_remote_main_before_building(self):
        with (
            patch.object(smoke, "host_task_lock"),
            patch.object(smoke, "source_identity", return_value={**self.source, "branch": "beta"}) as identity,
            patch.object(smoke, "release_plan", side_effect=RuntimeError("local plan")) as plan,
        ):
            with self.assertRaisesRegex(RuntimeError, "main"):
                smoke.verify_image(self.directory, verification=self.directory / "results.json")
            identity.assert_called_once_with(self.directory, check_remote=True)
            plan.assert_not_called()
            with self.assertRaisesRegex(RuntimeError, "local plan"):
                smoke.verify_image(self.directory)
            identity.assert_called_with(self.directory, check_remote=False)

    def test_actual_vitest_workers_must_match_the_budget_and_all_commands_are_required(self):
        plan, record = self.selection()
        path = self.directory / "results.json"
        job = ["node", "node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2"]
        step = self.command("vitest", job, "Tests 3 passed (3)\n")
        step.update(tests={"passed": 3, "skipped": 0}, parallelism={"workers": 2})
        planned = [record["steps"][0]["command"], [*job[:-1], "--maxWorkers=1"]]
        record["steps"].insert(0, step)
        with patch.object(verification.verify_local, "planned_commands", return_value=planned):
            smoke.atomic_json(path, record)
            smoke.validate_selection(plan, self.source, path, "source-hash")
            for changes in ({"tests": {"passed": 2, "skipped": 1}}, {"parallelism": {"workers": 1}}):
                smoke.atomic_json(path, {**record, "steps": [{**step, **changes}, record["steps"][1]]})
                with self.assertRaises(RuntimeError):
                    smoke.validate_selection(plan, self.source, path, "source-hash")
            smoke.atomic_json(path, {**record, "steps": [step]})
            with self.assertRaises(RuntimeError):
                smoke.validate_selection(plan, self.source, path, "source-hash")

    def test_browser_steps_must_cover_every_selected_engine_and_id(self):
        targets = ["tests/e2e/start.spec.ts"]
        plan, record = self.selection(browser=targets, compatibility=targets)
        path = self.directory / "results.json"
        catalog = self.directory / "catalog.json"
        catalog.write_text("{}")
        report = self.directory / "browser-results.json"
        engines = ["chromium", "webkit"]
        totals = {engine: {"selected": 1, "verified": 1, "reused": 0} for engine in engines}
        summary = {
            "status": "passed",
            "targets": targets,
            "compat_targets": targets,
            "case_targets": {},
            "engines": totals,
            "catalogs": {e: {"path": str(catalog), "count": 1, "exit_code": 0} for e in engines},
            "preflight": {e: {"status": "passed"} for e in engines},
            "groups": [
                {"engine": e, "ids": ["start"], "status": "passed", "built": True, "directory": str(self.directory / e)}
                for e in engines
            ],
        }
        record.update(engines=engines)
        record["steps"].append(self.command("build", ["npm", "run", "build:shared"]))
        entry = {"scope": "browsers", "status": "passed", "evidence": str(report), "engines": totals}
        record["steps"].append(entry)

        def write():
            smoke.atomic_json(report, summary)
            entry["sha256"] = smoke.digest(report)
            smoke.atomic_json(path, record)

        with (
            patch.object(verification.reports, "verify_files"),
            patch.object(verification.reports, "catalog_cases", return_value={"start": ("start.spec.ts", [])}),
            patch.object(verification.reports, "inspect_group", return_value={"ids": ["start"]}),
        ):
            write()
            smoke.validate_selection(plan, self.source, path, "source-hash")
            report.write_text(report.read_text() + " ")
            with self.assertRaises(RuntimeError):
                smoke.validate_selection(plan, self.source, path, "source-hash")
            summary["groups"].pop()
            write()
            with self.assertRaises(RuntimeError):
                smoke.validate_selection(plan, self.source, path, "source-hash")
            record["engines"] = ["chromium"]
            write()
            with self.assertRaises(RuntimeError):
                smoke.validate_selection(plan, self.source, path, "source-hash")

    def test_only_owned_builder_is_removed_even_after_failure(self):
        runner = Mock()
        ok = SimpleNamespace(returncode=0)
        with (
            patch.object(smoke.builder, "docker", side_effect=[SimpleNamespace(returncode=1), ok]) as docker,
            patch.object(smoke.builder, "create_builder") as create,
            patch.object(smoke.builder, "bootstrap") as bootstrap,
            patch.object(smoke.builder, "fuse_helper_command", return_value=["exec", "owned"]) as helper,
        ):
            with (
                self.assertRaisesRegex(RuntimeError, "failed check"),
                smoke.temporary_builder(runner, self.directory, {}) as name,
            ):
                raise RuntimeError("failed check")
            create.assert_called_once_with(name, fuse=True)
            bootstrap.assert_called_once_with(name, fuse=True)
            helper.assert_called_once_with(name)
            self.assertEqual(
                runner.run.call_args.args[0], ["docker", "--host=" + smoke.builder.SOCKET, "exec", "owned"]
            )
            self.assertTrue(name.startswith("cageledger-smoke-"))
            docker.assert_called_with("buildx", "rm", name, capture=True)
        with (
            patch.object(smoke.builder, "docker", return_value=ok) as docker,
            patch.object(smoke.builder, "create_builder") as create,
        ):
            with self.assertRaises(RuntimeError), smoke.temporary_builder(runner, self.directory, {}):
                self.fail("existing builder accepted")
            self.assertEqual(docker.call_count, 1)
            create.assert_not_called()
