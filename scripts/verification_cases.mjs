// Attribute a change to Playwright registration sites without loading test modules.
// An absent entry leaves the entire file in the verification plan.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const fixture = "tests/e2e/fixtures.ts";
const modules = new Map();

function walk(node, visit) {
  if (visit(node) !== false) ts.forEachChild(node, (child) => walk(child, visit));
}

// Even with a direct import there can be another path through a barrel or helper.
// Only named bindings in the spec itself can be assigned to individual cases.
function fixtureBindings(source, symbols) {
  const names = new Map();
  if (!symbols.length) return names;
  const seen = new Set();
  function inspect(module) {
    if (seen.has(module)) return true;
    seen.add(module);
    if (module.parseDiagnostics.length) return false;
    let dynamic = false;
    walk(module, (node) => {
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText() === "require")
      )
        dynamic = true;
    });
    if (dynamic) return false;
    for (const statement of module.statements) {
      if (ts.isImportEqualsDeclaration(statement)) return false;
      const specifier = statement.moduleSpecifier?.text;
      if (!specifier?.startsWith(".") || specifier.endsWith(".json") || statement.importClause?.isTypeOnly) continue;
      const target = path.join(path.dirname(module.fileName), specifier);
      if (!target.startsWith("tests/e2e/")) continue;
      const resolved = ts.resolveModuleName(
        specifier,
        path.resolve(module.fileName),
        { moduleResolution: ts.ModuleResolutionKind.Bundler },
        ts.sys,
      );
      if (!resolved.resolvedModule) return false;
      const file = path.relative(process.cwd(), resolved.resolvedModule.resolvedFileName);
      if (file === fixture) {
        const bindings = statement.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) return false;
        for (const item of bindings.elements) {
          if (item.isTypeOnly || !symbols.includes((item.propertyName || item.name).text)) continue;
          if (module !== source) return false;
          names.set(item.name.text, item);
        }
      } else {
        if (!file.startsWith("tests/e2e/") || /\.(spec|capture)\.ts$/.test(file)) return false;
        if (!modules.has(file)) modules.set(file, parse(file, fs.readFileSync(file, "utf8")));
        if (!inspect(modules.get(file))) return false;
      }
    }
    return true;
  }
  if (inspect(source) && names.size) return names;
}

function location(call, source) {
  const { line, character } = source.getLineAndCharacterOfPosition(call.expression.getStart());
  const title = call.arguments[0];
  return { line: line + 1, column: character + 1, title: ts.isStringLiteralLike(title) ? title.text : title.getText() };
}

// Expand only a single registration in a top-level loop over literal string tuples.
function annotateVariants(item, labels) {
  const block = item.registration.parent.parent;
  if (!ts.isBlock(block) || block.statements.length !== 1) return;
  const loop = block.parent;
  if (!ts.isForOfStatement(loop) || !ts.isSourceFile(loop.parent) || loop.awaitModifier) return;
  const init = loop.initializer;
  if (!ts.isVariableDeclarationList(init) || !(init.flags & ts.NodeFlags.Const) || init.declarations.length !== 1)
    return;
  const [declaration] = init.declarations;
  if (declaration.type || declaration.initializer || !ts.isArrayBindingPattern(declaration.name)) return;
  const fields = [];
  for (const field of declaration.name.elements) {
    if (!ts.isBindingElement(field) || !ts.isIdentifier(field.name) || field.initializer || field.dotDotDotToken)
      return;
    fields.push(field.name.text);
  }
  const title = item.registration.arguments[0];
  if (!ts.isTemplateExpression(title) || new Set(fields).size !== fields.length) return;
  const columns = title.templateSpans.map(({ expression }) =>
    ts.isIdentifier(expression) ? fields.indexOf(expression.text) : -1,
  );
  if (columns.includes(-1)) return;
  let table = loop.expression;
  if (ts.isAsExpression(table) && table.type.getText() === "const") table = table.expression;
  if (!ts.isArrayLiteralExpression(table)) return;
  const variants = [];
  const selectedTitles = [];
  for (const row of table.elements) {
    if (
      !ts.isArrayLiteralExpression(row) ||
      row.elements.length !== fields.length ||
      !row.elements.every(ts.isStringLiteralLike)
    )
      return;
    const value =
      title.head.text +
      title.templateSpans.map((span, i) => row.elements[columns[i]].text + span.literal.text).join("");
    if (!value || value.trim() !== value || /[\r\n›]/.test(value) || variants.includes(value)) return;
    variants.push(value);
    if (row.elements.some((cell) => labels.some((label) => label && cell.text.includes(label))))
      selectedTitles.push(value);
  }
  if (selectedTitles.length && selectedTitles.length < variants.length)
    Object.assign(item.site, { variants, selectedTitles });
}

// Resolve lexical shadowing without loading the TypeScript project or dependencies.
function localChecker(source) {
  const options = { noResolve: true, noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (file) => (file === source.fileName ? source : undefined);
  return ts.createProgram([source.fileName], options, host).getTypeChecker();
}

function assertsNavigation(statement) {
  if (!statement) return false;
  let role = false;
  let visibility = false;
  walk(statement, (node) => {
    if (ts.isStringLiteralLike(node) && ["heading", "menuitem"].includes(node.text)) role = true;
    if (ts.isIdentifier(node) && ["toBeVisible", "toBeHidden", "isVisible"].includes(node.text)) visibility = true;
  });
  return role && visibility;
}

// A top-level awaited call is evidence of coverage even when its result is used.
// Setup requires every affected reference to be a standalone navigation step.
function annotate(item, parent, names, bindings, checker) {
  const callback = item.registration.arguments.at(-1);
  if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || !ts.isBlock(callback.body)) return;
  const calls = new Set();
  const setup = new Set();
  let onlySetup = !item.direct && !parent?.hit;
  let mayHaveReturned = false;
  walk(item.registration, (node) => {
    if (ts.isReturnStatement(node) && ts.findAncestor(node, ts.isFunctionLike) === callback) mayHaveReturned = true;
    if (!ts.isIdentifier(node) || !names.has(node.text)) return;
    const binding = bindings.get(node.text);
    const call = node.parent;
    if (
      !binding ||
      !ts.isCallExpression(call) ||
      call.expression !== node ||
      call.questionDotToken ||
      !ts.isAwaitExpression(call.parent) ||
      ts.findAncestor(node, ts.isFunctionLike) !== callback ||
      checker.getSymbolAtLocation(node)?.declarations?.[0] !== binding
    ) {
      onlySetup = false;
      return;
    }
    const name = (binding.propertyName || binding.name).text;
    const owner = call.parent.parent;
    const statement = ts.isVariableDeclaration(owner) ? owner.parent.parent : owner;
    if (
      !mayHaveReturned &&
      statement.parent === callback.body &&
      (ts.isExpressionStatement(statement) || ts.isVariableStatement(statement))
    )
      calls.add(name);
    if (
      !ts.isExpressionStatement(owner) ||
      !ts.isBlock(owner.parent) ||
      call.arguments.length !== 1 ||
      call.arguments[0].getText() !== "page"
    ) {
      onlySetup = false;
      return;
    }
    const statements = owner.parent.statements;
    if (assertsNavigation(statements[statements.indexOf(owner) + 1])) onlySetup = false;
    setup.add(name);
  });
  if (calls.size) item.site.calls = [...calls];
  if (onlySetup && setup.size) item.site.setup = [...setup];
}

// Keep a separate region for each helper, registration and enclosing suite.
// Comparing complete headers also catches edits to defaults, titles and loop parameters.
function regions(source, labels) {
  if (source.parseDiagnostics.length) return;
  const unit = /\.test\.tsx?$/.test(source.fileName);
  const tests = new Set(unit ? ["test", "it"] : ["test"]);
  const result = [];
  for (const statement of source.statements) {
    for (const item of statement.importClause?.namedBindings?.elements ?? []) {
      if (tests.has(item.propertyName?.text)) tests.add(item.name.text);
    }
  }
  function collect(statement, parent) {
    const call =
      ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) && statement.expression;
    const callee = call && call.expression;
    const method =
      unit && callee && ts.isIdentifier(callee)
        ? callee.text
        : callee && ts.isPropertyAccessExpression(callee) && tests.has(callee.expression.getText()) && callee.name.text;
    const item = { parent, refs: new Set() };
    let body;
    if (callee && ts.isIdentifier(callee) && tests.has(callee.text) && call.arguments.length >= 2) {
      item.site = location(call, source);
      item.registration = call;
    } else if (method === "describe") {
      const callback = call.arguments.at(-1);
      if (!callback || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return false;
      body = callback.body;
      if (!ts.isBlock(body)) return false;
    } else if (ts.isForOfStatement(statement)) {
      body = statement.statement;
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      item.name = statement.name.text;
    } else if (ts.isVariableStatement(statement)) {
      const [declaration] = statement.declarationList.declarations;
      if (statement.declarationList.declarations.length !== 1 || !ts.isIdentifier(declaration.name)) return false;
      item.name = declaration.name.text;
      // Changes to mutable state or initialization calls can affect the whole suite.
      if (!(statement.declarationList.flags & ts.NodeFlags.Const)) {
        item.global = true;
        item.mutable = true;
      }
      walk(declaration, (node) => {
        if (ts.isFunctionLike(node)) return false;
        if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAssignmentExpression(node, true))
          item.global = true;
      });
    } else if (
      ts.isImportDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ["use", "beforeEach", "afterEach", "beforeAll", "afterAll"].includes(method)
    ) {
      item.global = true;
    } else return false; // Serial suites and unknown setup require the whole file.

    item.code = body
      ? [source.text.slice(statement.getStart(), body.getStart()), source.text.slice(body.end, statement.end)]
      : statement.getText();
    item.key = [statement.kind, item.name, item.global, !!item.site, parent];
    let unsafe = false;
    walk(statement, (node) => {
      if (node === body) return false;
      if (ts.isIdentifier(node) && !ts.isImportDeclaration(statement)) item.refs.add(node.text);
      if (ts.isLiteralExpression(node) || ts.isTemplateLiteralToken(node)) {
        if (labels.some((label) => label && node.text.includes(label))) item.direct = true;
      }
      if (ts.isCallExpression(node) && node !== call && tests.has(node.expression.getText())) unsafe = true;
    });
    if (unsafe) return false;
    const index = result.push(item) - 1;
    if (!body) return true;
    return ts.isBlock(body) ? body.statements.every((child) => collect(child, index)) : collect(body, index);
  }
  if (source.statements.every((statement) => collect(statement, null))) return result;
}

function markEdits(items, previous) {
  if (!previous || previous.length > items.length) return false;
  const additions = previous.length < items.length;
  let index = 0;
  for (const item of items) {
    const old = previous[index];
    const sameKind = old && JSON.stringify(item.key) === JSON.stringify(old.key);
    const unchanged = sameKind && JSON.stringify(item.code) === JSON.stringify(old.code);
    // For an insertion, require every original region to remain intact and in order.
    // Never interpret a deleted registration or a new hook as a local case change.
    if (additions && !unchanged) {
      if (!item.site) return false;
      item.direct = true;
      continue;
    }
    if (!sameKind) return false;
    if (!unchanged) item.direct = true;
    index++;
  }
  return index === previous.length;
}

// A shared container mutated by one test may be read by a later sibling,
// even when its declaration itself is unchanged. Never split that cohort.
function independent(source, items) {
  if (items.some((item) => item.mutable)) return false;
  const globals = new Set(items.map((item) => item.name).filter(Boolean));
  const mutators = new Set([
    "push",
    "pop",
    "splice",
    "shift",
    "unshift",
    "sort",
    "reverse",
    "fill",
    "copyWithin",
    "set",
    "add",
    "delete",
    "clear",
  ]);
  function shared(node) {
    while (node && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) node = node.expression;
    return node && ts.isIdentifier(node) && globals.has(node.text);
  }
  let unsafe = false;
  walk(source, (node) => {
    if (ts.isIdentifier(node) && ["beforeAll", "afterAll", "serial", "configure"].includes(node.text)) unsafe = true;
    if (ts.isAssignmentExpression(node, true) && shared(node.left)) unsafe = true;
    if (ts.isDeleteExpression(node) && shared(node.expression)) unsafe = true;
    if (
      (ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) &&
      [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator) &&
      shared(node.operand)
    )
      unsafe = true;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      if (mutators.has(node.expression.name.text) && shared(node.expression.expression)) unsafe = true;
      if (node.expression.getText() === "Object.assign" && shared(node.arguments[0])) unsafe = true;
    }
  });
  return !unsafe;
}

function select(file, { symbols = [], labels = [], before }) {
  const source = parse(file, fs.readFileSync(file, "utf8"));
  const items = regions(source, labels);
  if (!items || (file.endsWith(".spec.ts") && !independent(source, items))) return;
  const bindings = fixtureBindings(source, symbols);
  if (!bindings) return;
  const names = new Set(bindings.keys());
  if (before !== undefined) {
    if (typeof before !== "string") return;
    if (!markEdits(items, regions(parse(file, before), []))) return;
  }
  // Follow aliases, nested callbacks and references in either declaration order.
  // Including shadowed identifiers can only expand the selected set.
  let size;
  do {
    size = names.size;
    for (const item of items) {
      if (item.direct || items[item.parent]?.hit || [...item.refs].some((name) => names.has(name))) item.hit = true;
      if (item.hit && item.global) return;
      if (item.hit && item.name) names.add(item.name);
    }
  } while (names.size !== size);
  const selected = items.filter((item) => item.hit && item.site);
  if (!selected.length) return;
  if (/\.test\.tsx?$/.test(file)) {
    // Vitest filters by line only. Require unique static registrations.
    const all = items.filter((item) => item.site);
    if (
      new Set(all.map((item) => item.site.line)).size !== all.length ||
      all.some(
        (item) =>
          !ts.isStringLiteralLike(item.registration.arguments[0]) ||
          ts.findAncestor(item.registration, ts.isForOfStatement),
      )
    )
      return;
    return selected.map((item) => item.site);
  }
  if (bindings.size) {
    const checker = localChecker(source);
    for (const item of selected) annotate(item, items[item.parent], names, bindings, checker);
  } else if (before === undefined && !symbols.length) {
    for (const item of selected) {
      if (items[item.parent]?.direct && !item.direct && ![...item.refs].some((name) => names.has(name)))
        annotateVariants(item, labels);
    }
  }
  return selected.map((item) => item.site);
}

// Use the same registration boundaries as the impact planner. Hash the selected
// body, enclosing loops/suites, shared setup and helpers reachable from them.
// Locations locate the body in THIS catalog only. A preceding insertion must
// not change the identity of a later, otherwise identical registration.
function signatures(file) {
  const source = parse(file, fs.readFileSync(file, "utf8"));
  const items = regions(source, []);
  if (!items || !independent(source, items)) return;
  const shared = [];
  const declarations = new Map();
  for (const item of items) {
    if (item.name) {
      if (!declarations.has(item.name)) declarations.set(item.name, []);
      declarations.get(item.name).push(item);
    }
    if (item.global) shared.push(item);
    if (!item.site) continue;
    const args = item.registration.arguments;
    const callback = args.at(-1);
    if (!(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) return;
    // Unknown registration-time effects, serial setup and state shared across
    // tests cannot be separated reliably. Keep their original file boundary.
    if (args.length > 3 || (args.length === 3 && args[1].expression?.getText() !== "compatibilityCase")) return;
  }
  const result = {};
  for (const site of items.filter((item) => item.site)) {
    const required = new Set([...shared, site]);
    for (const item of required) {
      if (item.parent !== null) required.add(items[item.parent]);
      for (const name of item.refs) for (const declaration of declarations.get(name) ?? []) required.add(declaration);
    }
    const code = items.filter((item) => required.has(item)).map((item) => item.code);
    result[`${site.site.line}:${site.site.column}`] = createHash("sha256").update(JSON.stringify(code)).digest("hex");
  }
  return result;
}

const { files, fingerprint } = JSON.parse(fs.readFileSync(0, "utf8"));
const selected = {};
for (const [file, request] of Object.entries(files)) {
  const sites = fingerprint ? signatures(file) : select(file, request);
  if (sites) selected[file] = sites;
}
process.stdout.write(JSON.stringify(selected));
