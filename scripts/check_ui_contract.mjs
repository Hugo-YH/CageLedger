import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const root = process.cwd();
const required = [
  "src/react/components/ui/AntdProvider.tsx",
  "src/react/components/ui/ActionButton.tsx",
  "src/react/components/ui/ActionIcon.tsx",
  "src/react/components/ui/CommandBar.tsx",
  "src/react/components/ui/DataTable.tsx",
  "src/react/components/ui/Dialog.tsx",
  "src/react/components/ui/Modal.tsx",
  "src/react/components/ui/ModalPresence.tsx",
  "src/react/components/ui/Drawer.tsx",
  "src/react/components/ui/Feedback.tsx",
  "src/react/components/ui/FormField.tsx",
  "src/react/components/ui/DateInput.tsx",
  "src/react/components/ui/ResponsiveInput.tsx",
  "src/react/components/ui/ResponsiveSearch.tsx",
  "src/react/components/ui/ResponsiveSelect.tsx",
  "src/react/components/ui/ResponsiveSwitch.tsx",
  "src/react/components/ui/HelpPopover.tsx",
  "src/react/components/ui/Sheet.tsx",
  "src/react/components/ui/StatusTag.tsx",
  "docs/contracts/ui-component-standard.md",
];
const failures = required.filter((path) => !existsSync(join(root, path))).map((path) => `缺少 UI 标准文件：${path}`);
const nativeControls = new Set(["button", "input", "select", "textarea"]);
// Scope exceptions to the controls that supply browser or domain behavior.
const nativeExceptions = {
  "src/react/features/cages/components/CageSlotButton.tsx": { button: {} },
  "src/react/features/scanner/ScannerCandidates.tsx": { button: { className: "scanner-candidate-hit" } },
  "src/react/features/shell/MobileNavigation.tsx": { button: { role: "tab" } },
  "src/react/features/intake/components/IntakeRecognitionImages.tsx": { input: { type: "file" } },
  "src/react/features/reception/CertificateOriginalActions.tsx": { input: { type: "file" } },
  "src/react/features/reception/ReceptionCertificateSourceModal.tsx": { input: { type: "file" } },
};

const source = walk(join(root, "src"));
for (const path of source) {
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".tsx") && !path.endsWith(".test.tsx")) {
    const ast = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    for (const node of ast.statements) {
      if (!ts.isImportDeclaration(node) || node.moduleSpecifier.text !== "antd") continue;
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const item of bindings.elements) {
          const name = (item.propertyName || item.name).text;
          if (["Modal", "Drawer"].includes(name) && relative(path) !== `src/react/components/ui/${name}.tsx`) {
            failures.push(`${relative(path)} 直接导入 Ant ${name}，请使用共用 ${name} 适配层保留退场内容`);
          }
        }
      }
    }
    checkToolbarIcons(path, ast);
    if (relative(path).startsWith("src/react/") && !relative(path).startsWith("src/react/print/")) {
      checkNativeControls(path, ast);
    }
  }
  if (
    path.endsWith(".tsx") &&
    relative(path) !== "src/react/components/ui/CommandBar.tsx" &&
    /data-ui=["']workspace-toolbar["']/.test(text)
  ) {
    failures.push(`${relative(path)} 直接声明公共工具栏，请使用 CommandBar 或 WorkspaceToolbar`);
  }
  if (/transition:\s*all\b/.test(text)) failures.push(`${relative(path)} 使用 transition: all`);
  if (/z-index:\s*(?:[1-9]\d{3,}|\d{5,})/.test(text)) failures.push(`${relative(path)} 使用未登记的高层级 z-index`);
}

// Check explicit toolbar JSX only: dense row actions and confirmation footers stay text-only.
function checkToolbarIcons(path, ast) {
  function checkButtons(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (["Button", "ActionButton", "AsyncActionButton"].includes(node.tagName.getText(ast))) {
        if (
          !node.attributes.properties.some(
            (attribute) => ts.isJsxAttribute(attribute) && attribute.name.text === "icon",
          )
        ) {
          const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
          failures.push(`${relative(path)}:${line + 1} 工具栏按钮缺少显式 icon`);
        }
      }
    }
    ts.forEachChild(node, checkButtons);
  }
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (["CommandBar", "WorkspaceToolbar"].includes(node.tagName.getText(ast))) {
        for (const attribute of node.attributes.properties) {
          if (
            ts.isJsxAttribute(attribute) &&
            ["actions", "primaryAction"].includes(attribute.name.text) &&
            attribute.initializer
          ) {
            checkButtons(attribute.initializer);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}

function checkNativeControls(path, ast) {
  const file = relative(path);
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(ast);
      if (nativeControls.has(name)) {
        const attributes = new Map(
          node.attributes.properties.filter(ts.isJsxAttribute).map(({ name, initializer }) => {
            const value = initializer && ts.isJsxExpression(initializer) ? initializer.expression : initializer;
            return [name.getText(ast), value && ts.isStringLiteral(value) ? value.text : undefined];
          }),
        );
        const specificException = nativeExceptions[file]?.[name];
        const registered =
          specificException &&
          Object.entries(specificException).every(([property, value]) => attributes.get(property) === value);
        const nativeInput = name === "input" && (attributes.get("type") === "number" || attributes.has("list"));
        if (!registered && !nativeInput) {
          const { line } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
          failures.push(`${file}:${line + 1} 使用未登记的原生 <${name}>，请使用 Ant 组件或公共适配层`);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}

// Validate actual shared-theme output rather than frozen copies of durations or prose.
const themeCheck = spawnSync(process.execPath, ["scripts/generate_theme.mjs", "--check"], { encoding: "utf8" });
if (themeCheck.status !== 0) failures.push(themeCheck.stderr || themeCheck.stdout);
const provider = readFileSync(join(root, "src/react/components/ui/AntdProvider.tsx"), "utf8");
if (!provider.includes("createTheme(") || provider.includes('componentSize="middle"')) {
  failures.push("ConfigProvider must consume the shared theme and the supported medium size API");
}
for (const path of source.filter((path) => path.endsWith(".css"))) {
  const css = readFileSync(path, "utf8");
  if (/\.ant-btn:active[^{}]*\{[^}]*transform:\s*scale/.test(css)) {
    failures.push(`${relative(path)} must not add universal Ant button scaling`);
  }
  const obsoleteSelector = /\.ant-(?:select-selector|modal-content|collapse-content(?:-box)?)(?![\w-])/.exec(
    css.replace(/\/\*[\s\S]*?\*\//g, ""),
  );
  if (obsoleteSelector) {
    failures.push(`${relative(path)} 使用已移除的 Ant 选择器 ${obsoleteSelector[0]}，请使用当前语义样式槽位`);
  }
}

const projectHomeStyles = readFileSync(join(root, "src/styles/features/project-home.css"), "utf8");
if (/animation:[^;]*\binfinite\b/.test(projectHomeStyles)) {
  failures.push("src/styles/features/project-home.css 使用持续循环的装饰动画");
}

if (failures.length) {
  console.error("UI 契约检查失败：\n" + failures.map((failure) => `- ${failure}`).join("\n"));
  process.exit(1);
}

console.log("UI 契约检查通过：Ant 适配层、原生控件例外、语义样式、工具栏图标、文档和动效。");

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return walk(path);
    return /\.(?:css|tsx?|md)$/.test(entry.name) ? [path] : [];
  });
}

function relative(path) {
  return path.slice(root.length + 1);
}
