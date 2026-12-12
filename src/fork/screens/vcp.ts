// The discrete VCP values a monitor offers: their usual names (MCCS), the user's own labels for them, and whether a value may be sent.
// Pure; the names are German ids, put through t() where they show.

import type { ChoiceSetting } from "./types.ts";

/** MCCS 0x14: colour presets. */
const COLOR: Record<number, string> = {
  1: "sRGB",
  2: "Nativ",
  3: "4000 K",
  4: "5000 K",
  5: "6500 K",
  6: "7500 K",
  7: "8200 K",
  8: "9300 K",
  9: "10000 K",
  10: "11500 K",
  11: "Benutzer 1",
  12: "Benutzer 2",
  13: "Benutzer 3",
};

/** MCCS 0x60: inputs (and the USB-C code several makers use). */
const INPUT: Record<number, string> = {
  1: "VGA 1",
  2: "VGA 2",
  3: "DVI 1",
  4: "DVI 2",
  5: "Composite 1",
  6: "Composite 2",
  7: "S-Video 1",
  8: "S-Video 2",
  12: "Component 1",
  13: "Component 2",
  15: "DisplayPort 1",
  16: "DisplayPort 2",
  17: "HDMI 1",
  18: "HDMI 2",
  27: "USB-C",
};

/** MCCS 0xD6: power modes. */
const POWER: Record<number, string> = {
  1: "Ein",
  2: "Bereitschaft",
  3: "Ruhezustand",
  4: "Aus",
  5: "Ausgeschaltet",
};

const NAMES: Record<ChoiceSetting, Record<number, string>> = { color: COLOR, input: INPUT, power: POWER };

/** Names that are the same in every language: they skip t(). */
export const LITERAL = (name: string) => /^(sRGB|\d+ K|VGA \d|DVI \d|Composite \d|S-Video \d|Component \d|DisplayPort \d|HDMI \d|USB-C)$/.test(name);

/** The user's labels: for every screen, and for one screen, which wins. */
export interface ChoiceLabels {
  global: Partial<Record<ChoiceSetting, Record<string, string>>>;
  own: Partial<Record<ChoiceSetting, Record<string, string>>>;
}

/** A value's label: the user's, the usual name (`tr` translates it), or its code in hexadecimal for one the norm does not name. */
export function choiceName(setting: ChoiceSetting, value: number, labels: ChoiceLabels, tr: (id: string) => string): string {
  const mine = labels.own[setting]?.[String(value)]?.trim() || labels.global[setting]?.[String(value)]?.trim();
  if (mine) return mine;
  const name = NAMES[setting][value];
  if (name) return LITERAL(name) ? name : tr(name);
  return `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;
}

/** Whether `value` may be sent: only a value the monitor itself offered, as read and validated by Rust. */
export const choiceAllowed = (value: number, offered: readonly number[] | undefined): boolean => !!offered && offered.includes(value);

/** The power modes that switch the picture off: they ask first, and their way back may be the monitor's own button. */
export const powersOff = (value: number): boolean => value >= 2;

/** The choices Rust sent, made safe: only lists of whole VCP values (0..255) for the known settings, each value once. */
export function normalizeChoices(raw: unknown): Partial<Record<ChoiceSetting, number[]>> {
  const out: Partial<Record<ChoiceSetting, number[]>> = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const setting of ["color", "input", "power"] as const) {
    const list = (raw as Record<string, unknown>)[setting];
    if (!Array.isArray(list)) continue;
    const clean = [...new Set(list.filter((v): v is number => Number.isInteger(v) && v >= 0 && v <= 255))];
    if (clean.length) out[setting] = clean;
  }
  return out;
}

/** Labels as saved, made safe: codes as decimal strings, trimmed texts of at most 40 characters. */
export function normalizeLabels(raw: unknown): Partial<Record<ChoiceSetting, Record<string, string>>> {
  const out: Partial<Record<ChoiceSetting, Record<string, string>>> = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const setting of ["color", "input", "power"] as const) {
    const map = (raw as Record<string, unknown>)[setting];
    if (typeof map !== "object" || map === null) continue;
    const clean: Record<string, string> = {};
    for (const [code, text] of Object.entries(map)) if (/^\d{1,3}$/.test(code) && typeof text === "string" && text.trim()) clean[code] = text.trim().slice(0, 40);
    if (Object.keys(clean).length) out[setting] = clean;
  }
  return out;
}
