// What the island shows after a change the screens module made (a shortcut, the tray's wheel, a profile, a script): the screen's or
// the group's name, the level confirmed, a profile's name, and a partial failure said as one. Never a success for an error. Pure;
// `tr` is passed in so this stays free of i18n.

import type { StatusAlert } from "../../notch/row/status.ts";
import type { ScreenError, Setting } from "./types.ts";

type Tr = (de: string, vars?: Record<string, string | number>) => string;

const SETTING_NAMES: Partial<Record<Setting, string>> = { brightness: "Helligkeit", contrast: "Kontrast", volume: "Lautsprecher des Monitors" };

/** A level confirmed on one screen, or on the group (`who` is the group's name then). */
export function levelOsd(who: string, setting: Setting, level: number, tr: Tr): StatusAlert {
  const p = Math.round(Math.min(100, Math.max(0, level)));
  if (setting === "brightness") return { kind: "brightness", icon: p < 50 ? "sun-dim" : "sun", text: tr("{n} · {p} %", { n: who, p }), tone: "normal", accent: "yellow", level: p };
  // The monitor's own speakers: a monitor, never the speaker of the system volume.
  const name = tr(SETTING_NAMES[setting] ?? "Helligkeit");
  return { kind: "brightness", icon: "monitor", text: tr("{n} · {s} {p} %", { n: who, s: name, p }), tone: "normal", accent: setting === "volume" ? "blue" : "indigo", level: p };
}

/** A profile applied: its name, and how many writes failed. Nothing written at all (every screen absent) is no success either. */
export function profileOsd(name: string, failed: number, total: number, tr: Tr): StatusAlert {
  if (total === 0 || failed >= total) return { kind: "brightness", icon: "monitor", text: tr("{n} · nicht angewendet", { n: name }), tone: "warning" };
  if (failed > 0) return { kind: "brightness", icon: "monitor", text: tr("{n} · {f} von {t} fehlgeschlagen", { n: name, f: failed, t: total }), tone: "warning" };
  return { kind: "brightness", icon: "monitor", text: name, tone: "normal", accent: "indigo" };
}

/** A change refused or unconfirmed. */
export function errorOsd(who: string, error: ScreenError, tr: Tr): StatusAlert {
  return { kind: "brightness", icon: "monitor", text: tr("{n} · {e}", { n: who, e: tr(errorText(error)) }), tone: "warning" };
}

/** The short text for an error, a German id. */
export function errorText(error: ScreenError): string {
  switch (error) {
    case "unsupported":
      return "Nicht unterstützt";
    case "disconnected":
      return "Getrennt";
    case "denied":
      return "Nicht erlaubt";
    case "invalid":
      return "Ungültiger Wert";
    case "timeout":
      return "Keine Antwort";
    case "unverified":
      return "Nicht bestätigt";
    case "busy":
      return "Beschäftigt";
    case "ambiguous":
      return "Zuordnung unklar";
    case "superseded":
      return "Ersetzt";
    default:
      return "Fehlgeschlagen";
  }
}
