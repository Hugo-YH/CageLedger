"""Playwright receipts are indexed by case. Scheduling groups are disposable."""

import json
import re
import subprocess
import time
from collections import defaultdict
from pathlib import Path

from release_runtime import atomic_json, digest, hashed, require
from verification_reports import DEV_PROBES, RENDER_PREFIXES, Group, inspect_group
from verification_selection import analyze

INVALID = (OSError, ValueError, TypeError, KeyError, RuntimeError, AttributeError, IndexError, OverflowError)
BATCH = "case-evidence.json"


def titles(suites, parents=()):
    for suite in suites:
        # The outer suite represents the file. Playwright's test-list uses the
        # rootDir-relative file name followed by each describe and test title.
        name = suite.get("title")
        chain = (*parents, name) if name else parents
        for spec in suite.get("specs", []):
            yield spec, (spec["file"], *chain[1:], spec["title"])
        yield from titles(suite.get("suites", []), chain)


def context(shared, engine, env):
    prefixes = ("LIBGL_", "MESA_", "GALLIUM_", "FONTCONFIG_", *RENDER_PREFIXES[engine])
    rendering = {k: v for k, v in env.items() if k.startswith(prefixes) or k == "LP_NUM_THREADS"}
    return hashed(["browser-case-v1", shared, engine, rendering])


def identities(repo, files, catalogs, selected, contexts, use_build):
    paths = {"tests/e2e/" + file for catalog in selected.values() for file, _ in catalog.values()}
    sources = {path: {} for path in sorted(paths) if (repo / path).is_file()}
    # Browser tests are independent entry points. A direct cross-spec read
    # breaks that boundary and cannot safely use an isolated case key.
    readers = {path for path in sources if re.search(r"""\.spec(?:\.ts)?['"`]""", (repo / path).read_text())}
    try:
        signatures = analyze(repo, "verification_cases.mjs", {"fingerprint": True, "files": sources}) if sources else {}
    except (OSError, ValueError, subprocess.SubprocessError):
        signatures = {}  # Retain file boundaries if local analysis was unavailable.
    keys, labels, atomic = {}, {}, set()
    for engine, selection in selected.items():
        sites = {}
        per_file = defaultdict(list)
        catalog = json.loads(Path(catalogs[engine]["path"]).read_text())
        for spec, parts in titles(catalog["suites"]):
            key, file = spec["id"], spec["file"]
            if key not in selection:
                continue
            path = "tests/e2e/" + file
            per_file[file].append(key)
            site = signatures.get(path, {}).get(f"{spec['line']}:{spec['column']}")
            if (
                path in readers
                or not site
                or any(not p.strip() or p != p.strip() or re.search(r"[\r\n›]", p) for p in parts)
            ):
                atomic.add((engine, file))
            sites[key] = site
            labels[engine, key] = " › ".join(parts)
        for file, ids in per_file.items():
            names = {labels[engine, key] for key in ids}
            # --test-list also matches suite prefixes.
            if len(names) != len(ids) or any(
                " › ".join(parts[:i]) in names
                for label in names
                for parts in [label.split(" › ")]
                for i in range(2, len(parts))
            ):
                atomic.add((engine, file))
            for key in ids:
                body = [files[file], sorted(ids)] if (engine, file) in atomic else sites[key]
                if "tests/e2e/" + file in readers:
                    body = [body, files]
                built = use_build and file not in DEV_PROBES
                keys[engine, key] = hashed([contexts[engine], built, key, selection[key], labels[engine, key], body])
    return keys, labels, atomic


def inspect_origin(directory, receipt, engine, built, keys):
    """Reopen the original, unmodified Playwright report, including any failed siblings."""
    path = directory / BATCH
    require(path.resolve() == path and digest(path) == receipt, "Browser case receipt changed")
    data = json.loads(path.read_text())
    require(
        keys
        and data["engine"] == engine
        and data["built"] is built
        and all(data["keys"][key] == value for key, value in keys.items()),
        "Browser case inputs changed",
    )
    catalog = {key: (file, tags) for key, (file, tags) in data["catalog"].items()}
    original = Group(engine, built, tuple(sorted({entry[0] for entry in catalog.values()})), tuple(sorted(catalog)))
    require(data["exit_code"] in (0, 1), "Abnormal browser exit")
    evidence = inspect_group(directory, original, catalog, failed=data["exit_code"] == 1)
    require(evidence["sha256"] == data["sha256"], "Browser evidence changed")
    failures = evidence.pop("failed_ids", [])
    require(set(keys) <= catalog.keys() and set(keys).isdisjoint(failures), "Missing or failed browser case")
    evidence["sha256"][BATCH] = receipt
    return {**evidence, "ids": sorted(keys), "command": data["command"]}


class CaseCache:
    def __init__(self, cache, state, selected, keys, atomic):
        self.root = cache / "cases"
        self.state = state.resolve()
        self.selected = selected
        self.keys = keys
        self.atomic = atomic

    def index(self, engine, key):
        return self.root / (self.keys[engine, key] + ".json")

    def failure(self, engine, key):
        # A failed ID should still run first after its body (and cache key) changes.
        return self.root / "failures" / (hashed([engine, key]) + ".json")

    def invalidate(self, group):
        for key in group.ids:
            self.index(group.engine, key).unlink(missing_ok=True)

    def save(self, group, directory, command, evidence):
        engine = group.engine
        catalog = self.selected[engine]
        failed = set(evidence.get("failed_ids", []))
        blocked = {catalog[key][0] for key in failed if (engine, catalog[key][0]) in self.atomic}
        path = directory / BATCH
        atomic_json(
            path,
            {
                "engine": engine,
                "built": group.built,
                "command": command,
                "exit_code": int(bool(failed)),
                "keys": {key: self.keys[engine, key] for key in group.ids},
                "catalog": {key: catalog[key] for key in group.ids},
                "sha256": evidence["sha256"],
            },
        )
        pointer = {"directory": str(directory), "receipt": digest(path)}
        for key in group.ids:
            marker = self.failure(engine, key)
            if key in failed:
                atomic_json(marker, pointer)
            elif catalog[key][0] not in blocked:
                atomic_json(self.index(engine, key), pointer)
                marker.unlink(missing_ok=True)

    def lookup(self, use_build, no_reuse):
        by_origin = defaultdict(dict)
        pending = {engine: dict(catalog) for engine, catalog in self.selected.items()}
        reused = []
        for engine, catalog in self.selected.items():
            files = defaultdict(list)
            for key, (file, _) in catalog.items():
                files[file].append(key)
            for file, ids in files.items():
                # Shared-state suites can only resume as an intact cohort.
                groups = [ids] if (engine, file) in self.atomic else [[key] for key in ids]
                for members in groups:
                    if no_reuse or any(self.failure(engine, key).is_file() for key in members):
                        continue
                    try:
                        pointers = []
                        for key in members:
                            path = self.index(engine, key)
                            require(not path.is_symlink() and path.is_file(), "Missing case index")
                            pointers.append(json.loads(path.read_text()))
                        origin = pointers[0]
                        require(all(item == origin for item in pointers), "Split shared suite")
                        directory = Path(origin["directory"])
                        require(
                            directory.resolve() == directory and directory.is_relative_to(self.state),
                            "Redirected case evidence",
                        )
                        built = use_build and file not in DEV_PROBES
                        by_origin[engine, built, directory, origin["receipt"]].update(
                            {key: self.keys[engine, key] for key in members}
                        )
                    except INVALID:
                        continue
        for (engine, built, directory, receipt), keys in by_origin.items():
            started = time.monotonic()
            try:
                evidence = inspect_origin(directory, receipt, engine, built, keys)
            except INVALID:
                continue
            for key in keys:
                del pending[engine][key]
            reused.append(
                {
                    "engine": engine,
                    "built": built,
                    "count": len(keys),
                    "status": "reused",
                    "elapsed_seconds": round(time.monotonic() - started, 3),
                    **evidence,
                }
            )
        return pending, reused

    def prioritize(self, pending):
        priority = {}
        for engine, catalog in pending.items():
            failed = {key for key in catalog if self.failure(engine, key).is_file()}
            files = {catalog[key][0] for key in failed if (engine, catalog[key][0]) in self.atomic}
            priority[engine] = {key: value for key, value in catalog.items() if key in failed or value[0] in files}
            for key in priority[engine]:
                del catalog[key]
        return priority
