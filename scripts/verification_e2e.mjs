// Inspect Playwright sources without importing them or registering tests.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const { files, fixtureBefore, helpers } = JSON.parse(fs.readFileSync(0, "utf8"));
const fixture = "tests/e2e/fixtures.ts";
const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const sources = new Map(files.map((file) => [file, parse(file, fs.readFileSync(file, "utf8"))]));

function walk(node, visit) {
  if (visit(node) !== false) ts.forEachChild(node, (child) => walk(child, visit));
}

// Resolve only immutable local bindings in the same block. The two Vite probes
// import absolute /src paths via a local const inside page.evaluate.
function localValue(node) {
  if (!ts.isIdentifier(node)) return node;
  const block = ts.findAncestor(node, (n) => ts.isBlock(n) || ts.isSourceFile(n) || ts.isFunctionLike(n));
  if (!block.statements) return node;
  for (const statement of block.statements) {
    if (statement.pos >= node.pos) break;
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    const declaration = statement.declarationList.declarations.find((d) => d.name.getText() === node.text);
    if (declaration?.initializer) return declaration.initializer;
  }
  return node;
}

function gate(node) {
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return gate(node.left) || gate(node.right);
    if (node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken || !ts.isStringLiteral(node.right)) return;
    if (node.right.text !== "1") return;
    node = node.left;
  }
  return /^process\.env\.(UI_DESKTOP_CAPTURE|UI_MOBILE_CAPTURE|UI_DESKTOP_BENCH)$/.exec(
    localValue(node).getText(),
  )?.[1];
}

function optInGate(source) {
  // A file with even one ordinary registration must stay in the regular catalog.
  if (!source.text.includes("UI_")) return;
  const names = new Set(["test"]);
  const gates = new Set();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    for (const item of statement.importClause?.namedBindings?.elements ?? [])
      if (item.propertyName?.text === "test") names.add(item.name.text);
  }
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement)) continue;
    const condition = ts.isIfStatement(statement) && !statement.elseStatement && gate(statement.expression);
    walk(statement, (node) => {
      if (!ts.isIdentifier(node)) return;
      const invoked = ts.isCallExpression(node.parent) && node.parent.expression === node;
      if (!condition || node.pos < statement.thenStatement.pos) {
        if (names.has(node.text) || (invoked && !ts.findAncestor(node, ts.isFunctionLike))) gates.add(null);
      } else if (invoked && names.has(node.text)) gates.add(condition);
    });
  }
  if (gates.size === 1) return [...gates][0];
}

// Compare the complete source except for the display-label arguments. In
// particular the third argument of openNavigationGroup is a selector.
function navigationLabels(source) {
  const fixed = [];
  const labels = [];
  let offset = 0;
  for (const statement of source.statements) {
    if (!ts.isFunctionDeclaration(statement) || !statement.name || !statement.body) continue;
    walk(statement.body, (node) => {
      if (ts.isFunctionLike(node)) return false;
      if (!ts.isStringLiteralLike(node) || !ts.isCallExpression(node.parent)) return;
      const call = node.parent;
      if (!ts.isIdentifier(call.expression)) return;
      const name = call.expression.text;
      if (!["openNavigationEntry", "openNavigationGroup", "openSettingsView"].includes(name)) return;
      const index = call.arguments.indexOf(node);
      if (index !== 1 && !(index === 2 && name === "openNavigationEntry")) return;
      fixed.push(source.text.slice(offset, node.getStart()));
      labels.push({ owner: statement.name.text, value: node.text, group: index === 1 && name !== "openSettingsView" });
      offset = node.end;
    });
  }
  fixed.push(source.text.slice(offset));
  return { fixed, labels };
}

function fixtureSymbols(source) {
  if (!fixtureBefore) return;
  const original = parse(fixture, fixtureBefore);
  if (original.parseDiagnostics.length) return;
  const before = navigationLabels(original);
  const after = navigationLabels(source);
  if (JSON.stringify(before.fixed) !== JSON.stringify(after.fixed)) return;
  const changes = after.labels.flatMap((item, i) => {
    const old = before.labels[i].value;
    return item.value === old ? [] : [{ ...item, old }];
  });
  const affected = new Set(changes.map((item) => item.owner));
  if (!affected.size) return;

  const callers = new Map();
  const exported = new Map();
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && ts.isNamedExports(statement.exportClause)) {
      for (const item of statement.exportClause.elements)
        exported.set(item.name.text, (item.propertyName || item.name).text);
      continue;
    }
    const name = ts.isFunctionDeclaration(statement) ? statement.name?.text : undefined;
    if (name && statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
      if (statement.modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) return;
      exported.set(name, name);
    }
    walk(statement, (node) => {
      if (!ts.isIdentifier(node)) return;
      if (!callers.has(node.text)) callers.set(node.text, new Set());
      callers.get(node.text).add(name);
    });
  }
  for (const symbol of affected) {
    for (const caller of callers.get(symbol) ?? []) {
      if (!caller) return; // A global initializer or test.extend can affect every test.
      affected.add(caller);
    }
  }
  const symbols = [...exported]
    .filter(([, local]) => affected.has(local))
    .map(([name]) => name)
    .sort();
  // Deduplication is possible only for the same parent label everywhere.
  // A changed destination, wrapper, re-export or second rename keeps every caller.
  const { old, value } = changes[0];
  if (
    changes.every((change) => change.group && change.old === old && change.value === value) &&
    symbols.every((name) => exported.get(name) === name && changes.some((change) => change.owner === name))
  )
    return { symbols, renamedGroup: [old, value] };
  return { symbols };
}

function consumerGraph() {
  const graph = new Map();
  let complete = true;
  for (const [file, source] of sources) {
    function edge(specifier, bindings) {
      if (!specifier || !ts.isStringLiteralLike(specifier)) {
        complete = false;
        return;
      }
      if (!specifier.text.startsWith(".")) {
        if (specifier.text.startsWith("/") && !specifier.text.startsWith("/src/")) complete = false;
        return;
      }
      const target = path.join(path.dirname(file), specifier.text);
      if (!target.startsWith("tests/e2e/") || target.endsWith(".json")) return;
      const resolved = ts.resolveModuleName(
        specifier.text,
        path.resolve(file),
        { moduleResolution: ts.ModuleResolutionKind.Bundler },
        ts.sys,
      );
      const dependency =
        resolved.resolvedModule && path.relative(process.cwd(), resolved.resolvedModule.resolvedFileName);
      if (!sources.has(dependency)) {
        complete = false;
        return;
      }
      const names = bindings?.elements?.map((item) => (item.propertyName || item.name).text);
      if (!graph.has(dependency)) graph.set(dependency, []);
      graph.get(dependency).push({ file, names });
    }
    walk(source, (node) => {
      if (ts.isImportDeclaration(node)) edge(node.moduleSpecifier, node.importClause?.namedBindings);
      else if (ts.isExportDeclaration(node) && node.moduleSpecifier) edge(node.moduleSpecifier, node.exportClause);
      else if (ts.isExternalModuleReference(node)) edge(node.expression);
      else if (ts.isCallExpression(node)) {
        const expr = node.expression;
        if (expr.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(expr) && expr.text === "require")) {
          edge(node.arguments[0] && localValue(node.arguments[0]));
        } else if (ts.isPropertyAccessExpression(expr) && ts.isMetaProperty(expr.expression)) complete = false;
      }
    });
  }
  if (complete) return graph;
}

const traces = {};
const optIn = {};
if (![...sources.values()].some((source) => source.parseDiagnostics.length)) {
  for (const [file, source] of sources) {
    const condition = file.endsWith(".spec.ts") && optInGate(source);
    if (condition) optIn[file] = condition;
  }
  const graph = helpers.length && consumerGraph();
  for (const helper of helpers) {
    if (!graph || !sources.has(helper)) continue;
    const trace = helper === fixture ? fixtureSymbols(sources.get(helper)) : { symbols: ["*"] };
    if (!trace?.symbols.length) continue;
    // Narrow only the first hop. A barrel, namespace or intermediate helper
    // can forward an imported function under another name or call it indirectly.
    const visited = new Set([helper]);
    const consumers = [];
    for (const target of visited) {
      for (const { file, names } of graph.get(target) ?? []) {
        if (visited.has(file)) continue;
        if (target === helper && helper === fixture && names?.length && !names.some((n) => trace.symbols.includes(n)))
          continue;
        visited.add(file);
        if (/\.(spec|capture)\.ts$/.test(file)) consumers.push(file);
      }
    }
    if (consumers.length) traces[helper] = { ...trace, consumers: consumers.sort() };
  }
}
process.stdout.write(JSON.stringify({ traces, optIn }));
