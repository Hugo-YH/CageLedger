"""Narrow pure additions to the runtime log allowlist at proven keyword call sites."""

import ast

LOGGING = "server_app/runtime_logging.py"
CACHE = "server_app/cache.py"
SINKS = {"emit_event", "log_context", "update_log_context"}
FIXED = {"configure_runtime_logging", "log_operation", "log_stage"}
DYNAMIC = {"globals", "locals", "vars", "eval", "exec", "__all__"}
FUNCTION = (ast.FunctionDef, ast.AsyncFunctionDef)


def _allowlist(source):
    tree = ast.parse(source)
    matches = [
        n for n in tree.body if isinstance(n, ast.Assign) and [getattr(t, "id", None) for t in n.targets] == ["_FIELDS"]
    ]
    if len(matches) != 1:
        return None
    call = matches[0].value
    if not (
        isinstance(call, ast.Call)
        and isinstance(call.func, ast.Name)
        and call.func.id == "frozenset"
        and not call.keywords
        and len(call.args) == 1
        and isinstance(call.args[0], ast.Set)
    ):
        return None
    items = call.args[0].elts
    fields = {x.value for x in items if isinstance(x, ast.Constant) and isinstance(x.value, str)}
    if len(fields) != len(items):
        return None
    call.args[0].elts = []
    # Only the field filter may read the set. A second use, alias or mutation
    # would invalidate the assumption that only supplied keywords are affected.
    references = [n for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id == "_FIELDS"]
    uses = [
        n.comparators[0]
        for fn in tree.body
        if isinstance(fn, ast.FunctionDef) and fn.name == "_safe_fields"
        for n in ast.walk(fn)
        if isinstance(n, ast.Compare) and len(n.ops) == 1 and isinstance(n.ops[0], ast.In)
    ]
    if len(references) != 2 or not any(n in uses for n in references):
        return None
    return fields, tree


def added_fields(before, after):
    old, new = _allowlist(before), _allowlist(after)
    if not old or not new or not old[0] < new[0] or ast.dump(old[1]) != ast.dump(new[1]):
        return None
    added = new[0] - old[0]
    # Include internal events and context helpers in the conservative boundary.
    if any(
        isinstance(n, ast.keyword)
        and n.arg in added
        or isinstance(n, ast.Constant)
        and (n.value in added or n.value == "_FIELDS")
        or isinstance(n, ast.Name)
        and n.id in DYNAMIC
        for n in ast.walk(new[1])
    ):
        return None
    return added


def _local_literal(value, parents):
    # Require one unconditional assignment in the same suite as the use.
    # Other bindings, nested scopes and every other read (including mutation
    # through a subscript, method or alias) make the keys unknown.
    fn = value
    while fn in parents and not isinstance(fn, FUNCTION):
        fn = parents[fn]
    if not isinstance(fn, FUNCTION):
        return None
    assignment = None
    for node in ast.walk(fn):
        if node is not fn and isinstance(node, (*FUNCTION, ast.ClassDef, ast.Lambda, ast.Match)):
            return None
        if isinstance(node, ast.alias) and node.name.partition(".")[0] == value.id:
            return None
        if isinstance(node, ast.Global | ast.Nonlocal) or value.id in (
            getattr(node, "arg", None),
            getattr(node, "name", None),
            getattr(node, "asname", None),
        ):
            return None
        if isinstance(node, ast.Name) and node.id == value.id:
            parent = parents[node]
            if isinstance(parent, ast.Assign) and parent.targets == [node] and assignment is None:
                assignment = parent
            elif not isinstance(parent, ast.keyword) or parent.arg is not None:
                return None
    if not assignment:
        return None
    owner = parents[assignment]
    block = getattr(owner, "body", [])
    while value in parents and parents[value] is not owner:
        value = parents[value]
    if assignment in block and value in block and block.index(assignment) < block.index(value):
        return assignment.value
    return None


def _exported(repo, graph, path, bindings, tests):
    # Follow pure star facades. For module imports only an explicit read of
    # another attribute is known to be unrelated. Passing the module on,
    # getattr, copying it or re-exporting an alias is ambiguous.
    pending = [(path, frozenset(bindings))]
    visited = set()
    while pending:
        current, bindings = pending.pop()
        if (current, bindings) in visited:
            continue
        visited.add((current, bindings))
        module = current.removesuffix("/__init__.py").removesuffix(".py").split("/")[-1]
        for caller, names in graph.get(current, {}).items():
            if names & bindings:
                return True
            if "*" not in names:
                continue
            if caller.startswith("tests/test_"):
                tests.add(caller)
                continue
            tree = ast.parse((repo / caller).read_text())
            if all(isinstance(n, ast.ImportFrom) and all(a.name == "*" for a in n.names) for n in tree.body):
                pending.append((caller, bindings))
                continue
            imports = {a for a in ast.walk(tree) if isinstance(a, ast.alias) and a.name == module}
            aliases = {a.asname or a.name for a in imports}
            if not aliases:
                return True
            for node in ast.walk(tree):
                if isinstance(node, ast.alias) and node.name == "*":
                    return True
                if isinstance(node, ast.Name) and node.id in DYNAMIC:
                    return True
                if isinstance(node, ast.Global) and aliases.intersection(node.names):
                    return True
                for child in ast.iter_child_nodes(node):
                    if isinstance(child, ast.Name) and child.id in aliases:
                        if not isinstance(node, ast.Attribute) or node.attr in bindings or node.attr.startswith("__"):
                            return True
            # A direct import inside a function does not expose the module
            # through its caller. Its attribute reads were still checked above.
            local = {
                alias
                for fn in tree.body
                if isinstance(fn, FUNCTION)
                for stmt in fn.body
                if isinstance(stmt, ast.ImportFrom)
                for alias in stmt.names
            }
            if imports - local:
                pending.append((caller, frozenset(aliases)))
    return False


def _perf_callers(repo, graph, tree, parents, value, added, tests):
    # Follow only cache.log_perf's transparent **fields forwarding. If any
    # caller cannot be proved disjoint, restore the entire cache branch.
    call = parents[parents[value]]
    fn = parents.get(parents[call])
    if not (
        isinstance(fn, ast.FunctionDef)
        and fn in tree.body
        and fn.name == "log_perf"
        and not fn.decorator_list
        and fn.args.kwarg
        and fn.args.kwarg.arg == "fields"
        and fn.body[-1] is parents[call]
        and (
            len(fn.body) == 1
            or len(fn.body) == 2
            and isinstance(fn.body[0], ast.Assign)
            and [getattr(t, "id", None) for t in fn.body[0].targets] == ["elapsed_ms"]
        )
        and [n for n in ast.walk(fn) if isinstance(n, ast.Name) and n.id == "fields"] == [value]
        and not any(isinstance(n, ast.Name) and n.id == "log_perf" for n in ast.walk(tree))
    ):
        return True
    seen = False
    for caller, imports in graph.get(CACHE, {}).items():
        if names := imports & {"*", "log_perf"}:
            if _relevant(repo, graph, caller, names, added, tests, forwarding=True):
                return True
            seen |= not caller.startswith("tests/")
    return not seen


def _relevant(repo, graph, path, names, added, tests, *, forwarding=False):
    if path.startswith("tests/test_"):
        tests.add(path)
        return False
    sinks = {"log_perf"} if forwarding else SINKS
    if path.startswith("tests/") or "*" in names or names - (sinks | FIXED):
        return True
    if not names & sinks:
        return False
    tree = ast.parse((repo / path).read_text())
    parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
    module = "cache" if forwarding else "runtime_logging"
    bindings = {
        alias.asname or alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom) and node.module in (module, "server_app." + module)
        for alias in node.names
        if alias.name in sinks
    }
    if not bindings or _exported(repo, graph, path, bindings, tests):
        return True
    seen = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and node.id in DYNAMIC:
            return True
        if not isinstance(node, ast.Name) or node.id not in bindings:
            continue
        call = parents[node]
        if not isinstance(call, ast.Call) or call.func is not node:
            return True
        seen.add(node.id)
        for kw in call.keywords:
            value = kw.value
            if kw.arg:
                if kw.arg in added:
                    return True
            elif path == CACHE and not forwarding and isinstance(value, ast.Name) and value.id == "fields":
                if _perf_callers(repo, graph, tree, parents, value, added, tests):
                    return True
            else:
                if isinstance(value, ast.Name):
                    value = _local_literal(value, parents)
                if not isinstance(value, ast.Dict) or any(
                    not isinstance(k, ast.Constant) or not isinstance(k.value, str) or k.value in added
                    for k in value.keys
                ):
                    return True
    return seen != bindings


def field_consumers(repo, graph, fields):
    tests = set()
    callers = {
        path for path, names in graph.get(LOGGING, {}).items() if _relevant(repo, graph, path, names, fields, tests)
    }
    return callers, tests
