import type { CDPSession, Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { SourceMap } from "node:module";
import { basename, dirname, join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

type ReactLog = {
  commits: {
    id: string;
    phase: string;
    actualDuration: number;
    baseDuration: number;
    startTime: number;
    commitTime: number;
  }[];
  renders: { id: string; instance: number; at: number; mount: boolean; changed: string[] }[];
};

declare global {
  interface Window {
    __desktopProfile?: ReactLog;
  }
}

type TraceEvent = {
  name: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  args?: { name?: string; data?: { type?: string; stackTrace?: unknown[] }; beginData?: { stackTrace?: unknown[] } };
};

function analyzeTrace(trace: Buffer) {
  const { traceEvents }: { traceEvents: TraceEvent[] } = JSON.parse(gunzipSync(trace).toString());
  const thread = (event: TraceEvent) => event.pid + "/" + event.tid;
  const renderers = new Set(
    traceEvents.filter((e) => e.name === "thread_name" && e.args?.name === "CrRendererMain").map(thread),
  );
  const categories = new Map<string, { count: number; inclusiveMs: number; maxMs: number }>();
  const longTasksMs: number[] = [];
  const layoutWithJsStack: TraceEvent[] = [];
  const include =
    /^(FunctionCall|EvaluateScript|RunMicrotasks|EventDispatch|RunTask|UpdateLayoutTree|RecalculateStyles|Layout|PrePaint|Paint|Layerize|Commit|CompositeLayers|FireAnimationFrame|ParseHTML|v8\.compile|V8\.CompileScript|.*ResizeObserver.*)$/;
  for (const event of traceEvents) {
    if (!renderers.has(thread(event)) || !include.test(event.name)) continue;
    const ms = (event.dur ?? 0) / 1000;
    const name = event.name === "EventDispatch" ? "EventDispatch:" + (event.args?.data?.type ?? "unknown") : event.name;
    const metric = categories.get(name) ?? { count: 0, inclusiveMs: 0, maxMs: 0 };
    metric.count++;
    metric.inclusiveMs += ms;
    metric.maxMs = Math.max(metric.maxMs, ms);
    categories.set(name, metric);
    if (event.name === "RunTask" && ms > 50) longTasksMs.push(ms);
    if (
      ["Layout", "UpdateLayoutTree"].includes(name) &&
      (event.args?.beginData?.stackTrace?.length || event.args?.data?.stackTrace?.length)
    )
      layoutWithJsStack.push(event);
  }
  return { renderers: [...renderers], categories: Object.fromEntries(categories), longTasksMs, layoutWithJsStack };
}

type CpuNode = {
  hitCount?: number;
  callFrame: { url: string; lineNumber: number; columnNumber: number; functionName: string };
};

function hotFunctions(nodes: CpuNode[], dist: string) {
  const maps = new Map<string, SourceMap>();
  return nodes
    .filter((node) => node.hitCount && node.callFrame.url.startsWith("http"))
    .sort((a, b) => (b.hitCount ?? 0) - (a.hitCount ?? 0))
    .slice(0, 50)
    .map(({ hitCount, callFrame }) => {
      const path = join(dist, "assets", basename(new URL(callFrame.url).pathname) + ".map");
      if (!maps.has(path) && existsSync(path)) maps.set(path, new SourceMap(JSON.parse(readFileSync(path, "utf8"))));
      const origin = maps.get(path)?.findOrigin(callFrame.lineNumber + 1, callFrame.columnNumber + 1);
      return { hitCount, callFrame, origin };
    });
}

function summarizeReact(log: ReactLog) {
  const components = new Map<string, { callbacks: number; mounts: number; inclusiveMs: number; maxMs: number }>();
  for (const entry of log.commits) {
    const row = components.get(entry.id) ?? { callbacks: 0, mounts: 0, inclusiveMs: 0, maxMs: 0 };
    row.callbacks++;
    if (entry.phase === "mount") row.mounts++;
    row.inclusiveMs += entry.actualDuration;
    row.maxMs = Math.max(row.maxMs, entry.actualDuration);
    components.set(entry.id, row);
  }
  return {
    distinctCommitTimes: new Set(log.commits.map((entry) => entry.commitTime)).size,
    subtrees: Object.fromEntries(components),
  };
}

async function metrics(session: CDPSession) {
  const { metrics } = await session.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
}

async function readTrace(session: CDPSession) {
  const completed = new Promise<{ stream?: string; dataLossOccurred: boolean }>((resolve) => {
    session.once("Tracing.tracingComplete", resolve);
  });
  await session.send("Tracing.end");
  const { stream, dataLossOccurred } = await completed;
  if (!stream || dataLossOccurred) throw new Error("CDP timeline is incomplete");
  const chunks: Buffer[] = [];
  try {
    for (;;) {
      const part = await session.send("IO.read", { handle: stream });
      chunks.push(Buffer.from(part.data, part.base64Encoded ? "base64" : "utf8"));
      if (part.eof) return Buffer.concat(chunks);
    }
  } finally {
    await session.send("IO.close", { handle: stream });
  }
}

// For diagnostic runs only. Do not run Playwright tracing concurrently with CDP tracing.
// Navigation must be within the same document. A scroll with no React commits is valid.
export async function startDesktopProfile(page: Page, baseName: string, dist = "web-dist") {
  await mkdir(dirname(baseName), { recursive: true });
  await page.evaluate(() => {
    const log = window.__desktopProfile;
    if (!log?.commits.length) throw new Error("Expected a mounted production profiling build");
  });
  const session = await page.context().newCDPSession(page);
  const layers: number[] = [];
  const paints: { layerId: string; clip: { x: number; y: number; width: number; height: number } }[] = [];
  session.on("LayerTree.layerTreeDidChange", ({ layers: tree }) => {
    if (tree) layers.push(tree.length);
  });
  session.on("LayerTree.layerPainted", ({ layerId, clip }) => paints.push({ layerId, clip }));
  try {
    await session.send("LayerTree.enable");
    await session.send("Performance.enable");
    await session.send("Profiler.enable");
    const before = await metrics(session);
    await session.send("Tracing.start", {
      transferMode: "ReturnAsStream",
      streamCompression: "gzip",
      categories: [
        "-*",
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "disabled-by-default-devtools.timeline.stack",
        "blink.user_timing",
        "loading",
        "v8",
      ].join(","),
    });
    await session.send("Profiler.start");
    const offset = await page.evaluate(() => {
      const log = window.__desktopProfile!;
      return { commits: log.commits.length, renders: log.renders.length, at: performance.now() };
    });
    return async () => {
      try {
        const { react, resources } = await page.evaluate((offset) => {
          const log = window.__desktopProfile!;
          return {
            react: { commits: log.commits.slice(offset.commits), renders: log.renders.slice(offset.renders) },
            resources: performance
              .getEntriesByType("resource")
              .filter((r) => r.startTime >= offset.at)
              .map((r) => r.toJSON()),
          };
        }, offset);
        const { profile } = await session.send("Profiler.stop");
        const trace = await readTrace(session);
        const after = await metrics(session);
        await Promise.all([
          writeFile(baseName + ".trace.json.gz", trace),
          writeFile(baseName + ".cpu.json.gz", gzipSync(JSON.stringify(profile))),
          writeFile(baseName + ".react.json", JSON.stringify(react)),
        ]);
        const summary = {
          before,
          after,
          layers,
          paints,
          resources,
          react: summarizeReact(react),
          timeline: analyzeTrace(trace),
          hotFunctions: hotFunctions(profile.nodes, dist),
        };
        await writeFile(baseName + ".summary.json", JSON.stringify(summary, null, 2));
      } finally {
        await session.detach();
      }
    };
  } catch (error) {
    await session.detach();
    throw error;
  }
}
