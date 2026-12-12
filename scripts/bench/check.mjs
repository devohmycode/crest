// Judges a bench result against the budgets (scripts/bench/budgets.json) and a reference: exits with 1 when a key metric got
// worse than the reference beyond the tolerance, or when a budget the reference met is now broken. Budgets the reference
// already broke are shown as known. On GitHub Actions the verdict also goes to the job's summary.
//   npm run bench:check                                   the latest result against scripts/bench/reference.json
//   npm run bench:check -- --reference a.json --result b.json
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { judge } from "../../src/fork/bench/budgets.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { values } = parseArgs({ options: { reference: { type: "string" }, result: { type: "string" } } });

export function latestResult() {
  const dir = join(root, "src-tauri/target/bench/results");
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  if (!files.length) throw new Error("no bench result yet: run npm run bench");
  return join(dir, files.at(-1));
}

const referenceFile = values.reference ?? join(root, "scripts/bench/reference.json");
const resultFile = values.result ?? latestResult();
const reference = JSON.parse(readFileSync(referenceFile, "utf8"));
const result = JSON.parse(readFileSync(resultFile, "utf8"));
const budgets = JSON.parse(readFileSync(join(root, "scripts/bench/budgets.json"), "utf8"));
const verdict = judge(result, reference, budgets);

const lines = [];
const say = (line = "") => {
  lines.push(line);
  console.log(line);
};
say(`result:    ${resultFile} (${result.app.commit}, ${result.date})`);
say(`reference: ${referenceFile} (${reference.app.commit}, ${reference.date})`);
if (reference.machine.cpu !== result.machine.cpu) say(`note: two machines (${reference.machine.cpu} / ${result.machine.cpu}); compare on one`);
const hours = (Date.parse(result.date) - Date.parse(reference.date)) / 3_600_000;
if (Math.abs(hours) > 2) {
  say(`note: measured ${Math.round(Math.abs(hours))} h apart. Other apps change what the app costs (its taskbar lists their windows, their`);
  say("      timers wake it more often): re-measure the reference (npm run bench -- --reference) when the PC's state changed.");
}
say();
say("Budgets");
for (const b of verdict.budgets) {
  const mark = b.value === undefined ? "–  not measured" : b.ok ? "ok" : b.known ? "over (already in the reference)" : "OVER";
  say(`  ${`${b.scenario} ${b.metric}`.padEnd(34)} ${String(b.value ?? "").padStart(9)} / ${String(b.max).padEnd(7)} ${mark}`);
}
const rows = (title, list) => {
  if (!list.length) return;
  say();
  say(title);
  for (const r of list) say(`  ${`${r.scenario} ${r.metric}`.padEnd(34)} ${String(r.reference).padStart(9)} → ${String(r.value).padEnd(9)} ${r.percent > 0 ? "+" : ""}${r.percent} %`);
};
rows(`Regressions (worse than the reference by more than ${budgets.tolerancePercent} %)`, verdict.regressions);
rows(`Improvements (better than the reference by more than ${budgets.tolerancePercent} %)`, verdict.improvements);
say();
say(verdict.failed ? "FAILED: a key metric regressed or a budget broke" : "passed: no regression, no budget newly broken");

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Bench\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
process.exit(verdict.failed ? 1 : 0);
