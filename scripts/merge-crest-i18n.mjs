// Settles the conflicts a merge of crest leaves in the translations. crest and Holmlet both add their new texts at the end
// of each catalog (src/i18n/*.json), so a version of crest that brings new texts stops the merge on the same lines in all
// eleven languages. This keeps both sides, crest's texts first, puts the commas back, keeps the file's line endings and
// checks that each file still reads as JSON. A text both sides added keeps crest's translation.
//
//   git merge --no-commit upstream/main     # stops on src/i18n/*.json
//   node scripts/merge-crest-i18n.mjs       # or: node scripts/merge-crest-i18n.mjs <folder of the catalogs>
//   npm run i18n && git add src/i18n
//
// Files without conflict markers are left as they are. Exits with 1 when a file still does not read as JSON.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const folder = resolve(process.argv[2] ?? "src/i18n");
const ENTRY = /^\s*"((?:[^"\\]|\\.)*)"\s*:/;
const keyOf = (line) => ENTRY.exec(line)?.[1] ?? null;

/** The file with each conflict replaced by crest's lines then Holmlet's, and the counts. */
export function settle(text) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const out = [];
  let side = null;
  let ours = [];
  let theirs = [];
  const counts = { conflicts: 0, crest: 0, holmlet: 0, both: [] };
  for (const line of text.split(/\r?\n/)) {
    if (side === null && line.startsWith("<<<<<<<")) {
      side = "ours";
      ours = [];
      theirs = [];
    } else if (side === "ours" && line.startsWith("|||||||")) {
      side = "base";
    } else if (side !== null && side !== "theirs" && line.startsWith("=======")) {
      side = "theirs";
    } else if (side === "theirs" && line.startsWith(">>>>>>>")) {
      const crest = new Set(theirs.map(keyOf).filter((k) => k !== null));
      const kept = ours.filter((l) => {
        const k = keyOf(l);
        if (k !== null && crest.has(k)) counts.both.push(k);
        return k === null || !crest.has(k);
      });
      out.push(...theirs, ...kept);
      counts.conflicts++;
      counts.crest += crest.size;
      counts.holmlet += kept.filter((l) => keyOf(l) !== null).length;
      side = null;
    } else if (side === "ours") ours.push(line);
    else if (side === "theirs") theirs.push(line);
    else if (side === null) out.push(line);
  }
  // Every entry but the last is followed by a comma: at the end of its line, or alone on the next one (crest has such a
  // line). Only entries that lack one, and a last entry that has one, change.
  const LONE = /^\s*,\s*$/;
  const entries = out.map((l, i) => (keyOf(l) === null ? -1 : i)).filter((i) => i >= 0);
  for (const [n, i] of entries.entries()) {
    let next = i + 1;
    while (next < out.length && out[next].trim() === "") next++;
    const comma = /,\s*$/.test(out[i]) || LONE.test(out[next] ?? "");
    const last = n === entries.length - 1;
    if (!last && !comma) out[i] = `${out[i]},`;
    if (last && comma) {
      out[i] = out[i].replace(/,\s*$/, "");
      if (LONE.test(out[next] ?? "")) out.splice(next, 1);
    }
  }
  return { text: out.join(eol), counts };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1"));
if (isMain) {
  let failed = false;
  for (const name of readdirSync(folder).filter((f) => f.endsWith(".json")).sort()) {
    const path = join(folder, name);
    const before = readFileSync(path, "utf8");
    if (!before.includes("<<<<<<<")) continue;
    const { text, counts } = settle(before);
    writeFileSync(path, text);
    let reads = true;
    try {
      JSON.parse(text);
    } catch (e) {
      reads = false;
      failed = true;
      console.error(`${name}: does not read as JSON after settling: ${e.message}`);
    }
    const both = counts.both.length ? `, ${counts.both.length} in both kept as crest's (${counts.both.join(", ")})` : "";
    if (reads) console.log(`${name}: ${counts.conflicts} conflict(s), ${counts.crest} text(s) from crest, ${counts.holmlet} from Holmlet${both}`);
  }
  process.exit(failed ? 1 : 0);
}
