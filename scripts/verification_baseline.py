"""Git boundaries for task-local work and for a release. Planning is always read-only."""

import json
import os
import re
import subprocess

from release_runtime import require

STABLE = re.compile(r"v\d+\.\d+\.\d+")


def git(repo, *args):
    return subprocess.check_output(["git", *args], cwd=repo, text=True, stderr=subprocess.PIPE)


def daily_base(repo, requested=None):
    if requested or os.environ.get("CAGELEDGER_TASK_BASE"):
        return requested or os.environ["CAGELEDGER_TASK_BASE"]
    branch = git(repo, "branch", "--show-current").strip()
    for ref in ("@{upstream}", f"refs/remotes/gitea/{branch}", "refs/remotes/gitea/main", "refs/remotes/origin/main"):
        try:
            return git(repo, "merge-base", "HEAD", ref).strip()
        except subprocess.CalledProcessError:
            continue
    # Prefer an over-inclusive reachable boundary over silently dropping committed work.
    return baseline(repo, None)[1]


def baseline(repo, requested):
    if requested:
        value = git(repo, "rev-parse", "--verify", "--end-of-options", requested + "^{commit}").strip()
        require(git(repo, "merge-base", value, "HEAD").strip() == value, "基线必须是当前版本的祖先提交")
        return requested, value
    if git(repo, "rev-parse", "--is-shallow-repository").strip() == "true":
        return None, None
    tags = git(repo, "tag", "--merged", "HEAD", "--sort=-version:refname", "--list", "v*").splitlines()
    tag = next((tag for tag in tags if STABLE.fullmatch(tag)), None)
    return (tag, git(repo, "rev-parse", "refs/tags/" + tag + "^{commit}").strip()) if tag else (None, None)


def changes(repo, requested, force_full):
    try:
        head = git(repo, "rev-parse", "HEAD").strip()
    except subprocess.CalledProcessError:
        paths = set(git(repo, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0")) - {""}
        return (
            {"head": None, "base": None, "base_commit": None, "changed": sorted(paths)},
            paths,
            ["缺少初始提交，无法验证基线"],
        )
    reasons = []
    try:
        name, base = baseline(repo, requested)
    except (subprocess.CalledProcessError, RuntimeError):
        name, base = requested, None
        reasons.append(f"无法验证基线 {requested!r}，请检查提交是否存在且为当前版本祖先")
    if not base and not reasons:
        reasons.append("缺少可信正式标签或历史过浅，请同步 Gitea 历史及正式标签后重算范围")
    # Include both halves of renames, staged deletions and untracked replacements.
    paths = set(git(repo, "diff", "--no-renames", "--name-only", "-z", base or "HEAD", "--").split("\0"))
    paths.update(git(repo, "diff", "--cached", "--no-renames", "--name-only", "-z", base or "HEAD", "--").split("\0"))
    paths.update(git(repo, "ls-files", "-z", "--others", "--exclude-standard").split("\0"))
    paths.discard("")
    plan = {"base": name, "base_commit": base, "head": head, "changed": sorted(paths)}
    if force_full:
        reasons.append("显式要求全量检查")
    return plan, paths, reasons


def package_change(repo, base, path):
    """Compare installed dependency boundaries as well as scripts. Unknown changes block."""
    try:
        old = json.loads(git(repo, "show", f"{base}:{path}"))
        new = json.loads((repo / path).read_text())
        for data in (old, new):
            data.pop("version", None)
            if path == "package-lock.json":
                data["packages"][""].pop("version", None)
            else:
                data.pop("build", None)
        if old == new:
            return "version"
        if path == "package.json":
            for data in (old, new):
                for key in list(data["scripts"]):
                    if key.startswith(("verify:", "test:")) or key in {"test", "check", "check:steps", "check:quality"}:
                        del data["scripts"][key]
            if old == new:
                return "verification"
        # Only changes entirely contained in the known static toolchain qualify.
        for data in (old, new):
            package = data["packages"][""] if path == "package-lock.json" else data
            for key in list(package.get("devDependencies", {})):
                if static_tool(key):
                    del package["devDependencies"][key]
            for key in list(data.get("packages", {})):
                if static_tool(key.removeprefix("node_modules/")):
                    del data["packages"][key]
        if old == new:
            return "quality-tools"
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.CalledProcessError):
        pass
    return None


def static_tool(name):
    return name in {"prettier", "markdownlint-cli2", "eslint", "stylelint", "typescript-eslint"} or name.startswith(
        ("@eslint/", "eslint-plugin-", "eslint-config-", "stylelint-config-")
    )
