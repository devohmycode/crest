// The micro-benchmarks: the Rust ones (cargo bench --bench hot, src-tauri/benches/hot.rs, built as the release is) and the
// pages' (src/fork/bench/micro.ts, tinybench), written together to src-tauri/target/bench/micro/<date>.json.
//   npm run bench:micro                  both
//   npm run bench:micro -- --pages-only  the pages' only (no Rust build)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { runPageBench } from "../../src/fork/bench/micro.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { values: options } = parseArgs({ options: { "pages-only": { type: "boolean", default: false } } });

/** Every estimate criterion wrote under target/criterion since `since` (ms), as nanoseconds per call. */
function criterionResults(since) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (!statSync(path).isDirectory()) continue;
      const estimates = join(path, "new", "estimates.json");
      const benchmark = join(path, "new", "benchmark.json");
      if (existsSync(estimates) && existsSync(benchmark) && statSync(estimates).mtimeMs >= since) {
        const e = JSON.parse(readFileSync(estimates, "utf8"));
        const b = JSON.parse(readFileSync(benchmark, "utf8"));
        const round = (n) => Math.round(n * 10) / 10;
        out.push({
          name: b.full_id ?? b.title ?? name,
          meanNs: round(e.mean.point_estimate),
          medianNs: round(e.median.point_estimate),
          low95Ns: round(e.mean.confidence_interval.lower_bound),
          high95Ns: round(e.mean.confidence_interval.upper_bound),
        });
      } else {
        walk(path);
      }
    }
  };
  const dir = join(root, "src-tauri/target/criterion");
  if (existsSync(dir)) walk(dir);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const result = {
  schema: 1,
  date: new Date().toISOString(),
  machine: { cpu: os.cpus()[0]?.model.trim() ?? "", cores: os.cpus().length, node: process.version },
  rust: [],
  pages: [],
};

if (!options["pages-only"]) {
  const started = Date.now();
  // One command line: cargo's output streams to the terminal as it runs.
  const cargo = spawnSync("cargo bench --bench hot", { cwd: join(root, "src-tauri"), stdio: "inherit", shell: true });
  if (cargo.status !== 0) process.exit(cargo.status ?? 1);
  result.rust = criterionResults(started);
}
result.pages = await runPageBench();

const dir = join(root, "src-tauri/target/bench/micro");
mkdirSync(dir, { recursive: true });
const file = join(dir, `${result.date.replace(/[:.]/g, "-")}.json`);
writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
for (const r of [...result.rust.map((r) => ({ ...r, side: "rust" })), ...result.pages.map((r) => ({ ...r, side: "page" }))]) {
  console.log(`${r.side.padEnd(5)} ${r.name.padEnd(36)} ${String(r.meanNs).padStart(12)} ns`);
}
console.log(`micro-benchmarks: ${file}`);
