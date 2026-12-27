import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { normalizePath } from "vite";
import { defineConfig } from "vitest/config";
import { desktopProfilePlugin } from "./scripts/desktopProfilePlugin";

const apiOrigin =
  process.env.CAGELEDGER_API_ORIGIN || `http://127.0.0.1:${process.env.CAGELEDGER_DEV_API_PORT || "5174"}`;
const docsOrigin =
  process.env.CAGELEDGER_DOCS_ORIGIN || `http://127.0.0.1:${process.env.CAGELEDGER_DOCS_PORT || "5175"}`;
const devOrigin = process.env.CAGELEDGER_DEV_ORIGIN;

// The SPA entry already runs before any view import. Vite can include it
// again when a lazy chunk imports a shared binding from the entry.
let appEntry: string | undefined;

export default defineConfig({
  plugins: [react(), process.env.CAGELEDGER_DESKTOP_PROFILE === "1" && desktopProfilePlugin()],
  publicDir: "assets",
  // Pre-bundle the lazy report marks together so opening a chart does not restart the dev page.
  optimizeDeps: {
    include: [
      "@ant-design/plots/es/components/line",
      "@ant-design/plots/es/components/column",
      "@ant-design/plots/es/components/bar",
    ],
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    // Compile the shared app shell while Playwright starts its isolated server.
    // Keep normal development and all browser-side loading paths unchanged.
    warmup:
      process.env.CAGELEDGER_EPHEMERAL_DB === "1"
        ? { clientFiles: ["./src/main.tsx", "./src/styles.css", "./src/react/features/shell/ReactWorkspace.tsx"] }
        : undefined,
    allowedHosts: devOrigin ? [new URL(devOrigin).hostname] : [],
    fs: {
      // Overriding deny replaces Vite defaults; retain them and scope data to this project.
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key,p12,pfx,cer,der}",
        ".npmrc",
        ".yarnrc.yml",
        "**/.git/**",
        normalizePath(fileURLToPath(new URL("./data/**", import.meta.url))),
      ],
    },
    proxy: {
      "/api": apiOrigin,
      "/docs": { target: docsOrigin, ws: true, changeOrigin: true },
    },
  },
  build: {
    outDir: "web-dist",
    modulePreload: {
      resolveDependencies(file, dependencies, { hostId, hostType }) {
        if (hostType === "html" && hostId === "index.html") appEntry = file;
        return hostType === "js" && appEntry && file !== appEntry
          ? dependencies.filter((dependency) => dependency !== appEntry)
          : dependencies;
      },
    },
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "vendor-react", test: /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store)/ },
            { name: "vendor-query", test: /node_modules[\\/]@tanstack/ },
          ],
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    // Bound CPU-heavy Ant Design/JSDOM tests on the M4 16GB release host.
    maxWorkers: 1,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    coverage: {
      reporter: ["text", "html"],
    },
  },
});
