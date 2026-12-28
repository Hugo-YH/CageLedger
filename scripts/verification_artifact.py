"""Recheck the local source, execution and exact ARM64 smoke evidence before official delivery."""

import json
from pathlib import Path

import release_smoke as smoke
from release_runtime import digest, require, source_fingerprint
from verification_baseline import STABLE, git
from verification_cache import command_proof
from verification_impact import release_plan


def prior_tag(repo, version):
    tags = git(repo, "tag", "--merged", "HEAD", "--sort=-version:refname", "--list", "v*").splitlines()
    return next((tag for tag in tags if tag != "v" + version and STABLE.fullmatch(tag)), None)


def match(repo, source, registry, path, previous):
    directory = path.parent
    require(path.resolve() == path, "镜像验收凭据不可重定向")
    record = json.loads(path.read_text())
    require(
        record["source"] == source
        and record["archive_sha256"] == registry["archive_sha256"]
        and all(record["manifest"][key] == value for key, value in registry["manifest"].items()),
        "镜像验收与当前源码或归档不符",
    )
    plan = json.loads((directory / "plan.json").read_text())
    full = plan["scope"] == "full"
    require(full or previous, "缺少上一正式标签")
    if not full:
        base = git(repo, "rev-parse", f"refs/tags/{previous}^{{commit}}").strip()
        require(plan["base_commit"] == base, "发布选测基线与上一正式标签不符")
    # The release tag itself already exists here. Replay the original base by name.
    current = release_plan(repo, plan["base"], force_full=full)
    if full and not plan["base"]:
        # Explicit full verification can bootstrap a repository before its first stable tag.
        require(not previous and not plan["base_commit"], "全量验收基线与历史不符")
        require(
            current["image"]["scenarios"] == plan["image"]["scenarios"] and current["head"] == plan["head"],
            "首次全量验收要求已冻结的提交与全部镜像场景",
        )
    else:
        require(current == plan, "验收计划与当前代码不符")
    log = directory / "command.log"
    require(
        command_proof(log) == record["proof"] and digest(smoke.PROBE) == record["probe_sha256"],
        "ARM64 冒烟脚本或日志已变化",
    )
    receipt = Path(record["verification_path"])
    require(digest(receipt) == record["verification_sha256"], "源码验收凭据已变化")
    smoke.validate_selection(plan, source, receipt, source_fingerprint(repo), repo=repo)
    probe = smoke.evidence(log, source, plan["image"]["scenarios"])
    require(all(record[key] == value for key, value in probe.items()), "镜像探针结果不符")


def require_smoke(repo, source, registry):
    version = source["app_version"]
    previous = prior_tag(repo, version)
    root = repo.parent / (repo.name + "-arm64-smoke-state")
    problem = "没有绑定源码验收的 ARM64 冒烟记录"
    for path in sorted(root.glob(version + "-*/result.json"), reverse=True):
        try:
            match(repo, source, registry, path, previous)
            return path
        except (OSError, RuntimeError, KeyError, IndexError, TypeError, ValueError, AttributeError) as exc:
            problem = str(exc) if isinstance(exc, RuntimeError) else f"{path.parent.name} 凭据缺失或损坏"
    raise RuntimeError(f"暂停正式发布。{problem}。请核对原验证目录及 verify:image 记录。")
