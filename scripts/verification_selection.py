"""Refine known display-only edits and isolate opt-in Playwright workloads."""

import ast
import json
import subprocess
from pathlib import Path

FEATURES = "server_app/domains/system_features/service.py"
FIXTURE = "tests/e2e/fixtures.ts"
CAPTURES = {"tests/e2e/documentation-capture.capture.ts", "tests/e2e/ui-ux-review.capture.ts"}
# Only helpers with no application or runner entry points. Keep compatibility metadata,
# shared setup and unknown helpers on the conservative path.
HELPERS = {
    FIXTURE,
    "tests/e2e/desktopTiming.ts",
    "tests/e2e/desktopScrollProbe.ts",
    "tests/e2e/desktopProfile.ts",
    "tests/e2e/desktopCoverageProbe.ts",
    "tests/e2e/mobileCoverageData.ts",
    "tests/e2e/mobileCoverageProbe.ts",
}
DISPLAY_AREAS = {
    FEATURES: "feature-labels",
    "src/react/features/settings/SystemFeaturesView.tsx": "feature-labels",
    "src/react/features/feedback/FeedbackDiagnosticsPreview.tsx": "feedback-labels",
    "src/react/features/billing/BillingView.tsx": "billing-title",
}


def previous(repo, base, path):
    result = subprocess.run(["git", "show", f"{base}:{path}"], cwd=repo, capture_output=True, text=True, check=False)
    return result.stdout if result.returncode == 0 else None


def analyze(repo, script, data):
    result = subprocess.run(
        ["node", str(Path(__file__).with_name(script))],
        cwd=repo,
        input=json.dumps(data),
        capture_output=True,
        text=True,
        check=True,
        timeout=45,
    )
    return json.loads(result.stdout)


def feature_labels(source):
    """Mask only audit display names. Feature keys, authorization and writes must match."""
    tree = ast.parse(source)
    labels = []
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and getattr(node.targets[0], "id", "") == "MODULES":
            if not isinstance(node.value, ast.Dict):
                raise ValueError("Expected a literal feature map")
            for value in node.value.values:
                if not isinstance(value, ast.Constant) or not isinstance(value.value, str):
                    raise ValueError("Expected a literal module label")
                labels.append(value.value)
                value.value = ""
    return ast.dump(tree), labels


def display_edits(repo, base, modified):
    candidates = {
        path
        for path in modified
        if path == "src/react/features/shell/workspaceNavigation.ts"
        or (path.startswith("src/react/features/") and path.endswith(".tsx") and not path.endswith(".test.tsx"))
    }
    before = {path: old for path in sorted(candidates) if (old := previous(repo, base, path))}
    result = analyze(repo, "verification_display.mjs", before) if before else {}
    if FEATURES in modified and (source := previous(repo, base, FEATURES)):
        old, names = feature_labels(source)
        new, current = feature_labels((repo / FEATURES).read_text())
        if old == new and names != current:
            result[FEATURES] = sorted({name for a, b in zip(names, current, strict=True) if a != b for name in (a, b)})
    return result


def label_tests(repo, files, edits):
    # Also catch assertions that still use a previous name and were missed in a rename.
    literals = {quote + text + quote for words in edits.values() for text in words if text.strip() for quote in "'\"`"}
    if literals:
        for path in files:
            if (path.startswith("src/") and path.endswith((".test.ts", ".test.tsx"))) or (
                path.startswith("tests/e2e/") and path.endswith(".spec.ts")
            ):
                source = (repo / path).read_text()
                if any(token in source for token in literals):
                    yield path


def browser_edits(repo, base, files, changed, selected):
    """Split directly edited browser specs and affected callers into regular and opt-in suites."""
    helpers = sorted(HELPERS & changed & files)
    # Only a helper edit needs an import graph for the entire test tree.
    sources = (
        {path for path in files if path.startswith("tests/e2e/") and path.endswith(".ts")}
        if helpers
        else {path for path in selected if "UI_" in (repo / path).read_text()}
    )
    analysis = {"traces": {}, "optIn": {}}
    if sources:
        data = {
            "files": sorted(sources),
            "fixtureBefore": previous(repo, base, FIXTURE) if FIXTURE in helpers else None,
            "helpers": helpers,
        }
        analysis = analyze(repo, "verification_e2e.mjs", data)
    gates = {**analysis["optIn"], **dict.fromkeys(CAPTURES & files, "capture")}
    traces = analysis["traces"]
    selected = selected | (changed & CAPTURES & files)
    for trace in traces.values():
        selected.update(trace["consumers"])
    opt_in = {path: gates[path] for path in sorted(selected & gates.keys())}
    return selected - opt_in.keys(), traces, opt_in
