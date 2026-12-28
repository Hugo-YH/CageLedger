"""Run only named managed targets in an isolated, disposable checkout. Never run the full suite."""

import argparse
import json
import subprocess
import time
from pathlib import Path

scenarios = {
    "docs": [["verify:affected", "--base", "HEAD"]],
    "ui": [["test:target", "src/react/components/PageSkeleton.test.tsx"]],
    "frontend": [
        ["test:target", "src/domain/quantitySheets.test.ts", "src/react/features/billing/husbandry/model.test.ts"]
    ],
    "api": [["test:python:target", "tests.test_api_contracts", "tests.test_api_inventory"]],
    "shared": [
        [
            "test:target",
            "src/react/components/FilterableTableHeader.test.tsx",
            "src/react/components/dateFilterTree.test.ts",
        ]
    ],
    "cross": [
        [
            "test:python:target",
            "tests.test_husbandry_monthly_cages",
            "tests.test_quantity_balance_reconciliation",
            "tests.test_quantity_opening_balance",
            "tests.test_money_fields",
        ],
        ["test:target", "src/domain/iacucValidity.test.ts", "src/domain/technicalServiceMoney.test.ts"],
    ],
}
cg = Path("/sys/fs/cgroup")


def metric(name):
    return {k: int(v) for k, v in (x.split() for x in (cg / name).read_text().splitlines())}


def sample():
    cpu = metric("cpu.stat")
    return (
        time.monotonic(),
        cpu["usage_usec"],
        cpu["nr_periods"],
        cpu["nr_throttled"],
        int((cg / "memory.current").read_text()) - metric("memory.stat")["inactive_file"],
        int((cg / "memory.swap.current").read_text()),
        metric("memory.events")["oom_kill"],
    )


def run(root, name, job, cold, i):
    base = root.parent
    state = base / (root.name + "-verify-state")
    before = set(state.glob("*/results.json"))
    cmd = ["npm", "run", "--silent", job[0], "--", *job[1:]] + (["--no-reuse"] if cold else [])
    log = base / (f"{root.name}-{name}-{i}-{cold}-{job[0]}.log")
    samples = [sample()]
    with log.open("w") as f:
        p = subprocess.Popen(cmd, stdout=f, stderr=subprocess.STDOUT, cwd=root)
        while p.poll() is None:
            try:
                p.wait(timeout=0.1)
            except subprocess.TimeoutExpired:
                pass
            samples.append(sample())
    records = list(set(state.glob("*/results.json")) - before)
    if p.returncode or len(records) != 1:
        print("FAILED", cmd, log, log.read_text()[-800:])
        raise SystemExit(1)
    d = json.loads(records[0].read_text())
    if (
        d["status"] != "completed"
        or not d["steps"]
        or any(
            step["status"] not in {"passed", "reused"} or step.get("tests", {}).get("skipped") for step in d["steps"]
        )
    ):
        raise RuntimeError("Missing or incomplete verification")
    first, last = samples[0], samples[-1]
    duration = last[0] - first[0]
    cpu = [
        (b[1] - a[1]) / 1e6 / (b[0] - a[0]) for a, b in zip(samples, samples[1:], strict=False) if b[0] - a[0] > 0.05
    ]
    steps = [
        dict(
            t=s["elapsed_seconds"],
            status=s["status"],
            tests=s.get("tests", {}),
            workers=s.get("parallelism", {}).get("workers", 1),
        )
        for s in d["steps"]
    ]
    row = dict(
        scenario=name,
        cmd=job,
        iteration=i,
        cache="cold" if cold else "hot",
        elapsed=round(duration, 3),
        admission=d["admission_seconds"],
        cpu_avg=round((last[1] - first[1]) / 1e6 / duration, 3),
        cpu_peak=round(max(cpu, default=0), 3),
        rss_mib=round(max(t[4] for t in samples) / 2**20, 1),
        throttled=round(100 * (last[3] - first[3]) / max(1, last[2] - first[2]), 1),
        swap_mib=round(max(t[5] for t in samples) / 2**20, 1),
        oom=last[6] - first[6],
        steps=steps,
        peak_groups=d.get("peak_jobs", 1),
        evidence=records[0].parent.name,
    )
    print(name, i, cold, row["elapsed"], steps, flush=True)
    with (base / (root.name + ".jsonl")).open("a") as out:
        out.write(json.dumps(row) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("scenarios", nargs="*")
    args = parser.parse_args()
    root = args.checkout.resolve()
    if (
        root.name not in {"before", "after"}
        or root == Path(__file__).resolve().parents[1]
        or not (root / ".git").is_dir()
    ):
        raise SystemExit("Specify the disposable before or after clone")
    if (root.parent / (root.name + ".jsonl")).exists():
        raise SystemExit("Preserve previous results. Use a fresh benchmark directory.")
    if subprocess.check_output(["git", "status", "--porcelain"], cwd=root):
        raise SystemExit("Benchmark checkout must be clean.")
    for name in args.scenarios or scenarios:
        if name == "docs":
            target = root / "README.md"
            if target.is_symlink():
                raise RuntimeError("Redirected README")
            old = target.read_bytes()
            target.write_bytes(old + b"\n<!-- Incremental verification sample -->\n")
        try:
            if name == "docs":
                plan = json.loads(
                    subprocess.check_output(["npm", "run", "--silent", "verify:plan", "--", "--base", "HEAD"], cwd=root)
                )
                if plan["scope"] != "docs" or plan["changed"] != ["README.md"]:
                    raise RuntimeError("Untrusted documentation plan. Refusing to execute.")
            for i in range(1, 4):
                for cold in [True, False]:
                    for job in scenarios[name]:
                        run(root, name, job, cold, i)
        finally:
            if name == "docs":
                target.write_bytes(old)


if __name__ == "__main__":
    main()
