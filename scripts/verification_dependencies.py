"""Resolve shared modules to concrete consumers; never execute application code to build the plan."""

import ast
import json
import subprocess
from collections import defaultdict
from importlib.util import resolve_name
from pathlib import Path

from verification_logging import LOGGING, added_fields, field_consumers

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
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name | ast.Attribute)
            and (getattr(node.func, "id", None) or getattr(node.func, "attr", None))
            in (
                "__import__",
                "import_module",
            )
        ):
            if node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str):
                yield resolve_name(node.args[0].value, package), "*"
            elif path.startswith("server_app/"):
                raise ValueError(f"不可解析的动态导入 {path}:{node.lineno}")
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
        for module, name in imports(path, source):
            if module.startswith(("server_app.", "tests.")):
                target = module.replace(".", "/")
                for suffix in (".py", "/__init__.py"):
                    edges[target + suffix][path].add(name)
    return edges


def test_imports(path, source):
    return {
        name.replace(".", "/") + ".py"
        for name, _ in imports(path, source)
        if name.startswith("tests.test_") and name.count(".") == 1
    }


def dependent_tests(repo, files, changed):
    """Some Python suites import fixtures directly from other test modules."""
    if not changed:
        return set()
    reverse = defaultdict(set)
    for path in files:
        if path.startswith("tests/test_") and path.endswith(".py"):
            source = (repo / path).read_text()
            if "tests" in source or "from ." in source:
                for dependency in test_imports(path, source):
                    reverse[dependency].add(path)
    found = set()
    pending = list(changed)
    while pending:
        for consumer in reverse[pending.pop()] - found:
            pending.append(consumer)
            found.add(consumer)
    return found


def frontend_edges(repo):
    script = Path(__file__).with_name("verification_imports.mjs")
    return json.loads(
        subprocess.check_output(["node", str(script)], cwd=repo, text=True, stderr=subprocess.PIPE, timeout=45)
    )


def api_links(repo, paths):
    """Map API adapters to reviewed endpoint owners and clients, without starting the server."""
    if not any(p.startswith(("server_app/web/", "src/react/api/")) for p in paths):
        return {}
    catalog = repo / "docs/contracts/api-inventory.json"
    if not catalog.is_file() or not (repo / "server_app/web/router_registry.py").is_file():
        return {}
    from api_inventory import expanded

    links = defaultdict(set)
    for endpoint in expanded(json.loads(catalog.read_text()), repo):
        owner = endpoint["boundary"].partition(":")[0]
        for client in endpoint["clients"]:
            if owner in paths:
                links[owner].add(client)
            if client in paths:
                links[client].add(owner)
    return {key: sorted(value) for key, value in links.items()}


def shared_kind(path):
    if path.startswith("server_app/") and path.endswith(".py"):
        return "backend"
    if path.startswith("src/"):
        if path.endswith((".ts", ".tsx")):
            return "frontend"
    return None


class Consumers:
    def __init__(self, repo, base, files):
        self.repo = repo
        self.base = base
        self.files = files
        self.graphs = {}

    def same_imports(self, path):
        from verification_selection import previous

        before = previous(self.repo, self.base, path)
        if not before or path not in self.files:
            return False
        after = (self.repo / path).read_text()

        def imports_in(text):
            return [line for line in text.splitlines() if "import" in line or " from " in line]

        return imports_in(before) == imports_in(after) and not any(
            token in after for token in ("fetch(", "/api/", "XMLHttpRequest", "WebSocket", "localStorage", "import(")
        )

    def unit_consumers(self, path):
        pending = [path]
        seen = set()
        while pending:
            module = pending.pop()
            if module not in seen:
                seen.add(module)
                pending.extend(self.graphs["frontend"].get(module, {}))
        return {p for p in seen if p.endswith((".test.ts", ".test.tsx"))}

    def resolve(self, path, kind, areas_for):
        if kind not in self.graphs:
            self.graphs[kind] = backend_edges(self.repo, self.files) if kind == "backend" else frontend_edges(self.repo)
        graph = self.graphs[kind]
        symbols = None
        fields = None
        if kind == "backend" and path in self.files:
            old = subprocess.run(
                ["git", "show", f"{self.base}:{path}"], cwd=self.repo, capture_output=True, text=True, check=False
            )
            if old.returncode == 0:
                current = (self.repo / path).read_text()
                symbols = changed_symbols(old.stdout, current)
                if path == LOGGING and "tests/test_runtime_logging.py" in graph.get(path, {}):
                    fields = added_fields(old.stdout, current)
        if fields:
            callers, tests = field_consumers(self.repo, graph, fields)
            targets = self.walk(path, kind, areas_for, callers=callers)
            return {
                "symbols": ["_FIELDS"],
                "added_fields": sorted(fields),
                "field_callers": sorted(callers),
                "consumers": sorted(targets | tests),
            }
        targets = self.walk(path, kind, areas_for, symbols=symbols)
        return {"symbols": sorted(symbols) if symbols else ["*"], "consumers": sorted(targets)}

    def walk(self, path, kind, areas_for, *, symbols=None, callers=None):
        """Expand importers from the module or from a proven subset of its direct callers."""
        graph = self.graphs[kind]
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
                if current == path and callers is not None and caller not in callers:
                    continue
                if current == path and symbols and "*" not in names and symbols.isdisjoint(names):
                    continue
                if caller.endswith((".test.ts", ".test.tsx")) or caller.startswith("tests/test_"):
                    consumers.add(caller)
                elif not areas_for(caller) and shared_kind(caller):
                    pending.append(caller)
                else:
                    consumers.add(caller)
        return consumers
