"""Pin the Gitea handoff outside the offline verification namespace."""

import argparse
import os
import re
import select
import signal
import socket
import subprocess
import sys
from contextlib import contextmanager

from gitea_git import git_environment
from release_runtime import ROOT, Runner, command, require
from verification_baseline import baseline, git

POLL_SECONDS = 60
REMOTE_TIMEOUT = 10
HANDOFF = "CAGELEDGER_VERIFY_HANDOFF"
BROWSERS = b"B"
FINISH = b"F"


def repair(repo):
    if baseline(repo, None)[1] or "gitea" not in git(repo, "remote").splitlines():
        return
    args = ["fetch", "--tags", "--no-recurse-submodules"]
    if git(repo, "rev-parse", "--is-shallow-repository").strip() == "true":
        args.append("--unshallow")
    subprocess.run([sys.executable, "scripts/gitea_git.py", *args, "gitea"], cwd=repo, check=True, timeout=120)


def check_handoff(repo, ref, head):
    require(git(repo, "rev-parse", "HEAD").strip() == head, f"本地 HEAD 与交接提交 {head} 不符，暂停验收")
    # Retry a transient transport error once. Never retry a conflicting SHA.
    env = git_environment()
    for attempt in range(2):
        try:
            remote = command(["git", "ls-remote", "--exit-code", "gitea", ref], repo, env=env, timeout=REMOTE_TIMEOUT)
            break
        except (OSError, RuntimeError, subprocess.SubprocessError):
            if attempt:
                raise RuntimeError(f"无法核对 Gitea {ref}，请检查网络和认证后续跑") from None
    revision, _, name = remote.partition("\t")
    require(name == ref and re.fullmatch("[0-9a-f]{40}", revision), "Gitea 分支响应不完整")
    require(
        revision == head,
        f"Gitea {ref} 与交接提交不同（{head} → {revision}）。暂停验收，请 fetch 核对差异后重新确定候选。",
    )


def watch(channel, repo, ref, head):
    # Accept only fixed checkpoints. The sandbox cannot choose a Git command,
    # remote or ref. A closed channel also stops a running group via healthy().
    while True:
        ready, _, _ = select.select([channel], [], [], POLL_SECONDS)
        request = channel.recv(1) if ready else None
        if request == b"":
            return
        require(request in (None, BROWSERS, FINISH), "未知的验收检查点")
        check_handoff(repo, ref, head)
        if request:
            channel.sendall(request)
            if request == FINISH:
                return


@contextmanager
def offline_channel():
    identity = os.environ.pop(HANDOFF, None)
    if not identity:
        yield None
        return
    # bwrap preserves stdin. Detach the private socket before starting any jobs.
    with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as channel:
        with open(os.devnull, "rb") as stdin:
            os.dup2(stdin.fileno(), 0)
        # A checkpoint may arrive while the preceding periodic check is in flight.
        channel.settimeout(4 * REMOTE_TIMEOUT + 5)
        yield CloudHandoff(identity, channel)


class CloudHandoff:
    def __init__(self, identity, channel):
        self.ref, self.head = identity.split("\t")
        self.channel = channel

    def confirm(self, stage):
        self.channel.sendall(stage)
        require(self.channel.recv(1) == stage, "交接检查未通过，暂停验收")


class CloudRunner(Runner):
    def __init__(self, repo, guard, handoff):
        super().__init__(repo, guard)
        self.handoff = handoff

    def healthy(self):
        super().healthy()
        if select.select([self.handoff.channel], [], [], 0)[0]:
            self.stopping.set()
            raise RuntimeError("交接监控已断开，停止验收并清理本轮进程")


def isolated_command(flags):
    return [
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
    ]


def main(flags):
    parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    parser.add_argument("--handoff", help="预期的完整 Gitea 交接提交 SHA")
    options, flags = parser.parse_known_args(flags)
    args = isolated_command(flags)
    env = {
        k: v
        for k, v in os.environ.items()
        if k not in (HANDOFF, "CAGELEDGER_GITEA_TOKEN", "CAGELEDGER_GITEA_REGISTRY_BASIC")
    }
    if {"--help", "-h", "--daily", "--dry-run"}.intersection(flags):
        if {"--help", "-h"}.intersection(flags):
            parser.print_help()
            sys.stdout.flush()
        require(options.handoff is None, "--handoff 只适用于云端实际发布验收")
        os.execvpe("bwrap", args, env)
    head = git(ROOT, "rev-parse", "HEAD").strip()
    require(options.handoff in (None, head), f"请检出指定的完整交接提交，当前 HEAD 为 {head}")
    branch = git(ROOT, "branch", "--show-current").strip() or "main"
    ref = f"refs/heads/{branch}"
    check_handoff(ROOT, ref, head)
    print(f"固定交接提交 gitea/{branch} {head}，每 {POLL_SECONDS} 秒复核", flush=True)
    if branch != "main":
        print("当前分支仅供回归，正式发布须在 main 上验收。", flush=True)
    if not any(arg in {"--full", "--base"} or arg.startswith("--base=") for arg in flags):
        try:
            repair(ROOT)
        except (OSError, subprocess.SubprocessError) as exc:
            raise RuntimeError(
                f"无法补全发布基线，暂停验收。请同步 Gitea 标签及提交历史。{type(exc).__name__}"
            ) from None

    env[HANDOFF] = f"{ref}\t{head}"
    monitor, client = socket.socketpair()
    interrupted = False

    def interrupt(_sig, _frame):
        nonlocal interrupted
        if not interrupted and monitor.fileno() >= 0:
            interrupted = True
            monitor.shutdown(socket.SHUT_RDWR)

    # The terminal and the Node launcher can both send interrupts. Only close
    # our channel once and let the isolated runner collect all cleanup proofs.
    previous = {sig: signal.signal(sig, interrupt) for sig in (signal.SIGINT, signal.SIGTERM)}
    try:
        with monitor, client, subprocess.Popen(args, cwd=ROOT, env=env, stdin=client, start_new_session=True) as child:
            client.close()
            try:
                watch(monitor, ROOT, ref, head)
            finally:
                monitor.close()
    finally:
        for sig, handler in previous.items():
            signal.signal(sig, handler)
    require(not interrupted, "用户中断云端验收")
    return child.returncode


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv[1:]))
    except (RuntimeError, OSError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error)) from None
