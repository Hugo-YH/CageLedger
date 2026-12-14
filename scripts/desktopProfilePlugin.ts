import type { Plugin } from "vite";
import type { Node } from "typescript";

// Only the diagnostic build includes this virtual module. No props or user data are serialized.
const runtime = `
import { Profiler, useLayoutEffect, useRef } from "react";
export { Profiler };
let next = 0;
const log = globalThis.__desktopProfile = { commits: [], renders: [] };
export function record(id, phase, actualDuration, baseDuration, startTime, commitTime) {
  log.commits.push({ id, phase, actualDuration, baseDuration, startTime, commitTime });
}
export function useRender(id, props = {}) {
  const previous = useRef(null);
  useLayoutEffect(() => {
    const last = previous.current;
    const instance = last?.instance ?? ++next;
    const changed = last ? [...new Set([...Object.keys(props), ...Object.keys(last.props)])]
      .filter(key => !Object.is(last.props[key], props[key])) : [];
    log.renders.push({ id, instance, at: performance.now(), mount: !last, changed });
    previous.current = { instance, props };
  });
}
`;

const targets = new Set([
  "App",
  "Workspace",
  "ActiveWorkspaceView",
  "DesktopNavigation",
  "BillingView",
  "QuantitySheetView",
  "SavedQuantitySheets",
  "SavedQuantitySheetTable",
  "SettlementCandidateList",
  "SettlementCandidateTable",
  "WorkflowCenterView",
  "BillingWorkflowPanel",
  "BillingWorkflowTable",
  "SavedServicesTable",
  "DataTable",
  "ResizableDataTable",
  "Table",
  "FilterableColumnTitle",
  "DesktopColumnTitle",
]);

// Profiler callbacks time whole subtrees. A separate committed render observation distinguishes
// a memoized parent from its updating descendants, including renders with identical props.
export function desktopProfilePlugin(): Plugin {
  const moduleId = "virtual:desktop-profile";
  return {
    name: "desktop-react-profile",
    apply: "build",
    enforce: "pre",
    config: () => ({
      resolve: { alias: [{ find: /^react-dom\/client$/, replacement: "react-dom/profiling" }] },
      build: { sourcemap: true },
    }),
    resolveId(id) {
      if (id === moduleId) return "\0" + id;
    },
    load(id) {
      if (id === "\0" + moduleId) return runtime;
    },
    async transform(code, id) {
      const file = id.match(/\/(src\/(?:react\/.*|main)\.tsx)$/)?.[1];
      if (!file || ![...targets].some((name) => code.includes(name))) return;
      const [ts, { default: MagicString }] = await Promise.all([import("typescript"), import("magic-string")]);
      const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
      const edit = new MagicString(code);
      const label = (node: Node, name: string) => {
        const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
        return JSON.stringify(`${name} @ ${file}:${line}`);
      };
      function visit(node: Node) {
        if (ts.isJsxSelfClosingElement(node) || ts.isJsxElement(node)) {
          const opening = ts.isJsxElement(node) ? node.openingElement : node;
          const name = opening.tagName.getText(ast);
          if (targets.has(name)) {
            edit.appendLeft(node.getStart(ast), `<CLProfiler id={${label(node, name)}} onRender={clRecord}>`);
            edit.appendLeft(node.end, "</CLProfiler>");
          }
        }
        if (
          (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
          node.body &&
          node.name &&
          targets.has(node.name.text)
        ) {
          edit.appendLeft(node.body.getStart(ast) + 1, `useCLRender(${label(node, node.name.text)}, arguments[0]);`);
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
      if (!edit.hasChanged()) return;
      edit.prepend(
        `import { Profiler as CLProfiler, record as clRecord, useRender as useCLRender } from "${moduleId}";\n`,
      );
      return { code: edit.toString(), map: edit.generateMap({ hires: true, source: file, includeContent: true }) };
    },
  };
}
