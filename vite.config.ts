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
  plugins: [
    react(),
    process.env.CAGELEDGER_DESKTOP_PROFILE === "1" && desktopProfilePlugin(),
    {
      name: "webkit-native-lazy-imports",
      apply: "build",
      transform(code, id) {
        if (id !== "\0vite/preload-helper.js") return null;

        // WebKit can flag script preloads as unused while route CSS is
        // still loading. Keep Vite's CSS/error handling and HTML entry preloads.
        // Only late JS dependencies on WebKit use the native import graph.
        const signature = "function preload(baseModule, deps, importerUrl) {";
        if (!code.includes(signature)) throw new Error("Review Vite preload helper compatibility");
        return {
          code: `const webkit = typeof navigator !== "undefined" &&
            navigator.userAgent.includes("AppleWebKit/") && !/Chrom(e|ium)\\//.test(navigator.userAgent);
            ${code.replace(signature, `${signature}\nif (webkit && deps) deps = deps.filter(dep => dep.endsWith(".css"));`)}`,
          map: null,
        };
      },
    },
  ],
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
            // Capture static entry modules first. Recursing here also pulls
            // otherwise lazy UI dependencies into the initial document.
            { name: "app-start", tags: ["$initial"], includeDependenciesRecursively: false },
            { name: "sign-in", test: /[\\/]auth[\\/]LoginView\.tsx$/ },
            { name: "workspace-shell", test: /[\\/]shell[\\/]ReactWorkspace\.tsx$/ },
            { name: "dashboard", test: /[\\/]dashboard[\\/]DashboardView\.tsx$/ },
            { name: "mobile-icons", test: /node_modules[\\/]antd-mobile-icons[\\/]es[\\/]/, minShareCount: 2 },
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
