// Settings → Screens, second half: the profiles (made, captured from the screens, edited value by value, ordered, copied, deleted), the
// rules that apply them (the time of day, Windows' mode, an app in front, the start), the shortcuts and the tray's wheel.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Copy, Plus, Star, Trash, X } from "../../ui/iconset";
import { t } from "../../i18n";
import { isMac } from "../../platform/native";
import { windowShell, type RunningApp } from "../../platform/services";
import { settings } from "../../settings/store";
import { pauseHotkeys } from "../../features/window/store";
import { keycaps, record } from "../../features/window/hotkeys";
import { Button, Group, Row, Select, Switch, TextField } from "../../ui/controls";
import { HOLD_CHOICES, ownOf, withoutProfile, type AppRule } from "./prefs";
import { MAX_PROFILES, PROFILE_SETTINGS, capture, createProfile, duplicate, move, profileId, setValue, type Profile, type ProfileSetting } from "./profiles";
import type { Moment } from "./schedule";
import { clashes, MAX_SHORTCUTS, type ScreenShortcut, type ShortcutAction, type Target } from "./shortcuts";
import { screensApi } from "./bridge";
import { keysError, screenName, screenPrefs, screensState, updatePrefs } from "./store";
import { activeToolHotkeys, takenByLauncher, usableHotkeys } from "../../features/window/store";
import { HOTKEY_KINDS } from "../../features/window/hotkeys";
import { choiceName } from "./vcp";

const VALUE_NAMES: Record<ProfileSetting, string> = { brightness: "Helligkeit", contrast: "Kontrast", volume: "Lautsprecher des Monitors", color: "Farbvoreinstellung" };

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button aria-label={label} title={label} disabled={disabled} onClick={onClick} className="pressable flex size-7 items-center justify-center rounded-full text-label-2 hover:bg-fill-2 hover:text-label disabled:opacity-30">
      {children}
    </button>
  );
}

/** A level 0..100 typed in, or blank: not in the profile. */
function NumberBox({ label, value, onChange, max = 100 }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; max?: number }) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  useEffect(() => setText(value === undefined ? "" : String(value)), [value]);
  return (
    <input
      aria-label={label}
      inputMode="numeric"
      value={text}
      placeholder="–"
      onChange={(e) => setText(e.target.value.replace(/[^\d]/g, "").slice(0, 3))}
      onBlur={() => onChange(text === "" ? undefined : Math.min(max, Number(text)))}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      className="tabular h-7 w-12 rounded-[8px] bg-fill-2 px-1.5 text-center text-caption text-label outline-none focus-visible:ring-1 focus-visible:ring-label-3"
    />
  );
}

// ---------- Profiles ----------

export function ProfileSettings() {
  const prefs = screenPrefs.use();
  const [name, setName] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const add = () => {
    if (!name.trim() || prefs.profiles.length >= MAX_PROFILES) return;
    const p = createProfile(prefs.profiles, name);
    updatePrefs((cur) => ({ ...cur, profiles: [...cur.profiles, p] }));
    setName("");
    setOpen(p.id);
  };
  return (
    <Group title={t("Profile")} id="settings-screen-profiles">
      {prefs.profiles.map((p, i) => (
        <ProfileRow key={p.id} profile={p} first={i === 0} last={i === prefs.profiles.length - 1} open={open === p.id} onToggle={() => setOpen(open === p.id ? null : p.id)} />
      ))}
      <Row label={t("Neues Profil")} hint={t("Zum Beispiel Büro, Spiel oder Nacht; danach die Werte der Bildschirme übernehmen")}>
        <span className="flex gap-1.5">
          <TextField value={name} placeholder={t("Name")} width="w-36" onChange={setName} onSubmit={add} />
          <Button icon={Plus} disabled={!name.trim() || prefs.profiles.length >= MAX_PROFILES} onClick={add}>{t("Hinzufügen")}</Button>
        </span>
      </Row>
    </Group>
  );
}

function ProfileRow({ profile, first, last, open, onToggle }: { profile: Profile; first: boolean; last: boolean; open: boolean; onToggle: () => void }) {
  const set = (f: (p: Profile) => Profile) => updatePrefs((cur) => ({ ...cur, profiles: cur.profiles.map((p) => (p.id === profile.id ? f(p) : p)) }));
  const count = Object.keys(profile.screens).length;
  return (
    <>
      <Row label={profile.name || t("Ohne Namen")} hint={count ? t("{n} Bildschirm(e)", { n: count }) : t("Noch keine Werte")}>
        <span className="flex items-center gap-0.5">
          <IconButton label={profile.favorite ? t("Kein Favorit") : t("Favorit")} onClick={() => set((p) => ({ ...p, favorite: !p.favorite }))}>
            <Star size={13} weight={profile.favorite ? "fill" : "bold"} className={profile.favorite ? "text-yellow" : ""} />
          </IconButton>
          <IconButton label={t("Nach oben")} disabled={first} onClick={() => updatePrefs((cur) => ({ ...cur, profiles: move(cur.profiles, profile.id, -1) }))}>
            <ArrowUp size={13} weight="bold" />
          </IconButton>
          <IconButton label={t("Nach unten")} disabled={last} onClick={() => updatePrefs((cur) => ({ ...cur, profiles: move(cur.profiles, profile.id, 1) }))}>
            <ArrowDown size={13} weight="bold" />
          </IconButton>
          <IconButton label={t("Duplizieren")} onClick={() => updatePrefs((cur) => ({ ...cur, profiles: duplicate(cur.profiles, profile.id, (n) => t("{n} (Kopie)", { n })) }))}>
            <Copy size={13} weight="bold" />
          </IconButton>
          <IconButton label={t("Löschen")} onClick={() => updatePrefs((cur) => withoutProfile(cur, profile.id))}>
            <Trash size={13} weight="bold" />
          </IconButton>
          <Button onClick={onToggle}>{open ? t("Fertig") : t("Bearbeiten")}</Button>
        </span>
      </Row>
      {open && <ProfileEditor profile={profile} set={set} />}
    </>
  );
}

/** The profile's values screen by screen: present screens and those it keeps for a monitor not connected now. */
function ProfileEditor({ profile, set }: { profile: Profile; set: (f: (p: Profile) => Profile) => void }) {
  const prefs = screenPrefs.use();
  const state = screensState.use();
  const ids = [...new Set([...state.screens.map((s) => s.id), ...Object.keys(profile.screens)])];
  const [chosen, setChosen] = useState<ProfileSetting[]>(["brightness"]);
  const [busy, setBusy] = useState(false);
  const takeNow = async () => {
    setBusy(true);
    const present = state.screens.filter((s) => !ownOf(prefs, s.id).exclude && !s.blocked);
    const readings: Record<string, Partial<Record<ProfileSetting, number>>> = {};
    for (const s of present)
      for (const setting of chosen) {
        if (setting === "color" && !ownOf(prefs, s.id).color) continue;
        const v = await screensApi.get(s.id, setting).catch(() => undefined);
        if (v !== undefined) (readings[s.id] ??= {})[setting] = v;
      }
    set((p) => capture(p, readings, { screens: present.map((s) => s.id), settings: chosen }));
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-2 px-3 pt-1 pb-3">
      <TextField value={profile.name} placeholder={t("Name")} width="w-48" onChange={(name) => set((p) => ({ ...p, name: name.slice(0, 40) }))} />
      <div className="flex flex-wrap items-center gap-1.5 text-caption text-label-3">
        {t("Übernehmen:")}
        {PROFILE_SETTINGS.map((s) => {
          const on = chosen.includes(s);
          return (
            <button key={s} aria-pressed={on} onClick={() => setChosen(on ? chosen.filter((x) => x !== s) : [...chosen, s])} className={`pressable rounded-full px-2 py-0.5 ${on ? "bg-primary text-on-primary" : "bg-fill-2 text-label"}`}>
              {t(VALUE_NAMES[s])}
            </button>
          );
        })}
        <Button disabled={busy || !chosen.length || !state.screens.length} onClick={() => void takeNow()}>{busy ? t("Wird gelesen …") : t("Aktuelle Werte übernehmen")}</Button>
      </div>
      <table className="text-caption">
        <thead>
          <tr className="text-label-3">
            <th className="py-1 text-start font-normal">{t("Bildschirm")}</th>
            {PROFILE_SETTINGS.map((s) => (
              <th key={s} className="px-1 font-normal">{t(VALUE_NAMES[s])}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ids.map((id) => {
            const at = state.screens.findIndex((s) => s.id === id);
            const name = at >= 0 ? screenName(state.screens[at], prefs, at) : `${t("Nicht angeschlossen")} · ${id.slice(0, 18)}`;
            const own = ownOf(prefs, id);
            const values = profile.screens[id] ?? {};
            const colors = state.choices[id]?.color;
            return (
              <tr key={id}>
                <td className="max-w-40 truncate py-0.5 pe-2 text-label">{name}</td>
                {(["brightness", "contrast", "volume"] as const).map((s) => (
                  <td key={s} className="px-1 text-center">
                    <NumberBox label={`${name} · ${t(VALUE_NAMES[s])}`} value={values[s]} onChange={(v) => set((p) => setValue(p, id, s, v))} />
                  </td>
                ))}
                <td className="px-1 text-center">
                  {own.color && colors?.length ? (
                    <Select
                      value={values.color !== undefined ? String(values.color) : ""}
                      options={[{ value: "", label: "–" }, ...colors.map((v) => ({ value: String(v), label: choiceName("color", v, { global: prefs.labels, own: own.labels }, t) }))]}
                      onChange={(v) => set((p) => setValue(p, id, "color", v === "" ? undefined : Number(v)))}
                    />
                  ) : (
                    <span className="text-label-4">{values.color !== undefined ? choiceName("color", values.color, { global: prefs.labels, own: own.labels }, t) : "–"}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------- Rules ----------

const profileOptions = (profiles: Profile[], none: string) => [{ value: "", label: none }, ...profiles.map((p) => ({ value: p.id, label: p.name || t("Ohne Namen") }))];
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export function AutomationSettings() {
  const prefs = screenPrefs.use();
  const a = prefs.automation;
  const weather = settings.use().weather;
  const setA = (patch: Partial<typeof a>) => updatePrefs((p) => ({ ...p, automation: { ...p.automation, ...patch } }));
  if (!prefs.profiles.length) return null;
  const options = profileOptions(prefs.profiles, t("Keines"));
  const setMoment = (id: string, patch: Partial<Moment>) => setA({ moments: a.moments.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  return (
    <Group title={t("Automatiken")} id="settings-screen-rules">
      <Row icon="do_not_disturb_on" label={t("Automatiken pausieren")} hint={t("Keine Regel schreibt mehr, bis du sie fortsetzt")}>
        <Switch label={t("Automatiken pausieren")} checked={a.paused} onChange={(paused) => setA({ paused })} />
      </Row>
      <Row icon="tune" label={t("Eigene Änderungen halten")} hint={t("So lange übergeht keine Regel einen Wert, den du von Hand gestellt hast")}>
        <Select
          value={String(a.holdMin)}
          options={HOLD_CHOICES.map((m) => ({ value: String(m), label: m === 0 ? t("Bis eine andere Regel greift") : m < 60 ? t("{n} Min.", { n: m }) : t("{n} Std.", { n: m / 60 }) }))}
          onChange={(v) => setA({ holdMin: Number(v) })}
        />
      </Row>
      <Row icon="power_settings_new" label={t("Beim Start")} hint={t("Ändert nie den Eingang, die Drehung oder den Energiemodus")}>
        <Select value={prefs.startup} options={profileOptions(prefs.profiles, t("Nichts wiederherstellen"))} onChange={(startup) => updatePrefs((p) => ({ ...p, startup }))} />
      </Row>
      <Row icon="dark_mode" label={t("Mit dem Windows-Modus")} hint={t("Ein Profil für den hellen, eines für den dunklen Modus")}>
        <span className="flex gap-1.5">
          <Select value={a.theme.light} options={[{ value: "", label: `${t("Hell")}: –` }, ...prefs.profiles.map((p) => ({ value: p.id, label: `${t("Hell")}: ${p.name}` }))]} onChange={(light) => setA({ theme: { ...a.theme, light } })} />
          <Select value={a.theme.dark} options={[{ value: "", label: `${t("Dunkel")}: –` }, ...prefs.profiles.map((p) => ({ value: p.id, label: `${t("Dunkel")}: ${p.name}` }))]} onChange={(dark) => setA({ theme: { ...a.theme, dark } })} />
        </span>
      </Row>
      <Row icon="schedule" label={t("Nach Tageszeit")} hint={a.place ? t("Sonnenstand für {p}, auf diesem PC berechnet", { p: a.place.name || `${a.place.lat.toFixed(2)}, ${a.place.lon.toFixed(2)}` }) : t("Für Sonnenauf- und -untergang braucht Holmlet einen Ort")}>
        <span className="flex gap-1.5">
          {weather && <Button onClick={() => setA({ place: { lat: weather.lat, lon: weather.lon, name: weather.name } })}>{t("Ort des Wetters nehmen")}</Button>}
          <Button
            icon={Plus}
            disabled={a.moments.length >= 24}
            onClick={() => setA({ moments: [...a.moments, { id: profileId(a.moments.map((m) => m.id)), at: { kind: "time", minutes: 8 * 60 }, profile: prefs.profiles[0].id, fadeMin: 0, on: true }] })}
          >
            {t("Zeitpunkt")}
          </Button>
        </span>
      </Row>
      {a.moments.map((m) => (
        <div key={m.id} className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 text-caption">
          <Switch label={t("Zeitpunkt an")} checked={m.on} onChange={(on) => setMoment(m.id, { on })} />
          <Select
            value={m.at.kind}
            options={[
              { value: "time", label: t("Um") },
              { value: "sunrise", label: t("Sonnenaufgang") },
              { value: "sunset", label: t("Sonnenuntergang") },
            ]}
            onChange={(kind) => setMoment(m.id, { at: kind === "time" ? { kind, minutes: m.at.kind === "time" ? m.at.minutes : 8 * 60 } : { kind, offset: m.at.kind === "time" ? 0 : m.at.offset } })}
          />
          {m.at.kind === "time" ? (
            <input
              type="time"
              aria-label={t("Uhrzeit")}
              value={hhmm(m.at.minutes)}
              onChange={(e) => {
                const [h, mi] = e.target.value.split(":").map(Number);
                if (Number.isFinite(h) && Number.isFinite(mi)) setMoment(m.id, { at: { kind: "time", minutes: h * 60 + mi } });
              }}
              className="tabular h-7 rounded-[8px] bg-fill-2 px-1.5 text-label outline-none"
            />
          ) : (
            <Select
              value={String(m.at.offset)}
              options={[-60, -30, -15, 0, 15, 30, 60].map((o) => ({ value: String(o), label: o === 0 ? t("genau") : t("{n} Min.", { n: o > 0 ? `+${o}` : o }) }))}
              onChange={(v) => setMoment(m.id, { at: { kind: m.at.kind as "sunrise" | "sunset", offset: Number(v) } })}
            />
          )}
          <Select value={m.profile} options={options.slice(1)} onChange={(profile) => setMoment(m.id, { profile })} />
          <Select
            value={String(m.fadeMin)}
            options={[0, 5, 15, 30, 60].map((f) => ({ value: String(f), label: f === 0 ? t("Sofort") : t("Übergang {n} Min.", { n: f }) }))}
            onChange={(v) => setMoment(m.id, { fadeMin: Number(v) })}
          />
          <IconButton label={t("Entfernen")} onClick={() => setA({ moments: a.moments.filter((x) => x.id !== m.id) })}>
            <X size={12} weight="bold" />
          </IconButton>
        </div>
      ))}
      <AppRules />
    </Group>
  );
}

function AppRules() {
  const prefs = screenPrefs.use();
  const a = prefs.automation;
  const [running, setRunning] = useState<RunningApp[]>([]);
  const [exe, setExe] = useState("");
  useEffect(() => void windowShell.apps().then(setRunning, () => setRunning([])), []);
  const setApps = (apps: AppRule[]) => updatePrefs((p) => ({ ...p, automation: { ...p.automation, apps } }));
  const exeOf = (path: string) => (path.split(/[\\/]/).pop() ?? "").toLowerCase();
  const add = (name: string) => {
    const e = name.trim().toLowerCase();
    if (!e || a.apps.length >= 24) return;
    setApps([...a.apps, { id: profileId(a.apps.map((r) => r.id)), exe: e.endsWith(".exe") ? e : `${e}.exe`, profile: prefs.profiles[0].id, target: "all", on: true }]);
    setExe("");
  };
  const suggestions = [...new Set(running.map((r) => exeOf(r.path)).filter((e) => e && !a.apps.some((x) => x.exe === e)))].sort();
  return (
    <>
      <Row icon="apps" label={t("Mit einer App im Vordergrund")} hint={t("Solange sie vorne ist; das Öffnen der Insel zählt nicht als Wechsel")}>
        <span className="flex gap-1.5">
          {suggestions.length > 0 && <Select value="" options={[{ value: "", label: t("Offene App …") }, ...suggestions.map((s) => ({ value: s, label: s }))]} onChange={(v) => v && add(v)} />}
          <TextField value={exe} placeholder="game.exe" width="w-28" onChange={setExe} onSubmit={() => add(exe)} />
        </span>
      </Row>
      {a.apps.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-1.5 px-3 py-1.5 text-caption">
          <Switch label={t("Regel an")} checked={r.on} onChange={(on) => setApps(a.apps.map((x) => (x.id === r.id ? { ...x, on } : x)))} />
          <span className="min-w-24 truncate font-medium text-label">{r.exe}</span>
          <Select value={r.profile} options={prefs.profiles.map((p) => ({ value: p.id, label: p.name || t("Ohne Namen") }))} onChange={(profile) => setApps(a.apps.map((x) => (x.id === r.id ? { ...x, profile } : x)))} />
          <Select
            value={r.target}
            options={[
              { value: "all", label: t("Alle Bildschirme") },
              { value: "window", label: t("Nur der Bildschirm ihres Fensters") },
            ]}
            onChange={(target) => setApps(a.apps.map((x) => (x.id === r.id ? { ...x, target } : x)))}
          />
          <IconButton label={t("Entfernen")} onClick={() => setApps(a.apps.filter((x) => x.id !== r.id))}>
            <X size={12} weight="bold" />
          </IconButton>
        </div>
      ))}
    </>
  );
}

// ---------- Shortcuts and the wheel ----------

const ACTION_NAMES: Record<ShortcutAction, string> = { open: "Panel öffnen", up: "Heller", down: "Dunkler", profile: "Profil anwenden", input: "Eingang wählen" };

function targetOptions(): { value: Target; label: string }[] {
  const prefs = screenPrefs.get();
  const screens = screensState.get().screens;
  return [
    { value: "pointer", label: t("Bildschirm unter dem Zeiger") },
    { value: "primary", label: t("Hauptbildschirm") },
    { value: "group", label: t("Verknüpfte Bildschirme") },
    ...screens.map((s, i): { value: Target; label: string } => ({ value: `screen:${s.id}`, label: screenName(s, prefs, i) })),
  ];
}

export function ShortcutSettings() {
  const prefs = screenPrefs.use();
  screensState.use();
  const taken = [...HOTKEY_KINDS.map((k) => usableHotkeys()[k]).filter(Boolean), ...activeToolHotkeys().map(([, k]) => k), ...takenByLauncher()];
  const clash = clashes(prefs.shortcuts, taken);
  const setList = (shortcuts: ScreenShortcut[]) => updatePrefs((p) => ({ ...p, shortcuts }));
  const patch = (id: string, change: Partial<ScreenShortcut>) => setList(prefs.shortcuts.map((s) => (s.id === id ? { ...s, ...change } : s)));
  const refused = keysError.use();
  return (
    <Group title={t("Tastenkürzel und Mausrad")} id="settings-screen-keys">
      {refused && prefs.shortcuts.some((s) => s.keys) && (
        <div role="alert" className="px-3 py-1.5 text-caption text-orange">
          {t("Windows hat ein Tastenkürzel der Bildschirme abgelehnt: {e}", { e: refused })}
        </div>
      )}
      {prefs.shortcuts.map((s) => (
        <div key={s.id} className="flex flex-col gap-1 px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5 text-caption">
            <Select
              value={s.action}
              options={(Object.keys(ACTION_NAMES) as ShortcutAction[]).map((a) => ({ value: a, label: t(ACTION_NAMES[a]) }))}
              onChange={(action) => patch(s.id, { action, profile: action === "profile" ? (prefs.profiles[0]?.id ?? "") : undefined, input: action === "input" ? 17 : undefined })}
            />
            {s.action === "profile" && <Select value={s.profile ?? ""} options={prefs.profiles.map((p) => ({ value: p.id, label: p.name || t("Ohne Namen") }))} onChange={(profile) => patch(s.id, { profile })} />}
            {s.action === "input" && (
              <Select value={String(s.input ?? 17)} options={[15, 16, 17, 18, 27, 3, 1].map((v) => ({ value: String(v), label: choiceName("input", v, { global: prefs.labels, own: {} }, t) }))} onChange={(v) => patch(s.id, { input: Number(v) })} />
            )}
            {s.action !== "open" && s.action !== "profile" && <Select value={s.target} options={targetOptions().filter((o) => s.action !== "input" || o.value !== "group")} onChange={(target) => patch(s.id, { target })} />}
            <KeyBox name={t(ACTION_NAMES[s.action])} value={s.keys} onChange={(keys) => patch(s.id, { keys })} />
            <IconButton label={t("Entfernen")} onClick={() => setList(prefs.shortcuts.filter((x) => x.id !== s.id))}>
              <Trash size={12} weight="bold" />
            </IconButton>
          </div>
          {clash.has(s.id) && <span className="text-[11px] text-orange">{t("Diese Tasten sind schon vergeben; die frühere Belegung bleibt, diese wird nicht registriert.")}</span>}
          {s.action === "input" && <span className="text-[11px] text-label-3">{t("Vor dem Wechsel fragt Holmlet nach, und nur wo Eingänge erlaubt sind.")}</span>}
        </div>
      ))}
      <Row icon="keyboard" label={t("Tastenkürzel hinzufügen")} hint={t("Panel öffnen, Helligkeit ändern, ein Profil oder einen Eingang wählen")}>
        <Button
          icon={Plus}
          disabled={prefs.shortcuts.length >= MAX_SHORTCUTS}
          onClick={() => setList([...prefs.shortcuts, { id: profileId(prefs.shortcuts.map((s) => s.id)), keys: "", action: "up", target: "pointer" }])}
        >
          {t("Hinzufügen")}
        </Button>
      </Row>
      <Row icon="mouse" label={t("Mausrad über dem Holmlet-Symbol")} hint={t("Im Infobereich ändert eine Raste die Helligkeit um den Schritt des Helligkeitsreglers; die Lautstärke der Taskleiste bleibt")}>
        <span className="flex items-center gap-1.5">
          {prefs.wheel.on && <Select value={prefs.wheel.target} options={targetOptions()} onChange={(target) => updatePrefs((p) => ({ ...p, wheel: { ...p.wheel, target } }))} />}
          <Switch label={t("Mausrad über dem Holmlet-Symbol")} checked={prefs.wheel.on} onChange={(on) => updatePrefs((p) => ({ ...p, wheel: { ...p.wheel, on } }))} />
        </span>
      </Row>
      <Row icon="brightness_5" label={t("In der Insel anzeigen")} hint={t("Was Tastenkürzel, Mausrad, Profile und Skripte ändern, mit dem Namen des Bildschirms")}>
        <Switch label={t("In der Insel anzeigen")} checked={prefs.osd} onChange={(osd) => updatePrefs((p) => ({ ...p, osd }))} />
      </Row>
    </Group>
  );
}

/** Records a combination, as Settings → Window does: Esc stops, Backspace clears. */
function KeyBox({ name, value, onChange }: { name: string; value: string; onChange: (keys: string) => void }) {
  const [recording, setRecording] = useState(false);
  const box = useRef<HTMLButtonElement>(null);
  const stop = () => {
    setRecording(false);
    pauseHotkeys(false);
  };
  useEffect(() => () => pauseHotkeys(false), []);
  const caps = keycaps(value);
  return (
    <button
      ref={box}
      dir="ltr"
      aria-label={t("Tastenkürzel für „{name}“ aufnehmen", { name })}
      onClick={() => {
        setRecording(true);
        pauseHotkeys(true);
        box.current?.focus();
      }}
      onBlur={() => recording && stop()}
      onKeyDown={(e) => {
        if (!recording) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") return stop();
        if (!e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (e.code === "Backspace" || e.code === "Delete")) {
          onChange("");
          return stop();
        }
        const r = record("open", e.nativeEvent, !isMac);
        if (!r || "error" in r) return;
        onChange(r.text);
        stop();
      }}
      className={`pressable flex h-7 min-w-24 items-center justify-center gap-1 rounded-[8px] px-2 text-caption outline-none focus-visible:ring-1 focus-visible:ring-label-3 ${recording ? "bg-secondary-container text-on-secondary-container ring-1 ring-label-3" : "bg-fill-2 text-label-2"}`}
    >
      {recording ? t("Kombination drücken …") : caps.length ? caps.map((k, i) => <kbd key={i} className="rounded-[5px] bg-fill-2 px-1.5 py-0.5 font-sans text-caption material:rounded-[8px] material:bg-fill-3 material:border-b-2 material:border-separator material:font-semibold">{k}</kbd>) : <span className="text-label-3">{t("Nicht gesetzt")}</span>}
    </button>
  );
}
