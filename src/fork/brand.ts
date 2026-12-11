// Holmlet is a modified version of Crest by Andrea Loroni (GPL-3.0). The fork's name lives here, so that crest's own
// texts, translations included, keep their wording and a merge of crest touches as few lines as possible.

/** The name the app shows. */
export const BRAND = "Holmlet";

/** The fork's repository, for the names sent to online services. */
export const REPO = "https://github.com/devohmycode/holmlet";

/** The command line tool that sends notices to the notch (src-tauri/src/bin/holmlet-notify.rs). */
export const NOTIFY = "holmlet-notify";

/**
 * The app's mark in one colour, the H of its icon (assets/logo/holmlet-mark-mono.svg): its rectangles as x, y, width, height and
 * corner radius in a 1024 box, within the 160 to 864 square crest's mark fills, so the views that crop it (the Start button) still
 * frame it. Stems and crossbar a third of the H's width, as the icon's.
 */
export const MARK = [
  [248, 160, 176, 704, 44],
  [600, 160, 176, 704, 44],
  [400, 424, 224, 176, 0],
] as const;

const CREST = /\bCrest\b|\bcrest-notify\b/g;

/**
 * A text written for crest, with the app's name in place of "Crest" and its tool's in place of "crest-notify" ("crestisland.app",
 * "crest-plugin.json" and "crest" are left alone).
 */
export function rebrand(text: string): string {
  return text.includes("Crest") || text.includes("crest-notify") ? text.replace(CREST, (name) => (name === "Crest" ? BRAND : NOTIFY)) : text;
}
