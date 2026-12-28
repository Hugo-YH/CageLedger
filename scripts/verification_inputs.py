"""Per-wave content and tool snapshots for independent receipts. Never persist a stat-only source key."""

import os
import shutil
from functools import cached_property

from release_runtime import command, digest, hashed
from verification_cache import kind, node_install, python_install, render_tools
from verification_dependencies import test_imports
from verification_quality import static_paths


class JobInputs:
    def __init__(self, repo, env):
        self.repo = repo
        self.env = env
        self.shared = {}
        self.digests = {}

    @cached_property
    def tracked(self):
        return set(
            command(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], self.repo).split("\0")
        ) - {""}

    @cached_property
    def node(self):
        return node_install(self.repo)

    @cached_property
    def python(self):
        return python_install()

    @cached_property
    def rendering(self):
        return render_tools(self.env)

    def source(self, paths):
        for name in paths - self.digests.keys():
            path = self.repo / name
            self.digests[name] = digest(path) if path.is_file() else "missing"
        return hashed({name: self.digests[name] for name in paths})

    def shared_source(self, category):
        if category not in self.shared:
            paths = self.tracked
            # Keep wiki, generated release notes and machine-readable contracts
            # in scope. Contributor notes and measurement logs are not runtime inputs.
            if category in {"frontend-unit", "backend-unit"}:
                paths = {
                    p
                    for p in paths
                    if p not in {"AGENTS.md", "CONTRIBUTING.md", "README.md"}
                    and not (p.startswith(("docs/analysis/", "docs/contracts/")) and p.endswith(".md"))
                }
            if category == "backend-unit":
                paths = {p for p in paths if not (p.startswith("tests/test_") and p.endswith(".py"))}
            if category == "frontend-unit":
                paths = {
                    p
                    for p in paths
                    if not (
                        p in {"server.py", "tests/fixtures/vite-data-boundary.mjs"}
                        or p.startswith("server_app/")
                        and p.endswith(".py")
                        or p.startswith("tests/test_")
                        and p.endswith(".py")
                        or p.startswith("tests/e2e/")
                        and p.endswith(".spec.ts")
                        or p.startswith("src/")
                        and p.endswith((".test.ts", ".test.tsx"))
                    )
                }
            self.shared[category] = self.source(paths)
        return self.shared[category]

    def python_scope(self, job):
        if job[1:2] != ["scripts/run_python_tests.py"]:
            return self.shared_source("global")
        pending = ["/".join(name.split(".")[:2]) + ".py" for name in job[2:]]
        specs = set()
        while pending:
            path = pending.pop()
            if path in specs:
                continue
            source = (self.repo / path).read_text()
            if any(
                token in source
                for token in ("__import__", "import_module", "glob(", "listdir(", "test_*.py", "discover(", ".md")
            ):
                return self.shared_source("global")
            specs.add(path)
            pending.extend(test_imports(path, source) - specs)
        return [self.shared_source("backend-unit"), self.source(specs)]

    def key(self, job):
        category = kind(job)
        if not category:
            return None
        try:
            tools = {}
            if category in {"frontend-unit", "static", "quality"}:
                tools["node"] = self.node
            if category in {"backend-unit", "quality"} or "ruff" in job or "check:api" in job:
                tools["python"] = self.python
            if category == "backend-unit" and (
                job[1:2] != ["scripts/run_python_tests.py"]
                or any(
                    marker in job[2]
                    for marker in (
                        "verification_",
                        "release_",
                        "cloud_",
                        "frontend_",
                        "node_",
                        "offline_package",
                        "runtime_",
                        "vite",
                        "browser",
                    )
                )
            ):
                tools["node"] = self.node
            if category == "backend-unit":
                tools["render"] = self.rendering
                if job[1:2] == ["scripts/run_python_tests.py"] and job[2].startswith("tests.test_offline_package"):
                    for tool in ("tar", "bash", "npm"):
                        tools[tool] = digest(shutil.which(tool))
            if job[0] in {"shellcheck", "bash", "git"}:
                tools[job[0]] = digest(shutil.which(job[0]))
            if category == "static":
                paths = static_paths(self.repo, job, self.tracked)
                paths = paths | {
                    p
                    for p in self.tracked
                    if p.startswith(
                        (
                            "scripts/verification_",
                            "scripts/verify_local.",
                            "scripts/run_python",
                            "package.",
                            "package-lock.",
                            "requirements",
                        )
                    )
                }
                scope = self.shared_source("global") if paths == self.tracked else self.source(paths)
            elif category == "backend-unit":
                scope = self.python_scope(job)
            elif category == "frontend-unit" and job[2] == "run" and not job[3].startswith("--"):
                specs = {
                    part.partition(":")[0]
                    for part in job[3:]
                    if part.partition(":")[0].endswith((".test.ts", ".test.tsx"))
                }
                if not specs or not specs <= self.tracked:
                    return None
                readers = (".md", "import.meta.glob", "node:fs", "readFile", "readdir")
                if any(
                    any(token in text for token in readers) for text in ((self.repo / p).read_text() for p in specs)
                ):
                    scope = self.shared_source("global")
                else:
                    scope = [self.shared_source(category), self.source(specs)]
            else:
                scope = self.shared_source("global")
            keys = (
                "TZ",
                "LANG",
                "LC_ALL",
                "NODE_OPTIONS",
                "NODE_ENV",
                "CAGELEDGER_EPHEMERAL_DB",
                "VITEST_POOL",
                "CI",
                "PYTHONHASHSEED",
                "PYTHONWARNINGS",
                "PYTHONOPTIMIZE",
                "VITE_CJS_TRACE",
                "NODE_ICU_DATA",
            )
            return hashed(
                {
                    "schema": 4,
                    "repo": str(self.repo),
                    "os": os.uname()[:1] + os.uname()[2:3] + os.uname()[4:],
                    "tools": tools,
                    "source": scope,
                    "command": job,
                    "env": {k: self.env.get(k) for k in keys},
                }
            )
        except (OSError, ValueError, RuntimeError, SyntaxError, ImportError, TypeError):
            return None
