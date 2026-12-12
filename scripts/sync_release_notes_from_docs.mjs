#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseReleaseChangelog } from "./lib/release_notes.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(root, "wiki/更新日志.md");
const outputPath = path.join(root, "src/react/releaseNotesDocs.ts");
const archivePath = path.join(root, "src/react/releaseNotesArchive.ts");
const indexPath = path.join(root, "src/react/releaseNotesVersions.ts");
const source = fs.readFileSync(sourcePath, "utf8");
const notes = parseReleaseChangelog(source).map(({ note }) => note);

const banner = "// Generated from wiki/更新日志.md. Run npm run release:notes:sync after editing the changelog.";
const header = [banner, 'import type { ReleaseNote } from "./releaseNoteModel";'];
// Split at the historical 0.x boundary without reordering the changelog.
const split = notes.findLastIndex((note) => !note.version.startsWith("0.")) + 1;
fs.writeFileSync(
  archivePath,
  [
    ...header,
    "",
    `export const ARCHIVED_RELEASE_NOTES: ReleaseNote[] = ${JSON.stringify(notes.slice(split))};`,
    "",
  ].join("\n"),
);

fs.writeFileSync(
  outputPath,
  [
    ...header,
    'import { ARCHIVED_RELEASE_NOTES } from "./releaseNotesArchive";',
    "",
    `const current: ReleaseNote[] = ${JSON.stringify(notes.slice(0, split))};`,
    "",
    "export const DOCUMENT_RELEASE_NOTES = [...current, ...ARCHIVED_RELEASE_NOTES];",
    "",
  ].join("\n"),
);
fs.writeFileSync(
  indexPath,
  [
    banner,
    `export const RELEASE_NOTE_VERSIONS: string[] = ${JSON.stringify(
      notes.map((note) => note.version),
      null,
      2,
    )};`,
    "",
  ].join("\n"),
  "utf8",
);
const prettier = path.join(root, "node_modules", "prettier", "bin", "prettier.cjs");
const formatResult = spawnSync(process.execPath, [prettier, "--write", outputPath, archivePath, indexPath], {
  stdio: "inherit",
});
if (formatResult.status !== 0) process.exit(formatResult.status ?? 1);
console.log(`Synced ${notes.length} release notes from wiki/更新日志.md.`);
