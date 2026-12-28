"""Resolve shared modules to concrete consumers; never execute application code to build the plan."""

import ast
import json
import subprocess
from collections import defaultdict
from importlib.util import resolve_name
from pathlib import Path

FUNCTION = (ast.FunctionDef, ast.AsyncFunctionDef)


def changed_symbols(old, new):
    """Narrow ordinary function edits only. Module-level effects invalidate every importer."""
    trees = [ast.parse(source) for source in (old, new)]
    definitions = []
    globals_ = []
    references = defaultdict(set)
    for tree in trees:
        functions = {}
        other = []
        for node in tree.body:
            if not isinstance(node, FUNCTION):
                other.append(ast.dump(node))
                continue
            if node.name in functions or node.decorator_list or node.name.startswith("__"):
                return None
            if any(
                isinstance(call, ast.Call)
                for item in [*node.args.defaults, *node.args.kw_defaults]
                if item
                for call in ast.walk(item)
            ):
                return None
            functions[node.name] = ast.dump(node)
            for child in ast.walk(node):
                if isinstance(child, ast.Name) and isinstance(child.ctx, ast.Load):
                    references[child.id].add(node.name)
        definitions.append(functions)
        globals_.append(other)
    if globals_[0] != globals_[1]:
        return None
    before, after = definitions
    changed = {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}
    pending = list(changed)
    while pending:
        affected = references[pending.pop()] - changed
        pending.extend(affected)
        changed.update(affected)
    # A module-level alias, class or initializer could expose a changed function under a different name.
    for tree in trees:
        for node in tree.body:
            if not isinstance(node, FUNCTION) and any(
                isinstance(child, ast.Name) and child.id in changed for child in ast.walk(node)
            ):
                return None
    return changed or None


def imports(path, source):
    package = path.rpartition("/")[0].replace("/", ".")
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name, "*"
        if isinstance(node, ast.ImportFrom):
            module = "." * node.level + (node.module or "")
            if node.level:
                module = resolve_name(module, package)
            for alias in node.names:
                yield module, alias.name
                yield f"{module}.{alias.name}", "*"


def backend_edges(repo, files):
    edges = defaultdict(lambda: defaultdict(set))
    for path in sorted(files):
        if not path.startswith(("server_app/", "tests/")) or not path.endswith(".py"):
            continue
        source = (repo / path).read_text()
        if "shared" not in source and not path.startswith("server_app/shared/"):
            continue
        for module, name in imports(path, source):
            if module == "server_app.shared":
                edges["server_app/shared/__init__.py"][path].add(name)
            elif module.startswith("server_app.shared."):
                edges[module.replace(".", "/") + ".py"][path].add(name)
    return edges


def frontend_edges(repo):
    script = Path(__file__).with_name("verification_imports.mjs")
    return json.loads(subprocess.check_output(["node", str(script)], cwd=repo, text=True))


def shared_kind(path):
    if path.startswith("server_app/shared/") and path.endswith(".py"):
        return "backend"
    if path.startswith(("src/react/hooks/", "src/react/utils/", "src/react/state/", "src/domain/", "src/contracts/")):
        if path.endswith((".ts", ".tsx")):
            return "frontend"
    return None


class Consumers:
    def __init__(self, repo, base, files):
        self.repo = repo
        self.base = base
        self.files = files
        self.graphs = {}

    def resolve(self, path, kind, areas_for):
        if kind not in self.graphs:
            self.graphs[kind] = backend_edges(self.repo, self.files) if kind == "backend" else frontend_edges(self.repo)
        graph = self.graphs[kind]
        symbols = None
        if kind == "backend" and path in self.files:
            old = subprocess.run(
                ["git", "show", f"{self.base}:{path}"], cwd=self.repo, capture_output=True, text=True, check=False
            )
            if old.returncode == 0:
                symbols = changed_symbols(old.stdout, (self.repo / path).read_text())
        pending = [path]
        visited = set()
        consumers = set()
        while pending:
            current = pending.pop()
            if current in visited:
                continue
            visited.add(current)
            if current != path and not graph.get(current):
                # An unsolved arm of a re-export chain must not disappear just
                # because some other caller has a known suite.
                consumers.add(current)
            for caller, names in graph.get(current, {}).items():
                if current == path and symbols and "*" not in names and symbols.isdisjoint(names):
                    continue
                if caller.endswith((".test.ts", ".test.tsx")) or caller.startswith("tests/test_"):
                    consumers.add(caller)
                elif not areas_for(caller) and shared_kind(caller):
                    pending.append(caller)
                else:
                    consumers.add(caller)
        return {"symbols": sorted(symbols) if symbols else ["*"], "consumers": sorted(consumers)}
