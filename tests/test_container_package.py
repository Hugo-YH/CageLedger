import gzip
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import unittest
from pathlib import Path

from scripts.container_archive import validate_archive

ROOT = Path(__file__).resolve().parents[1]


class OfflineImagePackageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "scripts").mkdir()
        shutil.copyfile(ROOT / "scripts/package_offline_image.sh", self.root / "scripts/package_offline_image.sh")
        (self.root / "package.json").write_text(json.dumps({"version": "1.2.3"}))
        (self.root / "bin").mkdir()
        docker = self.root / "bin/docker"
        docker.write_text(
            f"#!{sys.executable}\n"
            "import json,os,sys\n"
            "from pathlib import Path\n"
            "args=sys.argv[1:]\n"
            "with Path(os.environ['MOCK_DOCKER_LOG']).open('a') as out: out.write(json.dumps(args)+'\\n')\n"
            "if args[:2]==['image','inspect']:\n"
            " arch=args[2].rsplit('-',1)[1]\n"
            " print(json.dumps([{'Os':'linux','Architecture':arch,'Config':{'Env':"
            "['CAGELEDGER_APP_VERSION='+os.environ.get('MOCK_IMAGE_VERSION','1.2.3')]}}]))\n"
            "elif args[0]=='save': sys.stdout.buffer.write(b'image archive bytes')\n"
        )
        docker.chmod(0o755)
        self.log = self.root / "commands.jsonl"
        self.env = {**os.environ, "PATH": str(self.root / "bin") + os.pathsep + os.environ["PATH"]}
        self.env["MOCK_DOCKER_LOG"] = str(self.log)

    def run_package(self, *args):
        return subprocess.run(
            ["bash", "scripts/package_offline_image.sh", *args],
            cwd=self.root,
            env=self.env,
            capture_output=True,
            text=True,
            check=False,
        )

    def commands(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def test_local_export_validates_only_arm64_and_never_pulls(self):
        result = self.run_package("--local")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([args[0] for args in self.commands()], ["image", "save"])
        archive = self.root / "dist/CageLedger-image-1.2.3-arm64.tar.gz"
        self.assertEqual(gzip.decompress(archive.read_bytes()), b"image archive bytes")
        self.assertFalse((self.root / "dist/CageLedger-image-1.2.3-amd64.tar.gz").exists())
        self.assertTrue((self.root / "dist/CageLedger-image-1.2.3-sha256.txt").is_file())

    def test_version_mismatch_keeps_previous_artifacts_and_does_not_export(self):
        (self.root / "dist").mkdir()
        archive = self.root / "dist/CageLedger-image-1.2.3-arm64.tar.gz"
        archive.write_bytes(b"previous-package")
        self.env["MOCK_IMAGE_VERSION"] = "0.0.0"
        result = self.run_package("--local")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(archive.read_bytes(), b"previous-package")
        self.assertFalse(any(args[0] in {"pull", "save"} for args in self.commands()))

    def test_default_export_retains_registry_pull_behavior(self):
        result = self.run_package()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([args[0] for args in self.commands()], ["pull", "save"])
        self.assertEqual(self.commands()[0][2], "linux/arm64")


class DirectContainerPackageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "scripts").mkdir()
        for name in (
            "build_container_package.sh",
            "container_archive.py",
            "setup_cloud_builder.py",
            "run_python.mjs",
            "python_runtime.mjs",
            "docker_local.sh",
            "publish_container_local.sh",
        ):
            shutil.copyfile(ROOT / "scripts" / name, self.root / "scripts" / name)
        (self.root / "package.json").write_text(json.dumps({"version": "1.2.3"}))
        binary_directory = self.root / "bin"
        binary_directory.mkdir()
        self.log = self.root / "commands.jsonl"
        self.revision = "a" * 40
        self.repository = "ddns.cellnucle.us:3333/hugo/cageledger"
        self.env = {
            **os.environ,
            "PATH": str(binary_directory) + os.pathsep + os.environ["PATH"],
            "CAGELEDGER_PYTHON_BIN": sys.executable,
            "CAGELEDGER_BUILDX_BUILDER": "default",
            "CAGELEDGER_BUILD_PRUNE": "0",
            "MOCK_DOCKER_LOG": str(self.log),
        }
        (self.root / "scripts/runtime_image.py").write_text(
            "import os,sys\n"
            "if os.environ.get('MOCK_RUNTIME_ERROR'): raise SystemExit('runtime dependency drift')\n"
            "assert sys.argv[1] == 'context'\n"
            "if '--docker-registry' in sys.argv:\n"
            " assert sys.argv[2] == '--docker-registry'\n"
            " print('docker-image://' + sys.argv[3] + '/hugo/cageledger@sha256:' + 'b'*64)\n"
            "else: print('oci-layout:///verified/runtime@sha256:' + 'b'*64)\n"
        )
        for variable in (
            "CAGELEDGER_REGISTRY",
            "CAGELEDGER_IMAGE_NAMESPACE",
            "CAGELEDGER_IMAGE_NAME",
            "CAGELEDGER_FRONTEND_BUILD_RECEIPT",
            "CAGELEDGER_BUILD_CACHE_LIMIT",
        ):
            self.env.pop(variable, None)
        git = binary_directory / "git"
        git.write_text(
            f"#!{sys.executable}\nimport shutil, sys\n"
            "if sys.argv[1:3] == ['worktree', 'remove']: shutil.rmtree(sys.argv[-1], ignore_errors=True)\n"
            f"print({'a' * 40!r})\n"
        )
        git.chmod(0o755)
        docker = binary_directory / "docker"
        docker.write_text(
            f"#!{sys.executable}\n"
            + textwrap.dedent(
                """\
                import io, json, os, sys, tarfile
                from pathlib import Path
                args = sys.argv[1:]
                if args[0].startswith('--host='): args.pop(0)
                with Path(os.environ['MOCK_DOCKER_LOG']).open('a') as out:
                    out.write(json.dumps(args) + '\\n')
                log = Path(os.environ['MOCK_DOCKER_LOG']).read_text().splitlines()
                exported = any(json.loads(line)[:2] == ['buildx', 'build'] for line in log)
                if args[:2] == ['inspect', '--type=container']:
                    print(('b' if exported and os.environ.get('MOCK_REPLACE_CONTAINER') else 'a') * 64)
                if args[:2] == ['context', 'show']:
                    print('colima')
                if args[:2] == ['context', 'inspect']:
                    print('unix:///Users/example/.colima/default/docker.sock')
                if args[:2] == ['buildx', 'inspect']:
                    name = args[2]
                    print('Name:', name)
                    print('Driver: docker-container')
                    print('Name:', name + '0')
                    print('Endpoint:', os.environ.get('MOCK_ENDPOINT', 'unix:///var/run/docker.sock'))
                    print(' org.mobyproject.buildkit.worker.snapshotter:', os.environ.get('MOCK_SNAPSHOTTER','fuse-overlayfs'))
                    if os.environ.get('MOCK_SWITCH_ENDPOINT') and exported:
                        print('Endpoint: tcp://unexpected')
                if args[:3] == ['buildx', 'imagetools', 'inspect']:
                    print(json.dumps({'manifests': [{'platform': {'os': 'linux', 'architecture': 'arm64'}}]}))
                if args[:2] == ['buildx', 'build'] and '--output' in args and 'type=docker' in args[args.index('--output') + 1]:
                    arch = args[args.index('--platform') + 1].split('/')[-1]
                    if os.environ.get('MOCK_FAIL_ARCHITECTURE') == arch: sys.exit(17)
                    tag = args[args.index('-t') + 1]
                    destination = args[args.index('--output') + 1].split('dest=', 1)[1]
                    revision = os.environ.get('MOCK_ARM_REVISION', 'a' * 40) if arch == 'arm64' else 'a' * 40
                    config = {'os': 'linux', 'architecture': arch, 'config': {'Env': [
                        'CAGELEDGER_APP_VERSION=1.2.3', 'CAGELEDGER_REVISION=' + revision]}}
                    files = {
                        'manifest.json': json.dumps([{'Config': 'config.json', 'RepoTags': [tag],
                                                       'Layers': ['layer.tar']}]).encode(),
                        'config.json': json.dumps(config).encode(),
                        'layer.tar': b'image layer bytes',
                    }
                    with tarfile.open(destination, 'w') as archive:
                        for name, content in files.items():
                            info = tarfile.TarInfo(name)
                            info.size = len(content)
                            archive.addfile(info, io.BytesIO(content))
                """
            )
        )
        docker.chmod(0o755)

    def run_package(self, *arguments):
        return subprocess.run(
            ["bash", "scripts/build_container_package.sh", *arguments],
            cwd=self.root,
            env=self.env,
            capture_output=True,
            text=True,
            check=False,
        )

    def commands(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()]

    def test_shared_frontend_is_selected_only_after_receipt_validation(self):
        receipt = self.root / "build-receipt.json"
        receipt.write_text("valid")
        (self.root / "scripts/frontend_build.py").write_text(
            "import sys\nfrom pathlib import Path\n"
            "raise SystemExit(0 if Path(sys.argv[-1]).read_text() == 'valid' else 7)\n"
        )
        self.env["CAGELEDGER_FRONTEND_BUILD_RECEIPT"] = str(receipt)
        result = self.run_package()
        self.assertEqual(result.returncode, 0, result.stderr)
        builds = [args for args in self.commands() if args[:2] == ["buildx", "build"]]
        self.assertEqual(len(builds), 1)
        self.assertIn("FRONTEND_OUTPUT=frontend-artifact", builds[0])
        self.assertIn(f"frontend-assets={self.root}/web-dist", builds[0])
        self.assertIn("RUNTIME_IMAGE=runtime-base", builds[0])
        self.assertIn("runtime-base=oci-layout:///verified/runtime@sha256:" + "b" * 64, builds[0])
        receipt.write_text("stale")
        result = self.run_package()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len([args for args in self.commands() if args[:2] == ["buildx", "build"]]), 1)

    def test_changed_runtime_is_refused_before_build_or_replacing_previous_artifacts(self):
        previous = self.previous_packages()
        self.env["MOCK_RUNTIME_ERROR"] = "1"
        result = self.run_package()
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(args[:2] == ["buildx", "build"] for args in self.commands()))
        for path, content in previous.items():
            self.assertEqual(path.read_bytes(), content)

    def test_external_output_keeps_existing_release_archives_intact(self):
        previous = self.previous_packages()
        output = self.root / "verification-only"
        result = self.run_package("--output-dir", str(output))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((output / "CageLedger-image-1.2.3-arm64.tar.gz").is_file())
        for path, content in previous.items():
            self.assertEqual(path.read_bytes(), content)

    def previous_packages(self):
        output = self.root / "dist"
        output.mkdir()
        packages = {}
        for suffix in ("amd64.tar.gz", "arm64.tar.gz", "load.txt", "sha256.txt"):
            path = output / f"CageLedger-image-1.2.3-{suffix}"
            content = f"previous {suffix}".encode()
            path.write_bytes(content)
            packages[path] = content
        return packages

    def test_cloud_cache_budget_keeps_dependencies_instead_of_unconditional_full_prune(self):
        self.env.update(CAGELEDGER_BUILDX_BUILDER="cageledger-cloud", CAGELEDGER_BUILD_CACHE_LIMIT="12GB")
        result = self.run_package()
        self.assertEqual(result.returncode, 0, result.stderr)
        prunes = [args for args in self.commands() if args[:2] == ["buildx", "prune"]]
        self.assertEqual(len(prunes), 1)
        self.assertEqual(prunes[0][prunes[0].index("--max-used-space") + 1], "12GB")
        self.assertNotIn("--all", prunes[0])

    def test_fuse_automatic_gc_after_export_checks_builder_twice(self):
        self.env.update(CAGELEDGER_BUILDX_BUILDER="cageledger-cloud-fuse", CAGELEDGER_BUILD_CACHE_LIMIT="auto")
        result = self.run_package()
        self.assertEqual(result.returncode, 0, result.stderr)
        commands = [args for args in self.commands() if args[:1] == ["buildx"] and args[1] != "version"]
        self.assertEqual([args[1] for args in commands], ["inspect", "build", "inspect", "prune"])
        self.assertEqual(
            commands[-1][2:], ["--builder", "cageledger-cloud-fuse", "--max-used-space", "12GB", "--force"]
        )

    def test_automatic_budget_never_prunes_a_custom_override(self):
        self.env.update(CAGELEDGER_BUILDX_BUILDER="cageledger-cloud-fuse", CAGELEDGER_BUILD_CACHE_LIMIT="auto")
        result = self.run_package("--builder", "cageledger-cloud-1504")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("cleanup skipped", result.stdout)
        self.assertFalse(any(args[:2] == ["buildx", "prune"] for args in self.commands()))
        self.env["CAGELEDGER_BUILD_CACHE_LIMIT"] = "8GB"
        self.assertNotEqual(self.run_package("--builder", "cageledger-cloud-1504").returncode, 0)
        self.assertEqual(sum(args[:2] == ["buildx", "build"] for args in self.commands()), 1)

    def test_mismatched_worker_or_budget_never_starts_export(self):
        self.env.update(
            CAGELEDGER_BUILDX_BUILDER="cageledger-cloud-fuse",
            CAGELEDGER_BUILD_CACHE_LIMIT="auto",
            MOCK_SNAPSHOTTER="native",
        )
        self.assertNotEqual(self.run_package().returncode, 0)
        self.env.pop("MOCK_SNAPSHOTTER")
        self.env["CAGELEDGER_BUILD_CACHE_LIMIT"] = "0GB"
        self.assertNotEqual(self.run_package().returncode, 0)
        self.assertFalse(any(args[:2] in (["buildx", "build"], ["buildx", "prune"]) for args in self.commands()))

    def test_custom_remote_builder_cannot_receive_context_even_if_gc_would_be_skipped(self):
        self.env.update(CAGELEDGER_BUILD_CACHE_LIMIT="auto", MOCK_ENDPOINT="tcp://remote")
        self.assertNotEqual(self.run_package("--builder", "temporary").returncode, 0)
        self.assertFalse(any(args[:2] in (["buildx", "build"], ["buildx", "prune"]) for args in self.commands()))

    def test_same_name_container_replacement_is_never_pruned(self):
        self.env.update(CAGELEDGER_BUILDX_BUILDER="cageledger-cloud-fuse", MOCK_REPLACE_CONTAINER="1")
        result = self.run_package("--prune-cache")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("container changed", result.stderr)
        self.assertFalse(any(args[:2] == ["buildx", "prune"] for args in self.commands()))

    def test_changed_builder_after_export_blocks_cleanup_and_keeps_archive(self):
        self.env.update(
            CAGELEDGER_BUILDX_BUILDER="cageledger-cloud-fuse",
            CAGELEDGER_BUILD_CACHE_LIMIT="auto",
            MOCK_SWITCH_ENDPOINT="1",
        )
        previous = self.previous_packages()
        self.assertNotEqual(self.run_package().returncode, 0)
        self.assertTrue(any(args[:2] == ["buildx", "build"] for args in self.commands()))
        self.assertFalse(any(args[:2] == ["buildx", "prune"] for args in self.commands()))
        for path, content in previous.items():
            self.assertEqual(path.read_bytes(), content)

    def test_darwin_colima_export_produces_checked_archive_without_loading_or_pulling(self):
        uname = self.root / "bin/uname"
        uname.write_text("#!/bin/sh\necho Darwin\n")
        uname.chmod(0o755)
        self.env.pop("CAGELEDGER_BUILDX_BUILDER")
        self.env.pop("DOCKER_HOST", None)
        self.env["DOCKER_CONTEXT"] = "colima"
        previous = self.previous_packages()
        result = self.run_package()
        self.assertEqual(result.returncode, 0, result.stderr)
        commands = self.commands()
        self.assertFalse(any(args[0] in {"pull", "load", "save"} or "--load" in args for args in commands))
        builds = [args for args in commands if args[:2] == ["buildx", "build"]]
        self.assertEqual([args[args.index("--platform") + 1] for args in builds], ["linux/arm64"])
        self.assertEqual([args[args.index("--builder") + 1] for args in builds], ["colima"])
        self.assertIn("runtime-base=docker-image://" + self.repository + "@sha256:" + "b" * 64, builds[0])
        self.assertIn(["context", "show"], commands)
        inspected_contexts = [args[2] for args in commands if args[:2] == ["context", "inspect"]]
        self.assertTrue(inspected_contexts)
        self.assertEqual(set(inspected_contexts), {"colima"})
        self.assertFalse(any(args[:2] == ["buildx", "prune"] for args in commands))
        output = self.root / "dist"
        path = output / "CageLedger-image-1.2.3-arm64.tar.gz"
        validate_archive(path, "arm64", "1.2.3", self.revision, f"{self.repository}:1.2.3-arm64")
        historical = output / "CageLedger-image-1.2.3-amd64.tar.gz"
        self.assertEqual(historical.read_bytes(), previous[historical])
        checksums = output / "CageLedger-image-1.2.3-sha256.txt"
        for line in checksums.read_text().splitlines():
            digest, name = line.split("  ", 1)
            self.assertFalse(Path(name).is_absolute())
            self.assertEqual(digest, hashlib.sha256((output / name).read_bytes()).hexdigest())
        self.assertEqual(len(checksums.read_text().splitlines()), 2)
        self.assertNotIn("amd64", checksums.read_text())
        notes = (output / "CageLedger-image-1.2.3-load.txt").read_text()
        self.assertIn("docker load -i CageLedger-image-1.2.3-arm64.tar.gz", notes)
        self.assertNotIn("AMD64", notes)
        self.assertFalse(list(output.glob(".container-package-*")))

    def test_failed_arm64_build_preserves_all_previous_artifacts(self):
        previous = self.previous_packages()
        self.env["MOCK_FAIL_ARCHITECTURE"] = "arm64"
        result = self.run_package()
        self.assertNotEqual(result.returncode, 0)
        for path, content in previous.items():
            self.assertEqual(path.read_bytes(), content)
        self.assertFalse(list((self.root / "dist").glob(".container-package-*")))

    def test_wrong_image_revision_preserves_all_previous_artifacts(self):
        previous = self.previous_packages()
        self.env["MOCK_ARM_REVISION"] = "old-revision"
        result = self.run_package()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("revision", result.stderr)
        for path, content in previous.items():
            self.assertEqual(path.read_bytes(), content)

    def test_explicit_pruning_runs_only_after_dedicated_builder_export(self):
        self.env["CAGELEDGER_BUILDX_BUILDER"] = "cageledger-cloud"
        self.env["CAGELEDGER_BUILD_PRUNE"] = "1"
        result = self.run_package()
        self.assertEqual(result.returncode, 0, result.stderr)
        actions = [args[1] for args in self.commands() if args[:2] in (["buildx", "build"], ["buildx", "prune"])]
        self.assertEqual(actions, ["build", "prune"])

    def test_pruning_default_or_unknown_builder_is_refused_before_building(self):
        for builder in ("default", "other-project"):
            with self.subTest(builder=builder):
                self.env["CAGELEDGER_BUILDX_BUILDER"] = builder
                result = self.run_package("--prune-cache")
                self.assertNotEqual(result.returncode, 0)
        self.assertFalse(any(args[:2] in (["buildx", "build"], ["buildx", "prune"]) for args in self.commands()))

    def test_legacy_publish_builds_only_arm64_and_never_targets_historical_amd64(self):
        result = subprocess.run(
            ["bash", "scripts/publish_container_local.sh", "--skip-base-sync", "--defer-latest"],
            cwd=self.root,
            env=self.env,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        commands = self.commands()
        builds = [args for args in commands if args[:2] == ["buildx", "build"]]
        self.assertEqual([args[args.index("--platform") + 1] for args in builds], ["linux/arm64"])
        self.assertFalse(any("amd64" in argument for args in commands for argument in args))
        self.assertFalse(any(args[0] in {"rm", "rmi"} for args in commands))


class ContainerArchiveValidationTests(unittest.TestCase):
    def test_wrong_platform_or_version_metadata_is_rejected(self):
        metadata = {
            "os": "linux",
            "architecture": "arm64",
            "config": {"Env": ["CAGELEDGER_APP_VERSION=1.2.3", "CAGELEDGER_REVISION=abc"]},
        }
        for field, value in (("os", "windows"), ("architecture", "amd64"), ("config", {"Env": []})):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as directory:
                archive_path = Path(directory) / "image.tar"
                modified = {**metadata, field: value}
                files = {
                    "manifest.json": json.dumps(
                        [{"Config": "config.json", "RepoTags": ["repo:tag"], "Layers": ["layer.tar"]}]
                    ).encode(),
                    "config.json": json.dumps(modified).encode(),
                    "layer.tar": b"layer",
                }
                with tarfile.open(archive_path, "w") as archive:
                    for name, content in files.items():
                        member = tarfile.TarInfo(name)
                        member.size = len(content)
                        archive.addfile(member, io.BytesIO(content))
                with self.assertRaisesRegex(ValueError, "OS, architecture, application version or revision"):
                    validate_archive(archive_path, "arm64", "1.2.3", "abc", "repo:tag")
