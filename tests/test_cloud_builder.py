"""Exercise builder setup without allowing the tests to touch a Docker daemon."""

import os
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import call, patch

from scripts import setup_cloud_builder as builder

ROOT = Path(__file__).resolve().parents[1]
NAME = builder.DEFAULT_BUILDER
CONTAINER = "a" * 64


def worker(name=NAME, snapshotter="fuse-overlayfs"):
    return (
        f"Name: {name}\nDriver: docker-container\nNodes:\nName: {name}0\nEndpoint: {builder.SOCKET}\n"
        "BuildKit daemon flags: --oci-worker-snapshotter=fuse-overlayfs\n"
        f" org.mobyproject.buildkit.worker.snapshotter: {snapshotter}\n"
    )


def result(stdout="", code=0):
    return SimpleNamespace(returncode=code, stdout=stdout)


class CloudBuilderTests(unittest.TestCase):
    def test_cloud_defaults_and_explicit_empty_budget_survive_activation(self):
        for overrides, expected in [
            ({}, [NAME, "auto"]),
            ({"CAGELEDGER_BUILDX_BUILDER": "temporary", "CAGELEDGER_BUILD_CACHE_LIMIT": ""}, ["temporary", ""]),
            ({"CAGELEDGER_BUILD_CACHE_LIMIT": "6GB"}, [NAME, "6GB"]),
        ]:
            with self.subTest(overrides=overrides):
                output = subprocess.check_output(
                    [
                        "bash",
                        "-c",
                        'source scripts/cloud_env.sh && echo "$CAGELEDGER_BUILDX_BUILDER|$CAGELEDGER_BUILD_CACHE_LIMIT"',
                    ],
                    cwd=ROOT,
                    env={"PATH": os.environ["PATH"], **overrides},
                    text=True,
                )
                self.assertEqual(output.rstrip("\n").split("|"), expected)

    def test_new_and_warm_setup_verify_the_same_worker_and_probe(self):
        for existing in (False, True):
            responses = [
                result(worker()) if existing else result(code=1),
                result(worker()),
                result(CONTAINER + " " + builder.BUILDKIT_IMAGE),
                result(),
            ]
            with (
                self.subTest(existing=existing),
                patch.object(builder, "docker", side_effect=responses) as docker,
                patch.object(builder, "create_builder") as create,
                patch.object(builder, "verify_arm64") as probe,
                patch.object(sys, "argv", ["setup_cloud_builder.py"]),
                patch.dict(os.environ, {"CAGELEDGER_BUILDX_BUILDER": NAME}),
            ):
                builder.main()
                self.assertEqual(create.call_args_list, [] if existing else [call(NAME, fuse=True)])
                self.assertEqual(docker.call_args.args, ("exec", CONTAINER, "sh", "-ec", builder.FUSE_HELPER))
                probe.assert_called_once_with(NAME)

    def test_probe_executes_uncached_arm64_and_rejects_the_wrong_machine(self):
        def build(*args):
            self.assertIn("--no-cache", args)
            self.assertEqual(args[args.index("--platform") + 1], "linux/arm64")
            output = Path(args[args.index("--output") + 1].split("dest=")[1])
            output.mkdir()
            (output / "arm64-probe.txt").write_text("x86_64\n")
            return result()

        with patch.object(builder, "docker", side_effect=build), self.assertRaisesRegex(RuntimeError, "probe failed"):
            builder.verify_arm64(NAME)

    def test_wrong_target_or_flags_without_a_real_overlay_worker_are_refused(self):
        for description in (
            worker(snapshotter="native"),
            worker().replace(builder.SOCKET, "tcp://elsewhere"),
            worker().replace("docker-container", "docker"),
            worker() + "Endpoint: " + builder.SOCKET + "\n",
            worker("other"),
        ):
            with (
                self.subTest(description=description),
                patch.object(builder, "docker", return_value=result(description)) as docker,
                self.assertRaises(ValueError),
            ):
                builder.ensure_builder(NAME)
            self.assertTrue(all(c.args[:2] == ("buildx", "inspect") for c in docker.call_args_list))

    def test_wrong_buildkit_image_or_helper_failure_stops_before_probe(self):
        for image, count in (("unrelated:latest", 3), (builder.BUILDKIT_IMAGE, 4)):
            responses = [result(worker()), result(worker()), result(CONTAINER + " " + image), result(code=1)]
            with (
                self.subTest(image=image),
                patch.object(builder, "docker", side_effect=responses) as docker,
                self.assertRaises(RuntimeError),
            ):
                builder.ensure_builder(NAME)
            self.assertEqual(docker.call_count, count)

    def test_legacy_builder_is_not_reconfigured_or_removed(self):
        for name in builder.LEGACY_BUILDERS:
            with patch.object(builder, "docker", return_value=result(worker(name, "native"))) as docker:
                builder.ensure_builder(name)
                self.assertEqual(
                    docker.call_args_list,
                    [
                        call("buildx", "inspect", name, capture=True),
                        call("buildx", "inspect", name, "--bootstrap", capture=True),
                    ],
                )
