"""Only narrow direct test edits with unchanged suite and setup semantics."""

import ast
import subprocess

from verification_selection import analyze, previous


def python_methods(path, before, after):
    def split(source):
        tree = ast.parse(source)
        tests = {}
        for cls in tree.body:
            if not isinstance(cls, ast.ClassDef):
                continue
            if (
                cls.decorator_list
                or len(cls.bases) != 1
                or ast.unparse(cls.bases[0]) not in {"unittest.TestCase", "TestCase"}
                or any(getattr(node, "name", "") in {"setUpClass", "tearDownClass"} for node in cls.body)
            ):
                continue
            for node in cls.body:
                if isinstance(node, ast.FunctionDef) and node.name.startswith("test_") and not node.decorator_list:
                    name = f"{cls.name}.{node.name}"
                    if name in tests:
                        raise ValueError("duplicate test name")
                    tests[name] = ast.dump(node)
                    node.body = []
        return ast.dump(tree), tests

    try:
        old, earlier = split(before)
        new, current = split(after)
        if old != new or earlier.keys() != current.keys() or "load_tests" in after:
            return []
        changed = {name for name in current if current[name] != earlier[name]}
        # A method reused as a helper, or a subclass, may affect other registrations.
        if any(after.count(name.split(".")[1]) != 1 for name in changed) or any(
            isinstance(cls, ast.ClassDef)
            and any(ast.unparse(base) in {name.split(".")[0] for name in changed} for base in cls.bases)
            for cls in ast.parse(after).body
        ):
            return []
        module = path.removesuffix(".py").replace("/", ".")
        return [f"{module}.{name}" for name in sorted(changed)]
    except (SyntaxError, ValueError):
        return []


def unit_cases(repo, base, paths, direct, tests, labels, dependencies):
    # Never narrow files also required by a business module or by an imported source.
    protected = {p for trace in dependencies.values() for p in trace["consumers"]}
    frontend, backend = {}, {}
    for path in sorted((direct["backend"] & paths) - tests["backend"] - protected):
        before = previous(repo, base, path)
        if before and (methods := python_methods(path, before, (repo / path).read_text())):
            backend[path] = methods
    if not labels and paths - direct["frontend"] - direct["backend"] - direct["browser"] - {
        p for p in paths if p.endswith(".md")
    }:
        return frontend, backend
    requests = {}
    words = sorted({v for pair in labels.values() for v in pair if v.strip()})
    for path in sorted(direct["frontend"] - tests["frontend"] - protected):
        if path not in paths and not words:
            continue
        request = {"labels": words}
        if path in paths:
            if not (before := previous(repo, base, path)):
                continue
            request["before"] = before
        requests[path] = request
    if requests:
        try:
            frontend = analyze(repo, "verification_cases.mjs", {"files": requests})
        except (OSError, ValueError, subprocess.SubprocessError):
            pass  # The corresponding files are still required in full.
    return frontend, backend


def unit_targets(plan, layer):
    cases = plan.get(layer + "_cases", {})
    targets = []
    for path in plan.get(layer, []):
        if layer == "backend":
            targets.extend(cases.get(path, [path.removesuffix(".py").replace("/", ".")]))
        elif path in cases:
            targets.extend(f"{path}:{item['line']}" for item in cases[path])
        else:
            targets.append(path)
    return targets
