"""Cloud verification pins a candidate without giving test jobs remote access."""

import os
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import verification_cloud as cloud

REF = "refs/heads/main"


class HandoffTests(unittest.TestCase):
    def test_live_ref_moves_without_fetching_or_changing_the_local_checkout(self):
        with tempfile.TemporaryDirectory() as temporary:
            origin = Path(temporary) / "source"
            checkout = Path(temporary) / "checkout"

            def git(repo, *args):
                return subprocess.check_output(
                    ["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", *args],
                    cwd=repo,
                    text=True,
                    stderr=subprocess.PIPE,
                ).strip()

            git(temporary, "init", "-q", "-b", "main", str(origin))
            git(origin, "commit", "-q", "--allow-empty", "-m", "handoff")
            git(temporary, "clone", "-q", "-o", "gitea", str(origin), str(checkout))
            head = git(checkout, "rev-parse", "HEAD")
            cloud.check_handoff(checkout, REF, head)
            (origin / "AGENTS.md").write_text("edited instructions")
            git(origin, "add", "AGENTS.md")
            git(origin, "commit", "-q", "-m", "documentation")
            moved = git(origin, "rev-parse", "HEAD")
            with self.assertRaisesRegex(RuntimeError, moved):
                cloud.check_handoff(checkout, REF, head)
            self.assertEqual(git(checkout, "rev-parse", "HEAD"), head)
            self.assertEqual(git(checkout, "rev-parse", "gitea/main"), head)
            with self.assertRaisesRegex(RuntimeError, "HEAD"):
                cloud.check_handoff(checkout, REF, moved)

    def test_wrong_handoff_and_failed_or_ambiguous_queries_never_launch_checks(self):
        head = "1" * 40
        with (
            patch.object(cloud, "git", side_effect=lambda repo, *args: "main" if "branch" in args else head),
            patch.object(cloud, "command") as query,
            patch.object(cloud.subprocess, "Popen") as launch,
        ):
            for candidate in [head[:8], "2" * 40]:
                with self.assertRaisesRegex(RuntimeError, "完整交接提交"):
                    cloud.main(["--handoff", candidate])
            query.assert_not_called()
            for response in ("", head + "\trefs/heads/beta", f"{head}\t{REF}\n{head}\t{REF}"):
                query.return_value = response
                with self.assertRaisesRegex(RuntimeError, "响应"):
                    cloud.main([])
            query.side_effect = subprocess.TimeoutExpired("git", 15)
            with self.assertRaisesRegex(RuntimeError, "无法核对"):
                cloud.main(["--handoff", head, "--base", "v1.0.0"])
            launch.assert_not_called()

    def test_periodic_change_closes_the_channel_and_stops_the_runner(self):
        monitor, client = socket.socketpair()
        with (
            client,
            patch.object(cloud, "POLL_SECONDS", 0),
            patch.object(cloud, "check_handoff", side_effect=RuntimeError("moved")) as check,
        ):
            handoff = cloud.CloudHandoff(REF + "\t" + "a" * 40, client)
            runner = cloud.CloudRunner(Path("."), Mock(), handoff)
            runner.healthy()
            with monitor, self.assertRaisesRegex(RuntimeError, "moved"):
                cloud.watch(monitor, runner.repo, REF, handoff.head)
            check.assert_called_once_with(runner.repo, REF, handoff.head)
            with self.assertRaisesRegex(RuntimeError, "停止验收"):
                runner.healthy()
            self.assertTrue(runner.stopping.is_set())

    def test_offline_runner_keeps_only_the_private_checkpoint_channel(self):
        head = "1" * 40
        child = """
import os, sys
sys.path.insert(0, 'scripts')
import verification_cloud as cloud
with cloud.offline_channel() as handoff:
    assert handoff.head == sys.argv[1] and handoff.ref == 'refs/heads/main'
    assert not {cloud.HANDOFF, 'CAGELEDGER_GITEA_TOKEN', 'CAGELEDGER_GITEA_REGISTRY_BASIC'} & os.environ.keys()
    assert os.read(0, 1) == b''
    handoff.confirm(cloud.BROWSERS)
    handoff.confirm(cloud.FINISH)
"""
        with (
            patch.dict(os.environ, {"CAGELEDGER_GITEA_TOKEN": "test", "CAGELEDGER_GITEA_REGISTRY_BASIC": "test"}),
            patch.object(cloud, "git", side_effect=[head, "main"]),
            patch.object(cloud, "isolated_command", return_value=[sys.executable, "-c", child, head]),
            patch.object(cloud, "repair"),
            patch.object(cloud, "check_handoff") as check,
        ):
            self.assertEqual(cloud.main(["--handoff", head]), 0)
            self.assertEqual([call.args for call in check.call_args_list], [(cloud.ROOT, REF, head)] * 3)

    def test_checkpoints_request_fresh_remote_reads_and_reject_a_stale_final_receipt(self):
        head = "a" * 40
        for error in (False, True):
            monitor, client = socket.socketpair()
            with (
                client,
                patch.object(
                    cloud, "check_handoff", side_effect=[None, RuntimeError("moved") if error else None]
                ) as check,
            ):
                client.sendall(cloud.BROWSERS + cloud.FINISH)
                with monitor:
                    if error:
                        with self.assertRaisesRegex(RuntimeError, "moved"):
                            cloud.watch(monitor, None, REF, head)
                    else:
                        cloud.watch(monitor, None, REF, head)
                self.assertEqual(check.call_count, 2)
                self.assertEqual(client.recv(1), cloud.BROWSERS)
                self.assertEqual(client.recv(1), b"" if error else cloud.FINISH)

    def test_preview_and_daily_stay_offline_and_do_not_receive_credentials(self):
        for flags in (["--dry-run"], ["--daily"]):
            with (
                patch.dict(os.environ, {"CAGELEDGER_GITEA_TOKEN": "test", "CAGELEDGER_GITEA_REGISTRY_BASIC": "test"}),
                patch.object(cloud.os, "execvpe", side_effect=SystemExit) as launch,
                patch.object(cloud, "check_handoff") as query,
                self.assertRaises(SystemExit),
            ):
                cloud.main(flags)
            _, args, env = launch.call_args.args
            query.assert_not_called()
            self.assertIn("--unshare-net", args)
            self.assertNotIn(cloud.HANDOFF, env)
            self.assertNotIn("CAGELEDGER_GITEA_TOKEN", env)
            self.assertNotIn("CAGELEDGER_GITEA_REGISTRY_BASIC", env)
