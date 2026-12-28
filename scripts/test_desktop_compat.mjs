import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { platform, release, tmpdir } from "node:os";
import { resolve } from "node:path";

function prepareWebKitLibraryCache() {
  const multiarch = { x64: "x86_64-linux-gnu", arm64: "aarch64-linux-gnu" }[process.arch];
  if (platform() !== "linux" || !multiarch) return;

  const libraryDir = resolve("../tooling/browser-libs/usr/lib", multiarch);
  if (!existsSync(resolve(libraryDir, "libGLESv2.so.2"))) return;
  const linker = "/sbin/ldconfig";
  if (/^\s*libGLESv2\.so\.2\s/m.test(execFileSync(linker, ["-p"], { encoding: "utf8" }))) return;

  // Playwright checks the linker cache for dlopen-only libraries before launch.
  // Give the test process a private cache that includes the installed packages.
  const directory = mkdtempSync(resolve(tmpdir(), "cageledger-webkit-"));
  const cache = resolve(directory, "ld.so.cache");
  const config = resolve(directory, "ld.so.conf");
  try {
    writeFileSync(config, `include /etc/ld.so.conf\n${libraryDir}\n`);
    execFileSync(linker, ["-X", "-C", cache, "-f", config], { stdio: "inherit" });
    return { cache, directory };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

const output = resolve(process.env.CAGELEDGER_COMPAT_OUTPUT_DIR || "test-results/desktop-compat");
const firstPort = Number(process.env.CAGELEDGER_COMPAT_PORT || "5193");
const withFirefox = process.argv.includes("--with-firefox");
const checkHost = process.argv.length === 3 && process.argv[2] === "--check-host";
// Let the locked Playwright runtime validate dependencies before hashing its browser directories.
// WebKit needs the same private linker cache here as during a real test.
const validateDependencies = `
  const { registry } = require("playwright-core/lib/coreBundle").registry;
  const engine = process.env.CAGELEDGER_COMPAT_BROWSER;
  const executable = registry.findExecutable(engine === "chromium" ? "chromium-headless-shell" : engine);
  registry.validateHostRequirementsForExecutablesIfNeeded([executable], "javascript")
    .catch(error => { console.error(error); process.exitCode = 1; });
`;
const testCommand = [
  process.execPath,
  "node_modules/@playwright/test/cli.js",
  "test",
  "--config",
  "playwright.compat.config.ts",
  ...process.argv.slice(2).filter((arg) => arg !== "--with-firefox"),
];
const playwright = checkHost ? [process.execPath, "-e", validateDependencies] : testCommand;
if (!Number.isInteger(firstPort) || firstPort < 1024 || firstPort > 65520) {
  throw new Error("CAGELEDGER_COMPAT_PORT must be an integer from 1024 to 65520");
}
mkdirSync(output, { recursive: true });
const runs = [];
let active;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    active?.kill(signal);
    process.exitCode = 1;
  });
}
// Managed release batches validate a separate report, database and exit status per engine.
const selected = process.env.CAGELEDGER_MANAGED_COMPAT_ENGINE;
const engines = selected ? [selected] : withFirefox ? ["firefox", "webkit"] : ["webkit"];
const allowed = checkHost ? ["chromium", "firefox", "webkit"] : ["firefox", "webkit"];
if (engines.some((name) => !allowed.includes(name))) throw new Error("Unknown compatibility engine");
for (const [index, browser] of engines.entries()) {
  if (process.exitCode) break;
  const port = firstPort + index * 10;
  const started = new Date().toISOString();
  let libraries;
  let code = 1;
  try {
    libraries = browser === "webkit" ? prepareWebKitLibraryCache() : undefined;
    const [command, ...args] = libraries
      ? [
          "bwrap",
          "--unshare-user",
          "--die-with-parent",
          "--bind",
          "/",
          "/",
          "--dev",
          "/dev",
          "--ro-bind",
          libraries.cache,
          "/etc/ld.so.cache",
          "--",
          ...playwright,
        ]
      : playwright;
    code = await new Promise((done) => {
      active = spawn(command, args, {
        stdio: "inherit",
        env: {
          ...process.env,
          CAGELEDGER_COMPAT_BROWSER: browser,
          CAGELEDGER_COMPAT_OUTPUT_DIR: output,
          CAGELEDGER_E2E_PORT: String(port),
          CAGELEDGER_E2E_API_PORT: String(port + 1),
          CAGELEDGER_DOCS_PORT: String(port + 2),
          CAGELEDGER_E2E_REUSE: "0",
        },
      });
      active.once("error", (error) => {
        console.error(error);
        done(1);
      });
      active.once("exit", (status) => done(status ?? 1));
    });
  } catch (error) {
    console.error(error);
  } finally {
    active = undefined;
    if (libraries) rmSync(libraries.directory, { recursive: true, force: true });
  }
  runs.push({ browser, started, ended: new Date().toISOString(), exitCode: code });
}
writeFileSync(
  resolve(output, "run-summary.json"),
  JSON.stringify(
    { node: process.version, platform: platform(), osRelease: release(), args: process.argv.slice(2), runs },
    null,
    2,
  ) + "\n",
);
if (runs.length !== engines.length || runs.some((run) => run.exitCode !== 0)) process.exitCode = 1;
