// The bench: drives the measuring build (npm run bench:build) through its scenarios over WebView2's debugging port, reads the
// meter (src-tauri/src/fork/meter.rs, src/fork/meter/) around each run, and writes the median of every metric to
// src-tauri/target/bench/results/<date>.json.
//   npm run bench                        all scenarios, 5 runs each
//   npm run bench -- --only idle,music   some of them
//   npm run bench -- --runs 3            fewer runs
//   npm run bench -- --reference         also keep the result as scripts/bench/reference.json
//   npm run bench -- --volume 0.1        let the music scenario be heard (silent by default)
//   npm run bench -- --out base.json     write the result there too (the CI job measures two builds)
//   npm run bench -- --source ../base    label the result with that checkout's version and commit (the build measured
//                                        is the one in src-tauri/target/bench/app either way)
// Holmlet must not be running: the measuring copy shares its single-instance lock. While the taskbar scenario runs, the
// measuring copy's bar stands in for Windows' taskbar, and 30 minimized windows are open.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BENCH_PORT } from "../../src/fork/bench/config.ts";
import { appCost, medians, pageCost, startCost } from "../../src/fork/bench/metrics.ts";
import { Page, pages } from "./cdp.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const tauri = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const exe = join(root, "src-tauri/target/bench/app", `${tauri.mainBinaryName ?? tauri.productName}.exe`);
const here = dirname(fileURLToPath(import.meta.url));

const { values: options } = parseArgs({
  options: {
    runs: { type: "string", default: "5" },
    only: { type: "string" },
    reference: { type: "boolean", default: false },
    volume: { type: "string", default: "0" },
    out: { type: "string" },
    source: { type: "string" },
  },
});
const RUNS = Math.max(1, Number(options.runs) || 5);
/** The checkout whose code is measured: its version and commit label the result. */
const source = options.source ? resolve(options.source) : root;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (...parts) => console.log(new Date().toLocaleTimeString(), ...parts);

/** Holmlet and crest processes running now, other than the bench's own. */
function others() {
  const lines = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" }).split(/\r?\n/);
  return lines
    .map((l) => l.split('","').map((c) => c.replace(/^"|"$/g, "")))
    .filter(([name]) => /^(holmlet|crest)\.exe$/i.test(name ?? ""))
    .map(([name, pid]) => `${name} ${pid}`);
}

const helpers = new Set();
let current = null;

/** A PowerShell 5.1 helper of the bench (media.ps1, windows.ps1), stopped with the bench. */
function helper(script, args) {
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(here, script), ...args], { stdio: "ignore", windowsHide: true });
  helpers.add(child);
  child.on("exit", () => helpers.delete(child));
  return child;
}

function kill(child) {
  try {
    execFileSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
  } catch {
    // Already gone.
  }
}

const NOTCH = /^https?:\/\/tauri\.localhost\/(index\.html)?(\?.*)?$/;
const TASKBAR = /\/taskbar\.html(\?.*)?$/;

/** Starts the measuring copy and waits until its notch page has loaded, with the meter and the bench's hook in it. */
async function launch() {
  const started = Date.now();
  const child = spawn(exe, [], { cwd: dirname(exe), stdio: "ignore" });
  let exited = false;
  child.on("exit", () => (exited = true));
  current = child;
  const deadline = started + 60_000;
  while (Date.now() < deadline) {
    if (exited) throw new Error("the measuring copy quit at start: is Holmlet running?");
    try {
      const target = (await pages(BENCH_PORT)).find((t) => NOTCH.test(t.url));
      if (target) {
        const page = await Page.open(target);
        const ready = await page
          .evaluate('document.readyState === "complete" && !!window.__holmletMeter && !!window.__holmletBench')
          .catch(() => false);
        if (ready) {
          const loaded = await page.evaluate('performance.timeOrigin + performance.getEntriesByType("navigation")[0].loadEventEnd');
          return { child, page, started, readyMs: Math.round(loaded - started), exited: () => exited };
        }
        page.close();
      }
    } catch {
      // The port is not open yet.
    }
    await sleep(100);
  }
  throw new Error("the measuring copy's notch page did not load within 60 s");
}

/** Closes the app as Windows asks it to at sign-out (it gives the taskbar and the rest back), forced after 20 s. */
async function quit(app) {
  app.page.close();
  try {
    execFileSync("taskkill", ["/PID", String(app.child.pid)], { stdio: "ignore" });
  } catch {
    // Already gone.
  }
  for (let i = 0; i < 200 && !app.exited(); i++) await sleep(100);
  if (!app.exited()) kill(app.child);
  current = null;
  await sleep(1500);
}

const meter = (page) =>
  page.evaluate('(async () => ({ rust: await window.__TAURI_INTERNALS__.invoke("holmlet_meter"), page: window.__holmletMeter.read() }))()');
const emit = (page, event, payload = null) =>
  page.evaluate(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit", ${JSON.stringify({ event, payload })})`);
const bench = (page, call) => page.evaluate(`window.__holmletBench.${call}`);

/** A LUID as Windows' GPU counters name it (luid_0x<high>_0x<low>) in the meter's "high,low" form. */
const luidOf = (high, low) => `${parseInt(high, 16) | 0},${parseInt(low, 16)}`;

/**
 * Time the 3D engines of each graphics processor spent on the app's processes, in ms, from Windows' GPU counters (raw and
 * cumulative, like CPU time), by LUID.
 */
function gpuTime(pids) {
  const filter = pids.map((pid) => `$_.Name -like 'pid_${pid}_*engtype_3D'`).join(" -or ");
  const script = `Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUEngine | Where-Object { ${filter} } | ForEach-Object { "$($_.Name) $($_.RunningTime)" }`;
  let out = "";
  try {
    out = execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" });
  } catch {
    return {};
  }
  const byLuid = {};
  for (const line of out.split(/\r?\n/)) {
    const m = /luid_0x([0-9a-f]{8})_0x([0-9a-f]{8})_.* (\d+)$/i.exec(line.trim());
    if (m) byLuid[luidOf(m[1], m[2])] = (byLuid[luidOf(m[1], m[2])] ?? 0) + Number(m[3]) / 1e4;
  }
  return byLuid;
}

/** GPU busy time between two counts, as a share of the span: in all, on the economical processor, on the others. */
function gpuCost(before, after, gpus, seconds) {
  const run = {};
  if (!gpus?.length || seconds <= 0) return run;
  const pct = (ms) => Math.round((ms / (seconds * 1000)) * 100 * 1000) / 1000;
  let economical = 0;
  let other = 0;
  for (const [luid, ms] of Object.entries(after)) {
    const spent = Math.max(0, ms - (before[luid] ?? 0));
    if (luid === gpus[0][1]) economical += spent;
    else other += spent;
  }
  run.gpuPercent = pct(economical + other);
  if (gpus.length > 1) {
    run["gpuPercent.economical"] = pct(economical);
    run["gpuPercent.other"] = pct(other);
  }
  return run;
}

/** Which graphics processors the app's WebView2 GPU process has opened, by name. */
function gpuInUse(rust) {
  const process = rust.processes.find((p) => p.role === "gpu-process");
  if (!process || !rust.gpus?.length) return [];
  const luids = Object.keys(gpuTime([process.pid]));
  return rust.gpus.filter(([, luid]) => luids.includes(luid)).map(([name]) => name);
}

/** A started app, settled for a while, given to `body`, closed after. */
async function session(settleMs, body) {
  const app = await launch();
  try {
    await sleep(settleMs);
    return await body(app);
  } finally {
    await quit(app);
  }
}

/** Runs between successive readings of the notch window's meter (and of another page's, if given). */
async function measured(app, spanMs, act, other) {
  const runs = [];
  let before = await meter(app.page);
  let gpuBefore = gpuTime(before.rust.processes.map((p) => p.pid));
  let otherBefore = other && (await other.evaluate("window.__holmletMeter.read()"));
  for (let i = 0; i < RUNS; i++) {
    if (act) await act(i);
    else await sleep(spanMs);
    const after = await meter(app.page);
    const gpuAfter = gpuTime(after.rust.processes.map((p) => p.pid));
    const otherAfter = other && (await other.evaluate("window.__holmletMeter.read()"));
    runs.push({
      ...appCost(before.rust, after.rust),
      ...gpuCost(gpuBefore, gpuAfter, after.rust.gpus, (after.rust.atMs - before.rust.atMs) / 1000),
      ...pageCost("notch", before.page, after.page),
      ...(other ? pageCost("taskbar", otherBefore, otherAfter) : {}),
    });
    log(`  run ${i + 1}/${RUNS}: ${runs.at(-1).cpuPercent.toFixed(2)} % of one core`);
    before = after;
    gpuBefore = gpuAfter;
    otherBefore = otherAfter;
  }
  return runs;
}

const scenarios = {
  /** From launch to the notch page loaded, and what the app used in its first 12 s. */
  async "cold-start"() {
    const runs = [];
    for (let i = 0; i < RUNS; i++) {
      const app = await launch();
      const wait = app.started + 12_000 - Date.now();
      if (wait > 0) await sleep(wait);
      const reading = await meter(app.page);
      runs.push({ readyMs: app.readyMs, ...startCost(reading.rust) });
      log(`  run ${i + 1}/${RUNS}: ready in ${app.readyMs} ms`);
      await quit(app);
    }
    return { runs };
  },

  /** A minute with nothing happening, notch closed, after a minute of settling: the first one after a start is busier. */
  async idle() {
    return { runs: await session(60_000, (app) => measured(app, 60_000)) };
  },

  /** The notch opened and closed three times, as its shortcut does. */
  async "notch-open-close"() {
    return {
      runs: await session(15_000, (app) =>
        measured(app, 0, async () => {
          for (let k = 0; k < 3; k++) {
            await emit(app.page, "notch://shortcut");
            await sleep(1500);
            await emit(app.page, "notch://shortcut");
            await sleep(1500);
          }
        }),
      ),
    };
  },

  /** The notch opened on its first tool, then each of the next five, as their shortcuts do, then closed. */
  async "tool-switch"() {
    const notes = [];
    const runs = await session(15_000, async (app) => {
      const tools = (await bench(app.page, "tools()")).slice(0, 6);
      notes.push(`tools: ${tools.join(", ")}`);
      return measured(app, 0, async () => {
        await emit(app.page, "notch://open", tools[0]);
        await sleep(1200);
        for (const tool of tools.slice(1)) {
          await emit(app.page, "notch://tool", tool);
          await sleep(1200);
        }
        await emit(app.page, "notch://shortcut");
        await sleep(1500);
      });
    });
    return { runs, notes };
  },

  /** Half a minute at a time while a media session plays, notch closed. */
  async music() {
    const notes = [];
    const runs = await session(10_000, async (app) => {
      const player = helper("media.ps1", ["-Volume", String(Number(options.volume) || 0)]);
      try {
        await sleep(8000);
        const playing = await app.page.evaluate('window.__TAURI_INTERNALS__.invoke("media_get")').catch(() => null);
        notes.push(playing ? `media session seen: ${playing.title}` : "no media session seen: the scenario measured no music");
        return await measured(app, 30_000);
      } finally {
        kill(player);
      }
    });
    return { runs, notes };
  },

  /** Half a minute at a time with the app's taskbar on and 30 more windows in it. */
  async "taskbar-30"() {
    const notes = [];
    const runs = await session(10_000, async (app) => {
      await bench(app.page, 'set("taskbar.enabled", true)');
      let windows = null;
      let bar = null;
      try {
        await sleep(6000);
        windows = helper("windows.ps1", ["-Count", "30"]);
        await sleep(8000);
        const target = (await pages(BENCH_PORT)).find((t) => TASKBAR.test(t.url));
        if (target) bar = await Page.open(target);
        else notes.push("no taskbar page: only the notch window was measured");
        return await measured(app, 30_000, null, bar);
      } finally {
        if (windows) kill(windows);
        bar?.close();
        await bench(app.page, 'set("taskbar.enabled", false)').catch(() => {});
        await sleep(3000);
      }
    });
    return { runs, notes };
  },
};

async function prepare() {
  // The first start of a new copy shows Setup; the bench starts from it done, every tool as it comes.
  const app = await launch();
  try {
    await sleep(3000);
    const { rust } = await meter(app.page);
    const gpu = { asked: process.env.HOLMLET_GPU === "economical" ? "economical" : "default", processors: (rust.gpus ?? []).map(([name]) => name), used: gpuInUse(rust) };
    if ((await bench(app.page, 'get("setup.done")')) !== true) {
      log("first start of the measuring copy: Setup marked done");
      await bench(app.page, 'set("setup.done", true)');
      await sleep(2000);
    }
    return gpu;
  } finally {
    await quit(app);
  }
}

function git(...args) {
  try {
    return execFileSync("git", args, { cwd: source, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

async function main() {
  if (process.platform !== "win32") throw new Error("the bench runs on Windows");
  if (!existsSync(exe)) throw new Error(`no measuring build at ${exe}: run npm run bench:build first`);
  const running = others();
  if (running.length) throw new Error(`quit Holmlet first (${running.join(", ")}): the measuring copy shares its single-instance lock`);

  const chosen = options.only ? options.only.split(",").map((s) => s.trim()) : Object.keys(scenarios);
  for (const name of chosen) if (!scenarios[name]) throw new Error(`no scenario ${name} (${Object.keys(scenarios).join(", ")})`);

  const gpu = await prepare();
  log(`graphics: ${gpu.used.join(", ") || "unknown"} (asked: ${gpu.asked}; on this PC: ${gpu.processors.join(", ")})`);
  const result = {
    schema: 1,
    date: new Date().toISOString(),
    app: { version: JSON.parse(readFileSync(join(source, "src-tauri/tauri.conf.json"), "utf8")).version, commit: `${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? "-dirty" : ""}`, build: "bench" },
    machine: { cpu: os.cpus()[0]?.model.trim() ?? "", cores: os.cpus().length, memoryGb: Math.round(os.totalmem() / 2 ** 30), windows: `${os.version()} ${os.release()}` },
    gpu,
    runs: RUNS,
    scenarios: {},
  };
  for (const name of chosen) {
    log(`${name}`);
    const { runs, notes } = await scenarios[name]();
    result.scenarios[name] = { median: medians(runs), runs, ...(notes?.length ? { notes } : {}) };
  }

  const dir = join(root, "src-tauri/target/bench/results");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${result.date.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
  if (options.reference) writeFileSync(join(here, "reference.json"), `${JSON.stringify(result, null, 2)}\n`);
  if (options.out) writeFileSync(options.out, `${JSON.stringify(result, null, 2)}\n`);
  for (const [name, s] of Object.entries(result.scenarios)) {
    const m = s.median;
    const shown = ["readyMs", "cpuMs", "cpuPercent", "gpuPercent", "wakeupsPerSecond", "memoryMb", "notch.frames.p95", "taskbar.frames.p95"].filter((k) => k in m);
    console.log(`${name.padEnd(18)} ${shown.map((k) => `${k} ${m[k]}`).join(" · ")}${s.notes ? ` (${s.notes.join("; ")})` : ""}`);
  }
  console.log(`bench: ${file}${options.reference ? " (and scripts/bench/reference.json)" : ""}`);
}

const cleanup = () => {
  for (const child of helpers) kill(child);
  if (current) kill(current);
};
process.on("SIGINT", () => {
  cleanup();
  process.exit(130);
});
main().catch((error) => {
  cleanup();
  console.error(`bench: ${error.message}`);
  process.exit(1);
});
