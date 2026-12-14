"""Build immutable UI snapshots and run isolated, serial browser comparisons under the host guard."""

import argparse
import gzip
import hashlib
import json
import re
import signal
import subprocess
from pathlib import Path
from uuid import uuid4

from release_browsers import managed_pdf_browser
from release_runtime import ROOT, Runner, atomic_json, cases, isolation_environment, require
from verification_host import host_task_lock
from verify_local import commands, verification_guard

BASE = ROOT / "tmp" / "desktop-performance"


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root)


def build(source, label, runner, job, profile):
    plugin = source / "scripts" / "desktopProfilePlugin.ts"
    require(not profile or plugin.is_file(), "Apply the diagnostic Vite configuration to the isolated source first")
    target = BASE / label
    target.mkdir(parents=True, exist_ok=False)
    env = isolation_environment()
    env.update(CAGELEDGER_DESKTOP_PROFILE="1" if profile else "0", RAYON_NUM_THREADS="2")
    public = target / "web-dist"
    inputs = ("diff", "HEAD", "--", "src", "vite.config.ts", "index.html", "package*.json")
    diff = git(source, *inputs)
    (target / "source.diff").write_bytes(diff)
    runner.run(["npm", "run", "build:app", "--", "--outDir", str(public)], job / "build.log", env=env)
    require(git(source, *inputs) == diff, "Source changed during build")
    html = (public / "index.html").read_text()
    entry = re.findall(r'(?:src|href)="(/assets/[^"]+\.(?:js|css))"', html)
    require(entry and "/src/main.tsx" not in html, "Missing built frontend")
    assets = {
        "/" + path.relative_to(public).as_posix(): {
            "size": path.stat().st_size,
            "gzip": len(gzip.compress(path.read_bytes(), compresslevel=6, mtime=0)),
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }
        for path in sorted((public / "assets").iterdir())
        if path.suffix in (".js", ".css")
    }
    atomic_json(
        target / "build.json",
        {
            "sha": git(source, "rev-parse", "HEAD").decode().strip(),
            "patch": hashlib.sha256(diff).hexdigest(),
            "version": json.loads((source / "package.json").read_text())["version"],
            "lockfile": hashlib.sha256((source / "package-lock.json").read_bytes()).hexdigest(),
            "profile": profile,
            "profilePlugin": hashlib.sha256(plugin.read_bytes()).hexdigest() if profile else None,
            "entry": entry,
            "assets": assets,
        },
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("build", "profile", "compare", "diagnose", "trial", "factors", "interaction"))
    parser.add_argument("labels", nargs="+")
    parser.add_argument("--source", type=Path, default=ROOT)
    args = parser.parse_args()
    source = args.source.resolve()
    require(all(re.fullmatch("[a-z0-9-]+", label) for label in args.labels), "Invalid label")
    require(len(set(args.labels)) == len(args.labels) and "runs" not in args.labels, "Duplicate or reserved label")
    require("dev" not in args.labels or args.mode in ("compare", "trial"), "dev is reserved for dev server runs")
    require((source / ".git").is_file() and (ROOT / ".git").is_file(), "Use isolated Git worktrees")
    job = BASE / "runs" / uuid4().hex[:12]
    print(job, flush=True)
    with host_task_lock(), managed_pdf_browser(ROOT):
        guard = verification_guard(job / "host")
        require(guard.admit(), guard.reason)
        building = args.mode in ("build", "profile")
        runner = Runner(source if building else ROOT, guard)
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda _s, _f: runner.stopping.set())
        if building:
            for label in args.labels:
                build(source, label, runner, job / label, args.mode == "profile")
            return
        groups = 3 if args.mode in ("compare", "interaction") else 1
        for group in range(groups):
            for label in args.labels if group % 2 == 0 else [*reversed(args.labels[:2]), *args.labels[2:]]:
                directory = job / f"{group + 1}-{label}"
                env = isolation_environment()
                env["NODE_OPTIONS"] = "--max-old-space-size=3072"
                env.update(UI_DESKTOP_BENCH=args.mode, UI_DESKTOP_BUILD=label, CAGELEDGER_E2E_OUTPUT_DIR=str(directory))
                cmd = commands("e2e", ["tests/e2e/desktop-benchmark.spec.ts"])[0]
                log = directory / "command.log"
                print(directory, flush=True)
                runner.run(cmd, log, env=env)
                cases(json.loads((directory / "results.json").read_text()), "chromium", True)


if __name__ == "__main__":
    main()
