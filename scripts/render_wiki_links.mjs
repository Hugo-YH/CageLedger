import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { pageRoutes } from "../wiki/.vitepress/page-routes.mjs";

const marker = "<!-- CageLedger: linked documentation -->";
const legacyRedirect =
  /^# 文档已迁移\n\n本页内容已迁移到 CageLedger VitePress 文档站。\n\n\[打开当前文档\]\(https?:\/\/[^\n]+\)\n$/;

function writePageIfManaged(target, generate) {
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error(`Wiki page is not a regular file: ${target}`);
  const current = stat ? readFileSync(target, "utf8") : null;
  const content = generate(current?.replaceAll("\r\n", "\n"));
  if (content !== undefined && content !== current) writeFileSync(target, content, "utf8");
}

function directoryUrl(value) {
  const url = new URL(`${value.replace(/\/+$/, "")}/`);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Expected an HTTP(S) base URL for Wiki links.");
  }
  return url;
}

const [target, documentationUrl, repositoryUrl] = process.argv.slice(2);
const docBase = directoryUrl(documentationUrl);
const sourceBase = new URL("src/branch/main/wiki/", directoryUrl(repositoryUrl));
const homeSource = fileURLToPath(new URL("../wiki-redirect/Home.md", import.meta.url));
writePageIfManaged(join(target, "Home.md"), () => readFileSync(homeSource, "utf8"));

for (const [page, route] of Object.entries({ ...pageRoutes, "LLMs.md": "llms.txt" })) {
  if (page === "Home.md") continue;
  const appPath = route.replace(/(^|\/)index\.md$/, "$1").replace(/\.md$/, "");
  const title = page.slice(0, -3);
  writePageIfManaged(join(target, page), (current) => {
    if (current && !current.split("\n").includes(marker) && !legacyRedirect.test(current)) return;
    return [
      `# ${title}`,
      "",
      marker,
      "",
      `- [阅读应用文档](${new URL(appPath, docBase)})`,
      `- [查看 main 上的源文档](${new URL(encodeURIComponent(page), sourceBase)})`,
      "",
    ].join("\n");
  });
}
