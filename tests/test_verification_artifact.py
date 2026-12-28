"""An official upload must bind the archive to a complete source verification and live smoke log."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import verification_artifact as gate


class OfficialReceiptTests(unittest.TestCase):
    def test_ignores_current_tag_and_pre_releases(self):
        with patch.object(gate, "git", return_value="v1.2.3\nv1.2.2-rc1\nv1.2.1\n"):
            self.assertEqual(gate.prior_tag(None, "1.2.3"), "v1.2.1")

    def test_cannot_replace_smoke_with_diagnostics_or_stale_receipts(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp).resolve() / "repo"
            source = {"app_version": "1.0.2", "revision": "c" * 40, "app_build": 5}
            registry = {"archive_sha256": "sha256:fixed", "manifest": {"digest": "sha256:manifest"}}
            plan = {
                "base": "v1.0.1",
                "base_commit": "b" * 40,
                "scope": "affected",
                "head": source["revision"],
                "image": {"scenarios": ["core"]},
            }
            directory = repo.parent / "repo-arm64-smoke-state" / "1.0.2-sample"
            directory.mkdir(parents=True)
            path = directory / "result.json"
            (directory / "plan.json").write_text(json.dumps(plan))
            receipt = directory / "verification.json"
            receipt.write_text("receipt")
            log = directory / "command.log"
            probe = dict(
                status="passed",
                platform="linux/arm64",
                revision=source["revision"],
                version="1.0.2",
                build=5,
                scenarios=["core"],
                temporary_directory_removed=True,
                home_docs_login=True,
                assets_verified=True,
                anonymous_bootstrap=401,
            )
            log.write_text(gate.smoke.MARKER + json.dumps(probe))
            (directory / "command-cleanup.json").write_text('{"complete":true,"remaining":[]}')
            result = {
                **registry,
                **probe,
                "source": source,
                "proof": gate.command_proof(log),
                "probe_sha256": gate.digest(gate.smoke.PROBE),
                "verification_path": str(receipt),
                "verification_sha256": gate.digest(receipt),
            }
            with (
                patch.object(gate, "git", return_value=plan["base_commit"]),
                patch.object(gate, "prior_tag", return_value=plan["base"]),
                patch.object(gate, "release_plan", return_value=plan),
                patch.object(gate, "source_fingerprint", return_value="tree"),
                patch.object(gate.smoke, "validate_selection") as validate,
            ):
                with self.assertRaisesRegex(RuntimeError, "暂停"):
                    gate.require_smoke(repo, source, registry)
                path.write_text(json.dumps(result))
                self.assertEqual(gate.require_smoke(repo, source, registry), path)
                validate.assert_called_once_with(plan, source, receipt, "tree", repo=repo)
                for key in (
                    "manifest",
                    "archive_sha256",
                    "verification_path",
                    "verification_sha256",
                    "proof",
                    "revision",
                ):
                    path.write_text(json.dumps({k: v for k, v in result.items() if k != key}))
                    with self.subTest(key=key), self.assertRaisesRegex(RuntimeError, "暂停"):
                        gate.require_smoke(repo, source, registry)
                path.write_text(json.dumps(result))
                log.write_text("truncated")
                with self.assertRaisesRegex(RuntimeError, "日志"):
                    gate.require_smoke(repo, source, registry)
