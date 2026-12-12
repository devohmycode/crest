// The history of the bench results on this PC (src-tauri/target/bench/results), oldest first: each result's key numbers and
// its verdict against the reference and the budgets, as npm run bench:check gives it.
//   npm run bench:history
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { judge } from "../../src/fork/bench/budgets.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = join(root, "src-tauri/target/bench/results");
const reference = JSON.parse(readFileSync(join(root, "scripts/bench/reference.json"), "utf8"));
const budgets = JSON.parse(readFileSync(join(root, "scripts/bench/budgets.json"), "utf8"));

const columns = [
  ["ready ms", "cold-start", "readyMs"],
  ["idle %", "idle", "cpuPercent"],
  ["idle wake/s", "idle", "wakeupsPerSecond"],
  ["idle MB", "idle", "memoryMb"],
  ["open p95", "notch-open-close", "notch.frames.p95"],
  ["open %", "notch-open-close", "cpuPercent"],
  ["music %", "music", "cpuPercent"],
];
console.log(`${"date".padEnd(17)} ${"commit".padEnd(15)} ${columns.map(([h]) => h.padStart(11)).join(" ")}  verdict`);
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
  const result = JSON.parse(readFileSync(join(dir, file), "utf8"));
  const cells = columns.map(([, scenario, metric]) => {
    const v = result.scenarios[scenario]?.median[metric];
    return (v === undefined ? "–" : String(Math.round(v * 100) / 100)).padStart(11);
  });
  const v = judge(result, reference, budgets);
  const what = [
    ...v.regressions.map((r) => `${r.scenario} ${r.metric} ${r.percent > 0 ? "+" : ""}${r.percent} %`),
    ...v.budgets.filter((b) => !b.ok && !b.known).map((b) => `${b.scenario} ${b.metric} over ${b.max}`),
  ];
  const date = result.date.slice(0, 16).replace("T", " ");
  console.log(`${date.padEnd(17)} ${result.app.commit.padEnd(15)} ${cells.join(" ")}  ${v.failed ? `FAILED: ${what.join("; ")}` : "ok"}`);
}
