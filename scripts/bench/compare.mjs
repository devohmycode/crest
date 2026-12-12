// Compares two benches (scripts/bench/run.mjs) metric by metric: the key metrics of each scenario, and every other metric
// that moved more than the threshold. Exits with 1 when a key metric moved more than the threshold.
//   npm run bench:compare                          the reference against the latest result
//   npm run bench:compare -- a.json b.json [--threshold 10]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { compare } from "../../src/fork/bench/metrics.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { values, positionals } = parseArgs({ allowPositionals: true, options: { threshold: { type: "string", default: "10" } } });
const threshold = Number(values.threshold) || 10;

function latest() {
  const dir = join(root, "src-tauri/target/bench/results");
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  if (!files.length) throw new Error("no bench result yet: run npm run bench");
  return join(dir, files.at(-1));
}

const [a, b] = positionals.length >= 2 ? positionals : [join(root, "scripts/bench/reference.json"), positionals[0] ?? latest()];
const before = JSON.parse(readFileSync(a, "utf8"));
const after = JSON.parse(readFileSync(b, "utf8"));
console.log(`before: ${a} (${before.app.commit}, ${before.date})`);
console.log(`after:  ${b} (${after.app.commit}, ${after.date})`);
if (before.machine.cpu !== after.machine.cpu) console.log(`note: two machines (${before.machine.cpu} / ${after.machine.cpu})`);

let off = 0;
let scenario = "";
for (const d of compare(before, after)) {
  const moved = Math.abs(d.percent) > threshold;
  if (!d.key && !moved) continue;
  if (d.scenario !== scenario) console.log(`\n${(scenario = d.scenario)}`);
  if (d.key && moved) off++;
  const sign = d.percent > 0 ? "+" : "";
  console.log(`  ${d.key ? "*" : " "} ${d.metric.padEnd(32)} ${String(d.before).padStart(10)} → ${String(d.after).padEnd(10)} ${sign}${d.percent} %${moved ? " !" : ""}`);
}
console.log(`\n${off ? `${off} key metric(s) moved more than ${threshold} %` : `every key metric within ${threshold} %`} (* key metric, ! over ${threshold} %)`);
process.exit(off ? 1 : 0);
