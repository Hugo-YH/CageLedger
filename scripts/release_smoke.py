"""Check the exact ARM64 archive before tagging, with the same impact plan as verify:cloud."""

import argparse
import json
import shutil
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import setup_cloud_builder as builder
from cloud_package_delivery import Artifact, source_identity, validate_checksums
from cloud_registry import prepare_archive
from linux_test_guard import LinuxTestGuard
from release_runtime import ROOT, Runner, atomic_json, digest, isolation_environment, require, source_fingerprint
from release_smoke_probe import SCENARIOS
from runtime_image import runner_signals
from verification_cache import command_proof
from verification_host import host_task_lock
from verification_impact import release_plan
from verification_release import validate_record

PROBE = Path(__file__).with_name("release_smoke_probe.py")
MARKER = "CAGELEDGER_RELEASE_SMOKE "
MIB = 1024**2


def validate_selection(plan, source, verification, fingerprint, *, repo=ROOT):
    """Committing already verified files changes HEAD, not the plan's baseline or file contents."""
    require(plan["head"] == source["revision"], "镜像验收提交已变化")
    require(plan.get("scope") != "blocked", "镜像验收范围未确定，请先修复选测计划")
    if verification is None:
        return
    require(plan.get("scope") in {"affected", "docs", "full"}, "空白或无效计划不能作为发布验收凭据")
    validate_record(repo, plan, verification, fingerprint)


def dockerfile(source, scenarios):
    require(set(scenarios) <= set(SCENARIOS) and "core" in scenarios, "无效的镜像验收场景")
    args = [
        "python3",
        "/tmp/release-smoke.py",
        "--version",
        source["app_version"],
        "--build",
        str(source["app_build"]),
        "--revision",
        source["revision"],
    ]
    for name in scenarios:
        args.extend(["--scenario", name])
    return (
        "FROM release-image AS smoke\n"
        "RUN --network=none --mount=type=bind,from=probe-files,source=/probe.py,target=/tmp/release-smoke.py,ro "
        + json.dumps(args)
        + "\n"
    )


def evidence(log, source, scenarios):
    stamps = [json.loads(line.split(MARKER, 1)[1]) for line in log.read_text().splitlines() if MARKER in line]
    require(len(stamps) == 1, "镜像验收结果缺失或重复")
    result = stamps[0]
    expected = dict(
        status="passed",
        platform="linux/arm64",
        revision=source["revision"],
        version=source["app_version"],
        build=source["app_build"],
        scenarios=scenarios,
        temporary_directory_removed=True,
        home_docs_login=True,
        assets_verified=True,
        anonymous_bootstrap=401,
    )
    require(all(result.get(k) == v for k, v in expected.items()), "镜像身份、场景或隔离清理结果不符")
    keys = {
        "upload": "single_image_sha256_verified",
        "monthly": "monthly_cages",
        "reports": "reports",
        "receipts": "unique_codes",
    }
    for name, key in keys.items():
        require((key in result) == (name in scenarios) and (key not in result or result[key]), f"场景证据不符：{name}")
    return result


@contextmanager
def temporary_builder(runner, job, env):
    # Native snapshotters copy the entire filesystem for every image layer. Use a private,
    # short-lived overlay worker; never reconfigure or prune the packaging builder.
    name = "cageledger-smoke-" + uuid4().hex[:12]
    require(builder.docker("buildx", "inspect", name, capture=True).returncode != 0, "镜像验收构建器名称已占用")
    builder.create_builder(name, fuse=True)
    try:
        bootstrap = builder.docker("buildx", "inspect", name, "--bootstrap", capture=True)
        require(not bootstrap.returncode and "fuse-overlayfs" in bootstrap.stdout, "临时分层构建器未能启动")
        # Only the pinned BuildKit container receives the signed Alpine helper. No
        # tool, proxy, certificate or registry credential enters the application.
        runner.run(
            [
                "docker",
                "--host=" + builder.SOCKET,
                "exec",
                "buildx_buildkit_" + name + "0",
                "sh",
                "-ec",
                "command -v fuse-overlayfs || apk add --no-cache fuse-overlayfs",
            ],
            job / "helper.log",
            env=env,
            timeout_seconds=120,
        )
        yield name
    finally:
        removed = builder.docker("buildx", "rm", name, capture=True)
        require(removed.returncode == 0, f"临时构建器清理失败：{name}")


def run_probe(runner, job, source, scenarios, layout):
    context = job / "probe"
    context.mkdir()
    (context / "Dockerfile").write_text(dockerfile(source, scenarios))
    shutil.copyfile(PROBE, context / "probe.py")
    log = job / "command.log"
    env = isolation_environment()
    for key in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH"):
        env.pop(key, None)
    free = shutil.disk_usage(job).free

    def disk_guard(_):
        nonlocal free
        free = min(free, shutil.disk_usage(job).free)
        require(free > 512 * MIB, "磁盘剩余不足 512 MiB，已中止镜像验收")

    disk_guard(None)
    with temporary_builder(runner, job, env) as name:
        command = [
            "docker",
            "--host=" + builder.SOCKET,
            "buildx",
            "build",
            "--builder",
            name,
            "--platform",
            "linux/arm64",
            "--progress",
            "plain",
            "--provenance=false",
            "--sbom=false",
            "--no-cache-filter",
            "smoke",
            "--build-context",
            "release-image=oci-layout://" + layout["layout_directory"] + "@" + layout["manifest"]["digest"],
            "--build-context",
            "probe-files=" + str(context),
            "--output",
            "type=cacheonly",
            str(context),
        ]
        runner.run(command, log, env=env, probe=disk_guard, timeout_seconds=600)
    result = evidence(log, source, scenarios)
    require(digest(PROBE) == digest(context / "probe.py"), "镜像验收脚本已变化")
    return {**result, "proof": command_proof(log), "min_free_mib": free // MIB, "probe_sha256": digest(PROBE)}


def verify_image(repo, base=None, *, full=False, verification=None, output=None):
    with host_task_lock():
        started = time.monotonic()
        source = source_identity(repo, check_remote=verification is not None)
        if verification is not None:
            require(source["branch"] == "main", "正式镜像验收需要已推送的 main 提交")
        version = source["app_version"]
        plan = release_plan(repo, base, force_full=full)
        fingerprint = source_fingerprint(repo)
        validate_selection(plan, source, verification, fingerprint, repo=repo)
        receipt = digest(verification) if verification is not None else None
        scenarios = plan["image"]["scenarios"]
        job = repo.parent / (repo.name + "-arm64-smoke-state") / (version + "-" + uuid4().hex[:12])
        job.mkdir(mode=0o700, parents=True, exist_ok=False)
        atomic_json(job / "plan.json", plan)
        print(f"ARM64 {version} · {', '.join(scenarios)} · {job}", flush=True)
        guard = LinuxTestGuard(job / "host")
        require(guard.check(admission=True), guard.reason)
        runner = Runner(repo, guard)
        stem = (output or repo / "dist") / f"CageLedger-image-{version}"
        archive = Artifact.read(Path(f"{stem}-arm64.tar.gz"))
        notes = Artifact.read(Path(f"{stem}-load.txt"))
        validate_checksums(Artifact.read(Path(f"{stem}-sha256.txt")), notes, archive)
        state = repo.parent / (repo.name + "-registry-state") / version
        # Exact, verified OCI blobs can be reused by publish:registry without extracting twice.
        require(shutil.disk_usage(job).free > archive.size + 512 * MIB, "镜像验收磁盘空间不足")
        layout = prepare_archive(archive.path, state, version, source["revision"])
        require(layout["identity"]["archive_sha256"] == "sha256:" + archive.sha256, "镜像归档摘要已变化")
        with runner_signals(runner):
            result = run_probe(runner, job, source, scenarios, layout)
        require(guard.check(), guard.reason)
        require(
            archive.unchanged() and source_identity(repo, check_remote=verification is not None) == source,
            "镜像或源码已变化",
        )
        require(plan == release_plan(repo, base, force_full=full), "镜像验收期间选测范围已变化")
        if verification is not None:
            require(source_fingerprint(repo) == fingerprint, "镜像验收期间源码已变化")
            validate_selection(plan, source, verification, fingerprint, repo=repo)
            require(digest(verification) == receipt, "镜像验收期间源码验收记录已变化")
            result["verification_sha256"] = receipt
            result["verification_path"] = str(Path(verification).resolve())
        result.update(
            source=source,
            manifest=layout["manifest"],
            archive_sha256=layout["identity"]["archive_sha256"],
            elapsed_seconds=round(time.monotonic() - started, 3),
            base_commit=plan["base_commit"],
        )
        atomic_json(job / "result.json", result)
        print(f"ARM64 验收通过 · {result['elapsed_seconds']}s · {job / 'result.json'}")
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--base", help="与 verify:cloud 相同的祖先提交或标签")
    parser.add_argument("--full", action="store_true", help="执行全部镜像场景")
    parser.add_argument("--verification", type=Path, help="核对 verify:cloud 的 results.json")
    args = parser.parse_args()
    verify_image(ROOT, args.base, full=args.full, verification=args.verification)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as exc:
        raise SystemExit(str(exc)) from exc
