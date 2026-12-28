// Compare source without executing the application. Only literal display slots may differ.
import { readFileSync } from "node:fs";
import ts from "typescript";

const menus = new Set(["ReactWorkspace.tsx", "MobileNavigation.tsx", "workspaceNavigation.ts"]);
const headings = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "Typography.Title"]);
const attributes = new Set(["aria-label", "title", "placeholder", "label", "description"]);

function displaySlot(node, file) {
  const parent = node.parent;
  if (ts.isJsxText(node)) {
    return ts.isJsxElement(parent) && headings.has(parent.openingElement.tagName.getText());
  }
  if (!ts.isStringLiteral(node)) return false;
  if (ts.isJsxAttribute(parent)) return attributes.has(parent.name.getText());
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
    const key = parent.name.getText();
    if (file.startsWith("src/react/features/shell/") && menus.has(file.split("/").at(-1)))
      return ["label", "description"].includes(key);
    const declaration = ts.findAncestor(parent, ts.isVariableDeclaration);
    if (file.endsWith("/SystemFeaturesView.tsx")) {
      return declaration?.name.getText() === "featureDetails" && ["name", "description"].includes(key);
    }
    return file.endsWith("/FeedbackDiagnosticsPreview.tsx") && declaration?.name.getText() === "PAGE_LABELS";
  }
  if (ts.isReturnStatement(parent) && file.endsWith("/BillingView.tsx")) {
    return ts.findAncestor(parent, ts.isFunctionLike)?.name?.getText() === "billingTitle";
  }
  return (
    ts.isCallExpression(parent) && parent.arguments[0] === node && parent.expression.getText() === "feedback.success"
  );
}

function split(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) return null;
  const code = [];
  const labels = [];
  let offset = 0;
  function visit(node) {
    if (displaySlot(node, file)) {
      code.push(text.slice(offset, node.getStart(source)), node.kind);
      labels.push(node.text);
      offset = node.end;
    } else {
      ts.forEachChild(node, visit);
    }
  }
  visit(source);
  code.push(text.slice(offset));
  return { code: JSON.stringify(code), labels };
}

const changes = {};
for (const [file, previous] of Object.entries(JSON.parse(readFileSync(0, "utf8")))) {
  const before = split(file, previous);
  const after = split(file, readFileSync(file, "utf8"));
  if (!before || before.code !== after?.code) continue;
  const labels = before.labels.flatMap((old, index) => (old === after.labels[index] ? [] : [old, after.labels[index]]));
  if (labels.length) changes[file] = [...new Set(labels)];
}
process.stdout.write(JSON.stringify(changes));
