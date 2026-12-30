"""Exact-once Playwright coverage and resumable evidence for managed browser checks."""

import hashlib
import json
import math
import re
import time
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from statistics import median

from release_pipeline import verify_compatibility_catalog
from release_runtime import atomic_json, cases, digest, hashed, require, specs
from verification_cache import command_proof
from verification_timing import balanced_shards, estimates

# These probes import real source modules or instrument development dependencies.
DEV_PROBES = {"dashboard-performance.spec.ts", "scanner-focus.spec.ts", "intake-print-layout.spec.ts"}
# Split receipts are historical records. The API rightly refuses a fixture DELETE.
# Give each scenario its own disposable server so list ordering and counts stay independent.
ISOLATED_SPECS = {"husbandry.spec.ts", "intake-split-delivery.spec.ts", "quantity-purchase.spec.ts"}
# Scanner decoding also has a short wall-clock budget.
TIMING_SPECS = {"ui-performance.spec.ts", "scanner-multi.spec.ts"}
# Checkpoint smaller groups. An indivisible file may exceed either packing target.
MAX_CASES = 24
MAX_GROUP_SECONDS = 300

# A renderer override can change layout, animation timing or screenshots.
# Mesa, llvmpipe and font settings also affect engines other than WebKit.
RENDER_PREFIXES = {
    "chromium": ("CHROME_", "CHROMIUM_"),
    "firefox": ("MOZ_",),
    "webkit": ("WEBKIT_", "WPE_"),
}


@dataclass(frozen=True)
class Group:
    engine: str
    built: bool
    files: tuple[str, ...]
    ids: tuple[str, ...]
    recent_failure: bool = False

    @property
    def exclusive(self):
        # Development servers share Vite's cache.
        return self.recent_failure or not self.built or not TIMING_SPECS.isdisjoint(self.files)

    def key(self, inputs, command, catalog, environment):
        shared, contents = inputs
        prefixes = ("LIBGL_", "MESA_", "GALLIUM_", "FONTCONFIG_") + RENDER_PREFIXES[self.engine]
        rendering = {k: v for k, v in environment.items() if k.startswith(prefixes) or k == "LP_NUM_THREADS"}
        return hashed(
            {
                "schema": 3,
                "fingerprint": shared,
                "rendering": rendering,
                "command": command,
                "engine": self.engine,
                "built": self.built,
                "files": {name: contents[name] for name in self.files},
                "ids": self.ids,
                "catalog": {key: catalog[key] for key in self.ids},
            }
        )


def catalog_cases(repo, report, engine):
    cases(report, engine, False)
    verify_compatibility_catalog(repo, report)
    entries = {}
    for spec in specs(report["suites"]):
        file = spec["file"]
        require(
            re.fullmatch(r"(?:[\w-]+/)*[\w.-]+\.spec\.ts", file) and (repo / "tests/e2e" / file).is_file(),
            "Unexpected browser spec file",
        )
        tags = sorted(spec.get("tags", []))
        if engine != "chromium":
            require(any(tag.lstrip("@").startswith("compat-") for tag in tags), "Untagged compatibility case")
        entries[spec["id"]] = (file, tags)
    return entries


def filter_catalog(engine, report, catalog, case_targets, *, strict_sites=False):
    """Resolve source sites on each engine. A loop can register several IDs at one location."""
    locations = defaultdict(dict)
    positions = {}
    excluded = defaultdict(list)
    excluded_ids = set()
    titles = {}
    for spec in specs(report["suites"]):
        file = spec["file"]
        if "tests/e2e/" + file in case_targets:
            site = spec["line"], spec["column"]
            require(all(type(value) is int and value > 0 for value in site), f"无效的用例位置：{file}")
            locations[file][spec["id"]] = site
            titles[spec["id"]] = spec.get("title")
    for path, selectors in case_targets.items():
        file = path.removeprefix("tests/e2e/")
        require(selectors, f"空的用例选择：{path}")
        available = locations[file]
        positions[file] = set()
        for selector in selectors:
            if "tag" in selector:
                tag = selector["tag"]
                matches = {site for key, site in available.items() if tag in {t.lstrip("@") for t in catalog[key][1]}}
                require(matches, f"{engine} 缺少必测用例：{path} @{tag}")
                positions[file].update(matches)
            else:
                site = selector["line"], selector["column"]
                keys = [key for key, location in available.items() if location == site]
                if not keys and (strict_sites or engine == "chromium"):
                    # Compatibility catalogs contain only tagged cases. The primary must resolve every site.
                    raise RuntimeError(f"{engine} 未发现指定的浏览器用例：{path}:{site[0]}:{site[1]}")
                if "variants" in selector:
                    variants = set(selector["variants"])
                    chosen = set(selector["selectedTitles"])
                    actual = {titles[key] for key in keys}
                    require(
                        chosen
                        and chosen <= variants
                        and len(actual) == len(keys)
                        and all(t and t.strip() == t and not re.search(r"[\r\n›]", t) for t in variants)
                        and (actual == variants if engine == "chromium" else actual <= variants),
                        f"{engine} 参数化用例与计划不一致：{path}",
                    )
                    excluded[file].extend(sorted(actual - chosen))
                    excluded_ids.update(key for key in keys if titles[key] not in chosen)
                    keys = [key for key in keys if titles[key] in chosen]
                if keys:
                    positions[file].add(site)
    selected = {
        key: entry
        for key, entry in catalog.items()
        if (file := entry[0]) not in positions or (locations[file][key] in positions[file] and key not in excluded_ids)
    }
    return selected, positions, excluded


def selected_cases(engine, catalog, targets, *, compat_targets=()):
    """Select changed files on every engine and require extra smoke files only in the compatibility catalog."""
    requested = {name.removeprefix("tests/e2e/") for name in targets}
    # A changed Chromium spec may have no @compat cases. Explicit compatibility files must always contribute cases.
    required = requested if engine == "chromium" else {name.removeprefix("tests/e2e/") for name in compat_targets}
    if not requested and not required:
        return catalog
    missing = required - {file for file, _ in catalog.values()}
    require(not missing, f"{engine} 未发现指定的浏览器测试文件：{sorted(missing)}")
    selected = requested | required
    return {key: value for key, value in catalog.items() if value[0] in selected}


def browser_history(state, selected, use_build):
    """Read bounded local timing hints, never test outcomes for reuse."""
    samples = defaultdict(list)
    cutoff = time.time() - 30 * 86400
    summaries = sorted(state.glob("*/browser-results.json"), reverse=True)
    invalid = (OSError, ValueError, TypeError, KeyError, RuntimeError, AttributeError, IndexError, OverflowError)
    for path in summaries[:12]:
        try:
            if not path.is_file() or path.resolve() != path or path.stat().st_mtime < cutoff:
                continue
            summary = json.loads(path.read_text())
            if summary["status"] not in ("passed", "failed") or not isinstance(summary["groups"], list):
                continue
        except invalid:
            continue
        for entry in summary["groups"]:
            try:
                engine = entry["engine"]
                if entry["status"] not in ("passed", "failed") or engine not in selected:
                    continue
                if not any(key in selected[engine] for key in entry["ids"]):
                    continue
                report = Path(entry["report"])
                if not report.is_file() or report.resolve() != report or not report.is_relative_to(path.parent):
                    continue
                relative = report.relative_to(path.parent / entry["name"])
                raw = report.read_bytes()
                if hashlib.sha256(raw).hexdigest() != entry["sha256"][str(relative)]:
                    continue
                data = json.loads(raw)
                failed = entry["status"] == "failed"
                failures = mixed_failures(data, engine) if failed else []
                if failures != entry.get("failed_ids", []) or data["config"].get("shard"):
                    continue
                if sorted(key for key, _ in cases(data, engine, not failed)) != entry["ids"]:
                    continue
                for spec in specs(data["suites"]):
                    key, file = spec["id"], spec["file"]
                    if selected[engine].get(key) != (file, sorted(spec.get("tags", []))):
                        continue
                    if entry["built"] is not (use_build and file not in DEV_PROBES):
                        continue
                    duration = spec["tests"][0]["results"][0]["duration"]
                    # Keep failure durations separate. Only their presence affects
                    # scheduling, never the median of successful runs or case reuse.
                    prefix = "failed/" if key in failures else ""
                    bucket = samples[f"{prefix}{engine}/{key}"]
                    if type(duration) in (int, float) and 0 < duration <= 3_600_000 and len(bucket) < 5:
                        bucket.append(duration / 1000)
            except invalid:
                continue
    return {key: median(values) for key, values in samples.items() if values}


def groups(engine, selected, use_build, *, limit=MAX_CASES, seconds=None, lanes=1, recent_failures=()):
    files = defaultdict(list)
    for key, (file, _) in selected.items():
        files[file].append(key)

    sensitive = {selected[key][0] for key in recent_failures if key in selected}

    def batch(built, names, ids):
        return Group(engine, built, tuple(names), tuple(sorted(ids)), not sensitive.isdisjoint(names))

    for file in sorted(files.keys() & (ISOLATED_SPECS | TIMING_SPECS | sensitive)):
        yield batch(use_build and file not in DEV_PROBES, [file], files.pop(file))

    # Source probes are exclusive. Only the checked build benefits from extra groups.
    for built in (False, True):
        names = sorted(file for file in files if (use_build and file not in DEV_PROBES) == built)
        if not names:
            continue
        sizes = {name: len(files[name]) for name in names}
        count = math.ceil(sum(sizes.values()) / limit)
        costs = estimates([key for name in names for key in files[name]], seconds or {})
        weights = {name: sum(costs[key] for key in files[name]) for name in names}
        seconds_limit = MAX_GROUP_SECONDS if seconds else None
        if seconds_limit:
            count = max(count, math.ceil(sum(weights.values()) / seconds_limit))
        if built:
            # Avoid paying server startup for tiny batches. Cold runs use the case count.
            target = 45 if seconds else 12
            count = max(count, min(lanes, math.ceil(sum(weights.values()) / target)))
        for shard in balanced_shards(names, count, weights, sizes=sizes, limit=limit, seconds_limit=seconds_limit):
            ordered_files = sorted(shard)
            yield batch(built, ordered_files, [key for name in ordered_files for key in files[name]])


def verify_report(group, report, catalog, *, executed=True):
    ids = sorted(case for case, _ in cases(report, group.engine, executed))
    require(tuple(ids) == group.ids and not report["config"].get("shard"), "Browser case set differs from plan")
    for spec in specs(report["suites"]):
        require(catalog[spec["id"]] == (spec["file"], sorted(spec.get("tags", []))), "Browser spec or tags changed")
    return ids


def verify_totals(selected, executed):
    require(set(executed) <= set(selected), "Unexpected browser engine")
    for engine, expected in selected.items():
        actual = executed.get(engine, [])
        require(sorted(actual) == sorted(expected), f"{engine} coverage is missing, duplicated or unexpected")


def evidence_files(group):
    directory = "chromium" if group.engine == "chromium" else "compat/" + group.engine
    paths = [directory + "/results.json", "command.log", "command-cleanup.json", "isolation.json"]
    if group.engine != "chromium":
        paths.append("compat/run-summary.json")
    return paths


def mixed_failures(report, engine):
    """A completed failing run may prove independent passes, never an interrupted or incomplete run."""
    cases(report, engine, False)
    failures = []
    passed = 0
    for spec in specs(report["suites"]):
        (test,) = spec["tests"]
        (result,) = test["results"]
        require(result["retry"] == 0, "Retried browser case")
        errors = result.get("error") or result.get("errors")
        if spec["ok"] and test["status"] == "expected" and result["status"] == "passed" and not errors:
            passed += 1
        else:
            require(
                spec["ok"] is False
                and test["status"] == "unexpected"
                and result["status"] in ("failed", "timedOut")
                and errors,
                "Incomplete browser case",
            )
            failures.append(spec["id"])
    stats = report["stats"]
    require(
        failures
        and stats["unexpected"] == len(failures)
        and stats["expected"] == passed
        and stats["flaky"] == stats["skipped"] == 0,
        "Incomplete browser failure statistics",
    )
    return sorted(failures)


def inspect_group(directory, group, catalog, *, failed=False):
    files = evidence_files(group)
    for name in files:
        path = directory / name
        require(path.is_file() and path.resolve() == path, "Missing or redirected browser evidence")
    report = json.loads((directory / files[0]).read_text())
    failures = mixed_failures(report, group.engine) if failed else []
    ids = verify_report(group, report, catalog, executed=not failed)
    for spec in specs(report["suites"]):
        for test in spec["tests"]:
            for item in test["results"][0].get("attachments", []):
                if item.get("path"):
                    path = Path(item["path"])
                    require(
                        path.is_relative_to(directory) and path.is_file() and path.resolve() == path,
                        "Missing or redirected browser attachment",
                    )
                    files.append(str(path.relative_to(directory)))
    cleanup = json.loads((directory / "command-cleanup.json").read_text())
    require(cleanup["complete"] is True and cleanup["remaining"] == [], "Browser processes remained")
    isolation = json.loads((directory / "isolation.json").read_text())
    require(
        isolation["owned_listener"] is True
        and isolation["removed"] is True
        and isolation["built"] is group.built
        and not Path(isolation["database"]).exists(),
        "Missing browser isolation evidence",
    )
    if group.engine != "chromium":
        runs = json.loads((directory / "compat/run-summary.json").read_text())["runs"]
        require(
            len(runs) == 1 and runs[0]["browser"] == group.engine and runs[0]["exitCode"] == int(failed),
            "Incomplete compatibility run",
        )
    return {
        "ids": ids,
        **({"failed_ids": failures} if failed else {}),
        "directory": str(directory),
        "report": str(directory / files[0]),
        "sha256": {name: digest(directory / name) for name in files},
        "duration_ms": report["stats"]["duration"],
    }


def save_group(cache, key, directory, evidence):
    atomic_json(
        cache / (key + ".json"),
        {
            "fingerprint": key,
            "status": "passed",
            "exit_code": 0,
            "directory": str(directory),
            "sha256": evidence["sha256"],
        },
    )


def lookup_catalog(cache, key, state, repo, engine):
    try:
        receipt = cache / (key + ".json")
        if receipt.is_symlink():
            return None
        record = json.loads(receipt.read_text())
        path = Path(record["path"])
        require(
            record["fingerprint"] == key
            and record["exit_code"] == 0
            and path.is_relative_to(state.resolve())
            and path.resolve() == path
            and path.is_file()
            and digest(path) == record["sha256"]
            and command_proof(path.with_suffix(".log")) == record["proof"],
            "Invalid browser catalog receipt",
        )
        return path, catalog_cases(repo, json.loads(path.read_text()), engine)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, AttributeError, IndexError):
        return None


def verify_files(report):
    """Fail the combined run if earlier groups or source catalogs changed while later tests ran."""
    for info in report.get("preflight", {}).values():
        require(command_proof(Path(info["log"])) == info["proof"], "Browser preflight evidence changed")
    for info in report["catalogs"].values():
        path = Path(info["path"])
        require(path.resolve() == path and digest(path) == info["sha256"], "Browser catalog changed")
        require(command_proof(path.with_suffix(".log")) == info["proof"], "Catalog command evidence changed")
    for item in report["groups"]:
        directory = Path(item["directory"])
        for name, expected in item["sha256"].items():
            path = directory / name
            require(path.resolve() == path and digest(path) == expected, "Browser evidence changed")


def lookup_group(cache, key, state, group, catalog):
    try:
        path = cache / (key + ".json")
        if path.is_symlink():
            return None
        record = json.loads(path.read_text())
        directory = Path(record["directory"])
        require(
            record["fingerprint"] == key
            and record["status"] == "passed"
            and record["exit_code"] == 0
            and directory.resolve() == directory
            and directory.is_relative_to(state.resolve()),
            "Invalid browser receipt",
        )
        result = inspect_group(directory, group, catalog)
        if result["sha256"] == record["sha256"]:
            return result
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, AttributeError, IndexError):
        pass
    return None
