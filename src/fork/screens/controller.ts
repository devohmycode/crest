// The screens module at work, in the notch window only (Rust sends it the module's events): it tells Rust the permissions, lists the
// screens, moves the linked screens together, applies profiles, runs the rules, the shortcuts, the tray's wheel and the command
// line's requests, and shows what it did in the island. The panel and the settings call it for every change made by hand.

import { settings } from "../../settings/store";
import { systemDark } from "../../notch/glass/media";
import { navigate } from "../../notch/nav";
import { isNative, settingsWindow } from "../../platform/native";
import { display } from "../../platform/services";
import { activeToolHotkeys, takenByLauncher, usableHotkeys } from "../../features/window/store";
import { HOTKEY_KINDS } from "../../features/window/hotkeys";
import { showStatusAlert } from "../../features/status/store";
import { t } from "../../i18n";
import { decide, hold, keyOf, writes, type Claim, type Hold, type Source } from "./arbiter";
import { onScreens, screensApi, screensAvailable } from "./bridge";
import { answer } from "./cli";
import { afterProfile, echoes, members, nudge, place, position, propagate, relink } from "./link";
import { errorOsd, levelOsd, profileOsd } from "./osd";
import { configOf, ownOf, permissions } from "./prefs";
import { absent, outcome, plan, retryable, type ProfileScreen, type ProfileSetting, type Step, type StepResult } from "./profiles";
import { blend, dueAt, nextCheck } from "./schedule";
import { shortcutKeys, type Target } from "./shortcuts";
import { keysError, levelOf, relist, screenName, screenPrefs, screensState, setReading, updateOwn, updatePrefs, type Origin } from "./store";
import { choiceAllowed } from "./vcp";
import { LEVEL_SETTINGS, screenError, type ChoiceSetting, type CliRequest, type LevelSetting, type Screen, type ScreenError, type ScreenLevel, type Setting } from "./types";
import { writer } from "./queue";

/** How far a shortcut moves a brightness, in points. */
const KEY_STEP = 10;
/** A rotation not kept within this goes back. */
const ROTATION_MS = 15_000;
/** The app in front counts once it stayed this long (switching through the island or Alt+Tab is not a change). */
const APP_SETTLE_MS = 1500;
const APP_POLL_MS = 2000;
/** Holmlet's own windows never count as the app in front. */
const OWN_EXE = /^(holmlet|crest)(\.exe)?$/i;

const levels = writer((key, value) => {
  const [id, setting] = splitKey(key);
  return screensApi.set(id, setting as Setting, value, false);
});
const echo = echoes();
let holds: Hold[] = [];
/** What the rules last asked for, by screen and setting. */
const asked = new Map<string, number>();
let claims: Claim[] = [];
let lastRule = "";

const splitKey = (key: string): [string, string] => {
  const at = key.lastIndexOf("/");
  return [key.slice(0, at), key.slice(at + 1)];
};
const screenById = (id: string): Screen | undefined => screensState.get().screens.find((s) => s.id === id);
const nameOf = (id: string) => {
  const list = screensState.get().screens;
  const at = list.findIndex((s) => s.id === id);
  return at >= 0 ? screenName(list[at], screenPrefs.get(), at) : id;
};
const linkOn = () => settings.get().display.brightnessAll;

/** Why a screen may not take a setting now, or null. Rust refuses the same; the check here keeps shortcuts, profiles and scripts quiet. */
export function refusal(id: string, setting: Setting): ScreenError | null {
  const s = screenById(id);
  if (!s) return "disconnected";
  const own = ownOf(screenPrefs.get(), id);
  if (own.exclude || s.blocked) return "denied";
  if (s.ambiguous && !own.associated) return "ambiguous";
  if ((setting === "color" && !own.color) || (setting === "input" && !own.input) || (setting === "power" && !own.power)) return "denied";
  return null;
}

/** The screens the group moves: those that can take a command, not left out of the group. */
function groupIds(): string[] {
  const p = screenPrefs.get();
  const ok = screensState.get().screens.filter((s) => refusal(s.id, "brightness") === null).map((s) => s.id);
  return members(ok, ok.filter((id) => ownOf(p, id).outOfGroup));
}

const currentLevels = (ids: readonly string[]) => Object.fromEntries(ids.map((id) => [id, levelOf(id, "brightness")]));

/** One level written, its reading kept (the level confirmed, or the error with the last level known). */
async function writeLevel(id: string, setting: LevelSetting, value: number, origin: Origin): Promise<number> {
  const refused = refusal(id, setting);
  if (refused) throw refused;
  if (setting === "brightness") echo.note(id, value, Date.now());
  const o = await levels.write(keyOf(id, setting), Math.round(value));
  if ("skipped" in o) throw "superseded";
  if (o.error !== null) {
    const e = screenError(o.error);
    if (!o.stale) setReading(id, setting, { value: levelOf(id, setting), error: e, origin, at: Date.now() });
    throw e;
  }
  const confirmed = o.value as number;
  if (!o.stale) setReading(id, setting, { value: confirmed, error: null, origin, at: Date.now() });
  return confirmed;
}

/** A change made by hand holds against the rules for the time chosen. */
function holdByHand(id: string, setting: ProfileSetting, value: number) {
  holds = hold(holds, claims, id, setting, value, Date.now(), screenPrefs.get().automation.holdMin);
  asked.delete(keyOf(id, setting));
}

function saveGroup(group: ReturnType<typeof relink>) {
  if (JSON.stringify(group) !== JSON.stringify(screenPrefs.get().group)) updatePrefs((p) => ({ ...p, group }));
}

/** The others of the group follow `driver`, already set to `value`. */
function follow(driver: string, value: number) {
  if (!linkOn()) return;
  const ids = groupIds();
  const p = propagate(screenPrefs.get().mode, screenPrefs.get().group, driver, value, currentLevels(ids), ids);
  saveGroup(p.group);
  for (const [id, v] of Object.entries(p.targets)) {
    holdByHand(id, "brightness", v);
    void writeLevel(id, "brightness", v, "group").catch(() => {});
  }
}

/** A change made by hand on one screen (the panel, a script, a shortcut aimed at it): held against the rules, followed by the group. */
export function setLevel(id: string, setting: LevelSetting, value: number, origin: Origin = "user"): Promise<number> {
  const refused = refusal(id, setting);
  if (refused) return Promise.reject(refused);
  if (!Number.isFinite(value) || value < 0 || value > 100) return Promise.reject("invalid");
  holdByHand(id, setting, value);
  if (setting === "brightness") follow(id, value);
  return writeLevel(id, setting, value, origin);
}

/** The group's own slider: where it stands now, null without members. */
export function groupLevel(): number | null {
  const ids = groupIds();
  return position(screenPrefs.get().mode, screenPrefs.get().group, currentLevels(ids), ids);
}

/** The group's own slider moved by hand: every member, the gaps kept with "offsets". */
export function setGroupLevel(level: number) {
  const ids = groupIds();
  const p = place(screenPrefs.get().mode, screenPrefs.get().group, level, currentLevels(ids), ids);
  saveGroup(p.group);
  for (const [id, v] of Object.entries(p.targets)) {
    holdByHand(id, "brightness", v);
    void writeLevel(id, "brightness", v, "user").catch(() => {});
  }
}

/** Links the screens again from where they are now (the gaps kept with "offsets"). */
export function relinkGroup() {
  const ids = groupIds();
  saveGroup(relink(currentLevels(ids), ids));
}

/** A colour preset, an input or a power mode: only a value the screen offered, input and power only once confirmed. */
export async function setChoice(id: string, setting: ChoiceSetting, value: number, confirm: boolean, origin: Origin = "user"): Promise<number> {
  const refused = refusal(id, setting);
  if (refused) throw refused;
  // A profile at start or a script may come before the panel ever read them: the choices Rust keeps, without a scan.
  if (!screensState.get().choices[id]) {
    const offered = await screensApi.choices(id).catch(() => ({}));
    screensState.set((s) => ({ ...s, choices: { ...s.choices, [id]: offered } }));
  }
  if (!choiceAllowed(value, screensState.get().choices[id]?.[setting])) throw "invalid";
  if ((setting === "input" || setting === "power") && !confirm) throw "denied";
  // The preset before Holmlet first changed it, for the way back.
  if (setting === "color" && ownOf(screenPrefs.get(), id).initialColor === null) {
    const before = await screensApi.get(id, "color").catch(() => null);
    if (before !== null) updateOwn(id, { initialColor: before });
  }
  try {
    const v = await screensApi.set(id, setting, value, confirm);
    setReading(id, setting, { value: v, error: null, origin, at: Date.now() });
    return v;
  } catch (e) {
    const err = screenError(e);
    // After an input switch the monitor may no longer answer: the result is to be checked, and nothing is tried again.
    setReading(id, setting, { value: null, error: err, origin, at: Date.now() });
    throw err;
  }
}

/** Back to the colour preset read before the first change, checked by reading it again. */
export async function restoreColor(id: string): Promise<boolean> {
  const initial = ownOf(screenPrefs.get(), id).initialColor;
  if (initial === null) return false;
  const v = await setChoice(id, "color", initial, false).catch(() => null);
  const read = await screensApi.get(id, "color").catch(() => null);
  return v === initial && read === initial;
}

let rotationTimer = 0;

/** Turns a screen, then waits for the user to keep it; without an answer within 15 s it goes back. */
export async function rotate(id: string, degrees: number): Promise<void> {
  const s = screenById(id);
  if (!s) throw "disconnected";
  if (screensState.get().rotation) await keepRotation(false);
  const to = await screensApi.set(id, "rotation", degrees, true).catch((e) => {
    throw screenError(e);
  });
  screensState.set((st) => ({ ...st, rotation: { screen: id, from: s.rotation, to, until: Date.now() + ROTATION_MS } }));
  window.clearTimeout(rotationTimer);
  rotationTimer = window.setTimeout(() => void keepRotation(false), ROTATION_MS);
}

export async function keepRotation(keep: boolean): Promise<void> {
  const r = screensState.get().rotation;
  if (!r) return;
  window.clearTimeout(rotationTimer);
  screensState.set((st) => ({ ...st, rotation: null }));
  await screensApi.confirmRotation(r.screen, keep).catch(() => {});
  await relist();
}

// ---------- Profiles ----------

async function runSteps(steps: readonly Step[], origin: Origin): Promise<StepResult[]> {
  return Promise.all(
    steps.map(async (st): Promise<StepResult> => {
      try {
        const value = st.setting === "color" ? await setChoice(st.screen, "color", st.value, false, origin) : await writeLevel(st.screen, st.setting, st.value, origin);
        return { ...st, value, error: null };
      } catch (e) {
        return { ...st, error: screenError(e) };
      }
    }),
  );
}

/** The group's references after a profile set some brightnesses. */
function profileSetGroup(results: readonly StepResult[]) {
  const applied = Object.fromEntries(results.filter((r) => r.setting === "brightness" && !r.error).map((r) => [r.screen, r.value]));
  if (Object.keys(applied).length) saveGroup(afterProfile(screenPrefs.get().mode, screenPrefs.get().group, applied, groupIds()));
}

/** Applies a profile by hand (the panel, a shortcut, a script); null for a profile that no longer exists. */
export async function applyProfile(id: string, origin: Origin = "user"): Promise<StepResult[] | null> {
  const prefs = screenPrefs.get();
  const profile = prefs.profiles.find((p) => p.id === id);
  if (!profile) return null;
  const screens = screensState.get().screens;
  const skipped: StepResult[] = [];
  const steps = plan(profile, screens, permissions(prefs), skipped);
  for (const st of steps) holdByHand(st.screen, st.setting, st.value);
  const results = [...await runSteps(steps, "profile"), ...skipped];
  profileSetGroup(results);
  const gone = absent(profile, screens);
  screensState.set((s) => ({ ...s, report: { profile: id, name: profile.name, results, absent: gone, at: Date.now() } }));
  // The island counts the screens present; one not connected keeps its values in the profile (the panel says so apart).
  const { failed, total } = outcome(results, gone);
  if (origin !== "user") osd(profileOsd(profile.name, failed.length, total, t));
  return results;
}

/** Tries again only what failed in the last profile applied. */
export async function retryProfile(): Promise<void> {
  const report = screensState.get().report;
  if (!report) return;
  const again = await runSteps(retryable(outcome(report.results, report.absent).failed), "profile");
  const results = report.results.map((r) => again.find((a) => a.screen === r.screen && a.setting === r.setting) ?? r);
  screensState.set((s) => ({ ...s, report: { ...report, results, at: Date.now() } }));
}

// ---------- Targets, shortcuts, wheel ----------

async function resolve(target: Target): Promise<string[] | "group"> {
  if (target === "group") return "group";
  const screens = screensState.get().screens;
  if (target.startsWith("screen:")) return screens.some((s) => s.id === target.slice(7)) ? [target.slice(7)] : [];
  if (target === "pointer") {
    const name = await display.cursorMonitor().catch(() => null);
    const under = screens.find((s) => s.name === name);
    if (under) return [under.id];
  }
  const primary = screens.find((s) => s.primary) ?? screens[0];
  return primary ? [primary.id] : [];
}

async function known(id: string): Promise<number | null> {
  const v = levelOf(id, "brightness");
  if (v !== null) return v;
  return screensApi.get(id, "brightness").then(
    (read) => {
      setReading(id, "brightness", { value: read, error: null, origin: "read", at: Date.now() });
      return read;
    },
    () => null,
  );
}

/** Moves a target's brightness by `delta` points; the island shows the level confirmed. */
export async function nudgeTarget(target: Target, delta: number, origin: Origin) {
  const to = await resolve(target);
  if (to === "group") {
    const ids = groupIds();
    await Promise.all(ids.map(known));
    const n = nudge(screenPrefs.get().mode, screenPrefs.get().group, delta, currentLevels(ids), ids);
    saveGroup(n.group);
    const done = await Promise.all(
      Object.entries(n.targets).map(([id, v]) => {
        holdByHand(id, "brightness", v);
        return writeLevel(id, "brightness", v, origin).then(
          (value) => ({ id, value }),
          (e) => ({ id, error: screenError(e) }),
        );
      }),
    );
    const first = done.find((d) => "value" in d);
    const failed = done.find((d) => "error" in d);
    if (failed && "error" in failed) osd(errorOsd(nameOf(failed.id), failed.error, t));
    else if (first && "value" in first) osd(levelOsd(t("Verknüpfte Bildschirme"), "brightness", first.value, t));
    return;
  }
  for (const id of to) {
    const cur = await known(id);
    if (cur === null) {
      osd(errorOsd(nameOf(id), "unsupported", t));
      continue;
    }
    const value = Math.min(100, Math.max(0, cur + delta));
    await setLevel(id, "brightness", value, origin).then(
      (v) => osd(levelOsd(linkOn() && groupIds().includes(id) ? t("Verknüpfte Bildschirme") : nameOf(id), "brightness", v, t)),
      (e) => e !== "superseded" && osd(errorOsd(nameOf(id), screenError(e), t)),
    );
  }
}

/** Asks the user in the panel before an input or a power mode a shortcut or a script asked for. */
function confirmFirst(screen: string, setting: "input" | "power", value: number): Promise<boolean> {
  screensState.get().pending?.resolve(false);
  openPanel();
  return new Promise((resolve) => screensState.set((s) => ({ ...s, pending: { screen, setting, value, resolve: (ok) => (screensState.set((x) => ({ ...x, pending: null })), resolve(ok)) } })));
}

async function runShortcut(action: string) {
  const sc = screenPrefs.get().shortcuts.find((s) => s.id === action);
  if (!sc) return;
  if (sc.action === "open") return openPanel();
  if (sc.action === "up" || sc.action === "down") return nudgeTarget(sc.target, sc.action === "up" ? KEY_STEP : -KEY_STEP, "shortcut");
  if (sc.action === "profile" && sc.profile) return void applyProfile(sc.profile, "shortcut");
  if (sc.action === "input" && sc.input) {
    const to = await resolve(sc.target === "group" ? "primary" : sc.target);
    if (to === "group" || !to[0]) return;
    const id = to[0];
    const refused = refusal(id, "input");
    if (refused) return osd(errorOsd(nameOf(id), refused, t));
    if (await confirmFirst(id, "input", sc.input)) await setChoice(id, "input", sc.input, true, "shortcut").catch((e) => osd(errorOsd(nameOf(id), screenError(e), t)));
  }
}

export function openPanel() {
  if (isNative) void settingsWindow.notchOpen("screens");
  else navigate("screens");
}

function osd(alert: Parameters<typeof showStatusAlert>[0]) {
  showStatusAlert(alert, screenPrefs.get().osd && settings.get().closed.statusAlerts.brightness);
}

// ---------- Rules ----------

let foreground: { exe: string; name: string } | null = null;

/** A profile's values for the screens present that may take them, `only` limiting them to some screens. */
function valuesOf(id: string, only?: (s: Screen) => boolean): Record<string, ProfileScreen> | null {
  const prefs = screenPrefs.get();
  const profile = prefs.profiles.find((p) => p.id === id);
  if (!profile) return null;
  const screens = screensState.get().screens.filter((s) => !only || only(s));
  const out: Record<string, ProfileScreen> = {};
  for (const st of plan(profile, screens, permissions(prefs))) (out[st.screen] ??= {})[st.setting] = st.value;
  return out;
}

function currentClaims(now: number): Claim[] {
  const prefs = screenPrefs.get();
  const a = prefs.automation;
  if (a.paused || !prefs.enabled) return [];
  const out: Claim[] = [];
  const app = foreground && a.apps.find((r) => r.on && r.exe === foreground!.exe.toLowerCase());
  if (app) {
    const values = valuesOf(app.profile, app.target === "window" ? (s) => s.name === foreground!.name : undefined);
    if (values) out.push({ source: "app", rule: `app:${app.id}:${app.target === "window" ? foreground!.name : ""}`, profile: app.profile, values });
  }
  const due = dueAt(now, a.moments, a.place);
  if (due) {
    const to = valuesOf(due.profile);
    const from = due.fade && valuesOf(due.fade.from);
    if (to) {
      // While fading, the levels go part way from the previous profile's; the colour changes at the end.
      if (from && due.fade)
        for (const [id, v] of Object.entries(to))
          for (const s of LEVEL_SETTINGS) if (v[s] !== undefined && from[id]?.[s] !== undefined) v[s] = blend(from[id][s]!, v[s]!, due.fade.progress);
      out.push({ source: "schedule", rule: `schedule:${due.moment}`, profile: due.profile, values: to });
    }
  }
  const themed = systemDark.get() ? a.theme.dark : a.theme.light;
  const themeValues = themed && valuesOf(themed);
  if (themeValues) out.push({ source: "theme", rule: `theme:${systemDark.get() ? "dark" : "light"}`, profile: themed, values: themeValues });
  const startValues = prefs.startup && valuesOf(prefs.startup);
  if (startValues) out.push({ source: "startup", rule: "startup", profile: prefs.startup, values: startValues });
  return out;
}

let ruleTimer = 0;

/** Works out what the rules want now and writes only what changed; then waits for the next moment, a fade step or 30 s. */
function evaluate() {
  window.clearTimeout(ruleTimer);
  const prefs = screenPrefs.get();
  if (!prefs.enabled || !screensState.get().listed) return;
  const now = Date.now();
  claims = currentClaims(now);
  const { decisions, holds: kept } = decide(claims, holds, now);
  holds = kept;
  // The rule in charge, by the highest priority among the decisions.
  const top = [...decisions.values()].filter((d) => d.source !== "manual").sort((a, b) => ["app", "schedule", "theme", "startup"].indexOf(a.source) - ["app", "schedule", "theme", "startup"].indexOf(b.source))[0];
  const rule = top ? { source: top.source as Source, profile: top.profile ?? "" } : null;
  const ruleKey = rule ? `${rule.source}:${rule.profile}` : "";
  screensState.set((s) => (JSON.stringify(s.rule) === JSON.stringify(rule) ? s : { ...s, rule }));
  const todo = writes(decisions, (key) => {
    const [id, setting] = splitKey(key);
    return levelOf(id, setting as Setting);
  }, asked);
  const steps: (Step & { source: Source })[] = todo.map(({ key, value }) => {
    const [screen, setting] = splitKey(key);
    asked.set(key, value);
    return { screen, setting: setting as ProfileSetting, value, source: decisions.get(key)!.source };
  });
  if (steps.length)
    void runSteps(steps, steps[0].source).then((results) => {
      profileSetGroup(results);
      if (ruleKey !== lastRule && rule) {
        const name = prefs.profiles.find((p) => p.id === rule.profile)?.name ?? "";
        if (name) osd(profileOsd(name, results.filter((r) => r.error).length, results.length, t));
      }
      lastRule = ruleKey;
    });
  else lastRule = ruleKey;
  const due = dueAt(now, prefs.automation.moments, prefs.automation.place);
  const wait = Math.min(30_000, nextCheck(now, prefs.automation.moments, prefs.automation.place, due) - now);
  ruleTimer = window.setTimeout(evaluate, Math.max(1000, wait));
}

let appTimer = 0;
let seen: { exe: string; name: string; since: number } | null = null;

/** The app in front, read every 2 s while an app rule is on and the rules run; a change counts once it settled. */
function watchApps() {
  window.clearInterval(appTimer);
  const a = screenPrefs.get().automation;
  if (!screenPrefs.get().enabled || a.paused || !a.apps.some((r) => r.on)) {
    if (foreground) {
      foreground = null;
      evaluate();
    }
    return;
  }
  appTimer = window.setInterval(async () => {
    const ctx = await screensApi.context();
    if (!ctx || OWN_EXE.test(ctx.exe.split(/[\\/]/).pop() ?? "")) return;
    const exe = (ctx.exe.split(/[\\/]/).pop() ?? "").toLowerCase();
    const now = Date.now();
    if (!seen || seen.exe !== exe || seen.name !== ctx.name) seen = { exe, name: ctx.name, since: now };
    if (now - seen.since < APP_SETTLE_MS) return;
    if (foreground?.exe === exe && foreground.name === ctx.name) return;
    foreground = { exe, name: ctx.name };
    evaluate();
  }, APP_POLL_MS);
}

// ---------- Outside changes and the command line ----------

/** A brightness changed outside the panel: the monitor's buttons, the laptop's keys, Windows, or crest's slider (brightness_set). */
function outside(e: ScreenLevel, user: boolean) {
  const now = Date.now();
  if (echo.spend(e.id, e.value, now)) {
    setReading(e.id, "brightness", { value: e.value, error: null, origin: "group", at: now });
    return;
  }
  setReading(e.id, "brightness", { value: e.value, error: null, origin: user ? "user" : "outside", at: now });
  holdByHand(e.id, "brightness", e.value);
  follow(e.id, e.value);
}

function cli(req: CliRequest) {
  void answer(
    req,
    {
      profiles: () => screenPrefs.get().profiles.map((p) => ({ id: p.id, name: p.name })),
      apply: (id) => applyProfile(id, "cli"),
      set: async (id, setting, value, confirm) => {
        if (setting === "brightness" || setting === "contrast" || setting === "volume") return setLevel(id, setting, value, "cli");
        if (setting === "rotation") {
          if (!confirm) throw "denied";
          openPanel();
          await rotate(id, value);
          return value;
        }
        // From a script every discrete setting needs --confirm (holmlet-display), the colour preset too.
        if (!confirm) throw "denied";
        return setChoice(id, setting, value, confirm, "cli");
      },
    },
    screenError,
  ).then((a) => screensApi.reply(a.request, a.result, a.error).catch(() => {}));
}

// ---------- Start ----------

let started = false;

/** Holmlet's own shortcuts and its tools', which a screen shortcut never takes. */
function takenKeys(): string[] {
  const h = usableHotkeys();
  return [...HOTKEY_KINDS.map((k) => h[k]).filter(Boolean), ...activeToolHotkeys().map(([, keys]) => keys), ...takenByLauncher()];
}

/** In the notch window, once: from here the module follows its settings. */
export function startScreens() {
  if (started || !screensAvailable) return;
  started = true;
  let sentConfig = "";
  let sentKeys = "";
  let sentRules = "";
  let wasOn = false;
  const sync = () => {
    const prefs = screenPrefs.get();
    const config = JSON.stringify(configOf(prefs, prefs.enabled && prefs.wheel.on));
    if (config !== sentConfig) {
      sentConfig = config;
      void screensApi.configure(JSON.parse(config)).catch(() => {});
    }
    const keys = prefs.enabled ? shortcutKeys(prefs.shortcuts, takenKeys(), () => true) : {};
    if (JSON.stringify(keys) !== sentKeys) {
      sentKeys = JSON.stringify(keys);
      // Windows may refuse a combination another program holds: the settings say which, every window reads it.
      void screensApi.shortcuts(keys).then(
        () => keysError.set(null),
        (e) => keysError.set(typeof e === "string" && e ? e : "failed"),
      );
    }
    if (prefs.enabled && !wasOn) void relist().then(evaluate);
    wasOn = prefs.enabled;
    // The rules again only when what they read changed (crest's settings change often: a drag, a size).
    const rules = JSON.stringify([prefs.enabled, prefs.automation, prefs.profiles, prefs.startup, prefs.screens]);
    if (rules === sentRules) return;
    sentRules = rules;
    watchApps();
    evaluate();
  };
  screenPrefs.subscribe(sync);
  settings.subscribe(sync);
  systemDark.subscribe(evaluate);
  onScreens({
    topology: () => {
      if (!screenPrefs.get().enabled) return;
      asked.clear();
      void relist().then(evaluate);
    },
    changed: (e) => setReading(e.id, e.setting, { value: e.value, error: null, origin: screensState.get().values[e.id]?.[e.setting]?.origin ?? "read", at: Date.now() }),
    external: (e) => screenPrefs.get().enabled && outside(e, false),
    manual: (e) => screenPrefs.get().enabled && outside(e, true),
    shortcut: (action) => void runShortcut(action),
    wheel: (notches) => screenPrefs.get().wheel.on && void nudgeTarget(screenPrefs.get().wheel.target, Math.round(notches) * settings.get().display.brightnessStep, "wheel"),
    cli,
  });
  sync();
}
