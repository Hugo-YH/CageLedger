// Use the same TypeScript resolution as the lifecycle check, including lazy imports, workers and re-exports.
import path from "node:path";
import { frontendGraph } from "./check_frontend_lifecycle.mjs";

const root = process.cwd();
const relative = (file) => path.relative(root, file).split(path.sep).join("/");
const consumers = {};
for (const [file, { all, unsupported }] of frontendGraph(root)) {
  if (unsupported.length && !/\.(test|spec)\.tsx?$/.test(file)) {
    throw new Error(`Cannot resolve dependencies for ${relative(file)}: ${unsupported.join(", ")}`);
  }
  for (const dependency of all) (consumers[relative(dependency)] ??= {})[relative(file)] = ["*"];
}
process.stdout.write(JSON.stringify(consumers));
