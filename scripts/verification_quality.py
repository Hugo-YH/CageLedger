"""Incremental per-file checks. Contract gates still see their entire graph."""

import sys
from pathlib import Path

from release_runtime import require

JS = (".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx")
FORMAT = (*JS, ".css", ".md", ".json", ".jsonc", ".yml", ".yaml", ".html")
APPLICATION_CHECKS = {
    "check:frontend-lifecycle",
    "check:api",
    "check:ui-contract",
    "check:style-ownership",
    "check:antd-design",
}
STATIC = {
    *APPLICATION_CHECKS,
    "check:architecture",
    "typecheck",
    "lint:md",
    "lint:ts",
    "lint:css",
}


def static_job(job):
    return (
        job[0].startswith("node_modules/.bin/")
        or job[0] in {"bash", "shellcheck", "git"}
        or job[1:3] == ["-m", "ruff"]
        or job[:2] == ["node", "--test"]
        or job[1:2] == ["node_modules/prettier/bin/prettier.cjs"]
        or job[:2] == ["npm", "run"]
        and job[2] in STATIC
    )


def quality_jobs(repo, plan):
    if plan["scope"] in {"blocked", "clean"}:
        return []
    if plan["scope"] == "full" or "quality-tools" in plan.get("areas", ()):
        return [["npm", "run", "check:quality"]]
    changed = plan["changed"]
    files = [
        p for p in changed if (repo / p).is_file() and not p.startswith(("docs/archives/", "src/vendor/", ".agents/"))
    ]
    jobs = []

    def add(cmd, paths):
        if paths:
            jobs.append([*cmd, *paths])

    md = [p for p in files if p.endswith(".md")]
    add(["node_modules/.bin/markdownlint-cli2", "--no-globs"], [":" + p for p in md])
    add(["node", "node_modules/prettier/bin/prettier.cjs", "--check", "--"], [p for p in files if p.endswith(FORMAT)])
    # These Markdown files are also inputs to global contract checks.
    if "wiki/API接口清单.md" in changed:
        jobs.append(["npm", "run", "check:api"])
    if "docs/contracts/ui-component-standard.md" in changed:
        jobs.append(["npm", "run", "check:ui-contract"])
    if plan["scope"] == "docs":
        return jobs or [["git", "diff", "--check", plan["base_commit"], "--", *changed]]
    js = [p for p in files if p.endswith(JS)]
    py = [p for p in files if p.endswith(".py")]
    css = [p for p in files if p.endswith(".css")]
    sh = [p for p in files if p.endswith(".sh")]
    # Include the sourced helper in both ShellCheck and its cache key.
    if "scripts/build_container_package.sh" in sh and "scripts/docker_local.sh" not in sh:
        sh.append("scripts/docker_local.sh")
    add(["node_modules/.bin/eslint", "--max-warnings", "0", "--"], js)
    add(["node_modules/.bin/stylelint", "--"], css)
    add([sys.executable, "-m", "ruff", "check", "--"], py)
    add([sys.executable, "-m", "ruff", "format", "--check", "--"], py)
    add(["shellcheck", "--"], sh)
    for path in sh:
        jobs.append(["bash", "-n", "--", path])
    # Include deletions. Global graphs must also see unchanged importers.
    frontend = any(p.startswith(("src/", "tests/e2e/", "vite.config.", "playwright", "index.html")) for p in changed)
    source_ui = any(p.startswith(("src/", "vite.config.", "index.html")) and ".test." not in p for p in changed)
    server = any(p.startswith(("server_app/", "server.py")) for p in changed)
    if frontend and any(p.endswith(JS) for p in changed):
        jobs.append(["npm", "run", "typecheck"])
    if source_ui:
        jobs.extend(
            [
                ["npm", "run", name]
                for name in (
                    "check:frontend-lifecycle",
                    "check:ui-contract",
                    "check:style-ownership",
                    "check:antd-design",
                )
            ]
        )
    if not frontend and "frontend-contract" in plan.get("areas", ()):
        jobs.append(["npm", "run", "check:frontend-lifecycle"])
    if (
        server
        or any(p.startswith(("src/react/api/", "src/contracts/", "wiki/API接口清单.md")) for p in changed)
        or "api-contract" in plan.get("areas", ())
    ):
        jobs.append(["npm", "run", "check:api"])
    if any(p.endswith((".ts", ".tsx", ".py", ".css", "check_architecture.mjs")) for p in changed) or not jobs:
        jobs.append(["npm", "run", "check:architecture", "--", "--enforce"])
    require(jobs, "未选择任何检查")
    return [list(job) for job in dict.fromkeys(map(tuple, jobs))]


def playwright_spec(path):
    return path.startswith("tests/e2e/") and path.endswith(".spec.ts")


def static_paths(repo, job, tracked):
    """Return auditable scope for the input signature, including configuration and shared rules."""
    if (
        job[0] in ("bash", "shellcheck")
        or job[1:3] == ["-m", "ruff"]
        or "prettier.cjs" in job[1]
        or job[0].endswith("markdownlint-cli2")
    ):
        files = {p.removeprefix(":") for p in job if p.removeprefix(":") in tracked}
        for name in tracked:
            if Path(name).name.startswith(
                (
                    ".prettier",
                    ".editorconfig",
                    ".markdownlint",
                    ".ruff.toml",
                    "ruff.toml",
                    "pyproject.toml",
                    ".shellcheckrc",
                    ".gitignore",
                )
            ):
                files.add(name)
        return files
    # The application contract checkers scan production sources and their
    # manifests. Architecture, ESLint and tsc also read Playwright sources.
    if job[:2] == ["npm", "run"] and job[2] in APPLICATION_CHECKS:
        return {p for p in tracked if not playwright_spec(p)}
    if job[:3] == ["npm", "run", "typecheck"]:
        return {p for p in tracked if p.startswith(("src/", "tests/e2e/", "vite.config.", "playwright", "tsconfig"))}
    if job[0].endswith("stylelint"):
        return {p for p in tracked if p.endswith(".css") or "stylelint" in p}
    return tracked
