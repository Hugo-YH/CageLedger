"""Repair incomplete local history before entering the offline verification namespace."""

import os
import subprocess
import sys

from release_runtime import ROOT
from verification_baseline import baseline, git


def repair(repo):
    if baseline(repo, None)[1] or "gitea" not in git(repo, "remote").splitlines():
        return
    args = ["fetch", "--tags", "--no-recurse-submodules"]
    if git(repo, "rev-parse", "--is-shallow-repository").strip() == "true":
        args.append("--unshallow")
    subprocess.run([sys.executable, "scripts/gitea_git.py", *args, "gitea"], cwd=repo, check=True, timeout=120)


if __name__ == "__main__":
    flags = sys.argv[1:]
    if not any(arg in {"--full", "--dry-run", "--daily", "--base"} or arg.startswith("--base=") for arg in flags):
        try:
            repair(ROOT)
        except (OSError, subprocess.SubprocessError) as exc:
            raise SystemExit(f"无法补全发布基线，暂停验收。请同步 Gitea 标签及提交历史。{type(exc).__name__}") from None
    os.execvp(
        "bwrap",
        [
            "bwrap",
            "--unshare-user",
            "--unshare-net",
            "--unshare-pid",
            "--unshare-uts",
            "--hostname",
            "cageledger-verify",
            "--die-with-parent",
            "--bind",
            "/",
            "/",
            "--dev",
            "/dev",
            "--proc",
            "/proc",
            "--",
            sys.executable,
            "scripts/verify_local.py",
            "affected",
            *flags,
        ],
    )
