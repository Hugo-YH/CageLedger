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
        self.directory = Path(temporary.name)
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

    def test_binding_ignores_only_a_commit_of_previously_verified_content(self):
        plan = {"head": self.source["revision"], "base_commit": "b" * 40, "image": {"scenarios": self.scenarios}}
        record = {"plan": {**plan, "head": "c" * 40}, "status": "completed", "source": "source-hash"}
        path = self.directory / "results.json"
        path.write_text(json.dumps(record))
        smoke.validate_selection(plan, self.source, path, "source-hash")
        for data in (
            {"source": "changed"},
            {"status": "failed"},
            {"plan": {**plan, "image": {"scenarios": ["core"]}}},
            {"plan": {**plan, "base_commit": "other"}},
        ):
            path.write_text(json.dumps({**record, **data}))
            with self.assertRaises(RuntimeError):
                smoke.validate_selection(plan, self.source, path, "source-hash")

    def test_only_owned_builder_is_removed_even_after_failure(self):
        runner = Mock()
        ok = SimpleNamespace(returncode=0, stdout="fuse-overlayfs")
        with (
            patch.object(smoke.builder, "docker", side_effect=[SimpleNamespace(returncode=1), ok, ok]) as docker,
            patch.object(smoke.builder, "create_builder") as create,
        ):
            with (
                self.assertRaisesRegex(RuntimeError, "failed check"),
                smoke.temporary_builder(runner, self.directory, {}) as name,
            ):
                raise RuntimeError("failed check")
            create.assert_called_once_with(name, fuse=True)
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
