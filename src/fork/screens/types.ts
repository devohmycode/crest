// The screens module's contract with Rust (Windows): the commands' payloads, their errors and the events the notch window receives.
// Pure types, no imports, so the tests and every window can load them.

/** One physical monitor as Rust inventories it; `id` is a stable identity built from model, serial and connection, never a handle. */
export interface Screen {
  id: string;
  /** The GDI name of its display, as display_monitors gives it ("\\.\DISPLAY2"). */
  name: string;
  model: string;
  primary: boolean;
  /** A laptop's own panel: brightness through WMI, never DDC/CI. */
  internal: boolean;
  /** Two outputs could be this monitor: nothing is restored to it until the user associates it again. */
  ambiguous: boolean;
  /** Excluded from exchanges, or an analysis of its capabilities was interrupted: it receives no request. */
  blocked: boolean;
  /** Only a scan interruption can be cleared with the recovery button. */
  interrupted?: boolean;
  /** 0, 90, 180 or 270. */
  rotation: number;
}

/** The continuous settings, 0..100 in every direction; Rust converts the monitor's own range. */
export type LevelSetting = "brightness" | "contrast" | "volume";
/** The discrete VCP settings: colour preset (0x14), input (0x60), power mode (0xD6), raw values. */
export type ChoiceSetting = "color" | "input" | "power";
export type Setting = LevelSetting | ChoiceSetting | "rotation";

export const LEVEL_SETTINGS: readonly LevelSetting[] = ["brightness", "contrast", "volume"];
export const CHOICE_SETTINGS: readonly ChoiceSetting[] = ["color", "input", "power"];

/** Why a command was refused; anything else Rust sends counts as "failed". */
export type ScreenError = "unsupported" | "disconnected" | "denied" | "invalid" | "timeout" | "unverified" | "superseded" | "busy" | "ambiguous" | "failed";

const ERRORS: readonly ScreenError[] = ["unsupported", "disconnected", "denied", "invalid", "timeout", "unverified", "superseded", "busy", "ambiguous", "failed"];

/** The error a rejected command carries, from whatever it rejected with. */
export function screenError(e: unknown): ScreenError {
  const s = typeof e === "string" ? e : e instanceof Error ? e.message : "";
  return (ERRORS as readonly string[]).includes(s) ? (s as ScreenError) : "failed";
}

/** What a screen allows beyond brightness, contrast and volume; `exclude` keeps it out of every exchange, `associated` confirms an ambiguous identity. */
export interface ScreenPermission {
  exclude?: boolean;
  color?: boolean;
  input?: boolean;
  power?: boolean;
  associated?: boolean;
}

/** screen_configure's payload. */
export interface ScreenConfig {
  enabled: boolean;
  /** How long after a change of topology or a wake Rust waits before it inventories again. */
  delayMs: number;
  /** The wheel over Holmlet's tray icon sends screen://wheel. */
  trayWheel: boolean;
  permissions: Record<string, ScreenPermission>;
  /** Models that never receive a DDC/CI request. */
  excludedModels: string[];
}

/** The discrete values a screen offers, by setting ("color", "input", "power"). */
export type Choices = Partial<Record<string, number[]>>;

/** The foreground window: its program and the display it is on. */
export interface ScreenContext {
  exe: string;
  name: string;
}

/** A change Rust saw on a screen (physical buttons, Windows' own slider), or one brightness_set made; the screen itself is already set. */
export interface ScreenLevel {
  id: string;
  value: number;
}

/** A change screen_set confirmed, sent to every window. */
export interface ScreenChanged {
  id: string;
  setting: Setting;
  value: number;
}

/** A request from the command line companion that the interface answers (screen_reply). */
export interface CliRequest {
  request: number;
  op: string;
  id?: string;
  setting?: string;
  value?: number;
  confirm?: boolean;
}
