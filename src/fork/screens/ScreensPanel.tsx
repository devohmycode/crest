// The Screens panel in the island: one card per monitor with its brightness, and once unfolded its contrast, speakers, colour preset,
// input, power mode and rotation where allowed; the group, the profiles and the rule in charge above. It reads each screen once as it
// opens (and a card's other settings once unfolded), never on a timer: changes reach it through screen://changed.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowCounterClockwise, ArrowsClockwise, CaretDown, Check, Eye, GearSix, Monitor, Pause, Play, Star, Warning, X } from "../../ui/iconset";
import { HeaderActions, HeaderButton } from "../../notch/header";
import { navigate } from "../../notch/nav";
import { Button, Empty, Segmented, Select, Slider, Switch } from "../../ui/controls";
import { settings, updateSettings } from "../../settings/store";
import { t } from "../../i18n";
import { screensApi, screensAvailable } from "./bridge";
import { applyProfile, groupLevel, keepRotation, refusal, relinkGroup, retryProfile, rotate, setChoice, setGroupLevel, setLevel } from "./controller";
import { errorText } from "./osd";
import { ownOf } from "./prefs";
import { outcome, retryable } from "./profiles";
import { loadChoices, readOnce, relist, screenName, screenPrefs, screensState, updateOwn, updatePrefs, type Reading } from "./store";
import { choiceName, powersOff } from "./vcp";
import type { ChoiceSetting, LevelSetting, Screen } from "./types";

const SOURCE_NAMES = { app: "App im Vordergrund", schedule: "Zeitplan", theme: "Windows-Modus", startup: "Startprofil" } as const;

export function ScreensPanel() {
  const state = screensState.use();
  const prefs = screenPrefs.use();
  const link = settings.use().display.brightnessAll;
  const [open, setOpen] = useState<string | null>(null);

  // The cards read their own levels, including after a reconnect or an exclusion change.
  useEffect(() => {
    const state = screensState.get();
    if (screensAvailable && prefs.enabled && !state.listed && !state.listing) void relist();
  }, [prefs.enabled]);

  if (!screensAvailable) return <Empty icon={Monitor} title={t("Bildschirme lassen sich hier nicht einstellen")} text={t("Diese Einstellungen gibt es nur unter Windows.")} />;
  if (!prefs.enabled)
    return (
      <Empty
        icon={Monitor}
        title={t("Bildschirmeinstellungen sind aus")}
        text={t("Die Helligkeit funktioniert wie bisher.")}
        action={<Button primary onClick={() => updatePrefs((p) => ({ ...p, enabled: true }))}>{t("Einschalten")}</Button>}
      />
    );

  const shown = state.screens.filter((s) => !ownOf(prefs, s.id).hidden);
  const hiddenCount = state.screens.length - shown.length;
  return (
    <div className="flex h-full flex-col gap-2 overflow-y-auto px-4 pt-1 pb-3 [scrollbar-width:thin]">
      <HeaderActions>
        <HeaderButton label={t("Bildschirme identifizieren")} onClick={() => void screensApi.identify().catch(() => {})}>
          <Eye size={14} weight="bold" />
        </HeaderButton>
        <HeaderButton label={t("Bildschirme neu erkennen")} disabled={state.listing} onClick={() => void relist()}>
          <ArrowsClockwise size={14} weight="bold" />
        </HeaderButton>
        <HeaderButton label={t("Bildschirmeinstellungen")} onClick={() => navigate("settings", "screens")}>
          <GearSix size={14} weight="bold" />
        </HeaderButton>
      </HeaderActions>
      {state.screens.length > 1 && <LinkBar link={link} />}
      <RuleLine />
      <Profiles />
      <Report />
      {state.listed && !state.screens.length && <Empty icon={Monitor} title={t("Kein Bildschirm erkannt")} text={t("Auf externen Monitoren muss DDC/CI im Menü des Monitors an sein.")} />}
      <div className="grid gap-2 @[560px]:grid-cols-2">
        {shown.map((s) => (
          <ScreenCard key={s.id} screen={s} index={state.screens.indexOf(s)} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)} />
        ))}
      </div>
      {hiddenCount > 0 && (
        <button className="pressable self-start text-caption text-label-3 hover:text-label" onClick={() => navigate("settings", "screens")}>
          {t("{n} ausgeblendet · in den Einstellungen zeigen", { n: hiddenCount })}
        </button>
      )}
      <Dialogs />
    </div>
  );
}

/** Linking on and off, the way the group moves, and the way back to one group after a profile set the screens apart. */
function LinkBar({ link }: { link: boolean }) {
  const prefs = screenPrefs.use();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[12px] bg-fill-1 px-3 py-2 material:rounded-[16px]">
      <label className="flex items-center gap-2 text-footnote text-label">
        <Switch
          label={t("Bildschirme verknüpfen")}
          checked={link}
          onChange={(on) => {
            if (on) relinkGroup();
            updateSettings((cur) => ({ display: { ...cur.display, brightnessAll: on } }));
          }}
        />
        {t("Bildschirme verknüpfen")}
      </label>
      {link && (
        <Segmented
          id="screens-mode"
          size="sm"
          label={t("Verknüpfung")}
          value={prefs.mode}
          onChange={(mode) => {
            updatePrefs((p) => ({ ...p, mode }));
            relinkGroup();
          }}
          options={[
            { value: "same", label: t("Gleicher Wert") },
            { value: "offsets", label: t("Abstände halten") },
          ]}
        />
      )}
      {link && prefs.group.loose && (
        <span className="flex items-center gap-2 text-caption text-label-3">
          {t("Ein Profil hat die Bildschirme getrennt eingestellt")}
          <Button onClick={relinkGroup}>{t("Neu verknüpfen")}</Button>
        </span>
      )}
      {link && <GroupSlider />}
    </div>
  );
}

/** The linked screens' own slider, beside each screen's: one drag moves them all, the gaps kept with "Keep the gaps". */
function GroupSlider() {
  screensState.use();
  screenPrefs.use();
  const [drag, setDrag] = useState<number | null>(null);
  const release = useRef(0);
  const level = drag ?? groupLevel();
  if (level === null) return null;
  return (
    <div className="flex w-full items-center gap-2">
      <span className="w-[30%] max-w-32 shrink-0 text-caption leading-tight text-label-2 [overflow-wrap:anywhere]">{t("Verknüpfte Bildschirme")}</span>
      <div className="min-w-0 flex-1" dir="ltr">
        <Slider
          label={`${t("Verknüpfte Bildschirme")} · ${t("Helligkeit")}`}
          value={level}
          min={0}
          max={100}
          valueText={`${level} %`}
          onChange={(v) => {
            setDrag(v);
            window.clearTimeout(release.current);
            setGroupLevel(v);
          }}
          onRelease={() => {
            window.clearTimeout(release.current);
            release.current = window.setTimeout(() => setDrag(null), 900);
          }}
        />
      </div>
      <span className="tabular w-9 shrink-0 text-end text-caption font-semibold text-label-2">{level}</span>
    </div>
  );
}

/** The rule in charge, and the switch that pauses every rule. */
function RuleLine() {
  const rule = screensState.use().rule;
  const prefs = screenPrefs.use();
  const a = prefs.automation;
  const any = a.moments.length > 0 || a.apps.length > 0 || !!a.theme.light || !!a.theme.dark || !!prefs.startup;
  if (!any) return null;
  const name = rule ? prefs.profiles.find((p) => p.id === rule.profile)?.name : null;
  return (
    <div className="flex items-center gap-2 px-1 text-caption text-label-3" aria-live="polite">
      <span className="min-w-0 flex-1 truncate">
        {a.paused ? t("Automatiken pausiert") : name && rule ? t("Aktiv: {p} ({s})", { p: name, s: t(SOURCE_NAMES[rule.source as keyof typeof SOURCE_NAMES] ?? "Manuell") }) : t("Keine Regel aktiv")}
      </span>
      <button
        className="pressable flex items-center gap-1 rounded-full px-2 py-0.5 text-label-2 hover:bg-fill-1 hover:text-label"
        onClick={() => updatePrefs((p) => ({ ...p, automation: { ...p.automation, paused: !p.automation.paused } }))}
      >
        {a.paused ? <Play size={11} weight="fill" /> : <Pause size={11} weight="fill" />}
        {a.paused ? t("Fortsetzen") : t("Automatiken pausieren")}
      </button>
    </div>
  );
}

function Profiles() {
  const prefs = screenPrefs.use();
  const [busy, setBusy] = useState<string | null>(null);
  if (!prefs.profiles.length) return null;
  const list = [...prefs.profiles].sort((a, b) => Number(b.favorite) - Number(a.favorite));
  return (
    <div role="group" aria-label={t("Profile")} className="flex flex-wrap gap-1.5">
      {list.map((p) => (
        <button
          key={p.id}
          disabled={busy !== null}
          onClick={() => {
            setBusy(p.id);
            void applyProfile(p.id).finally(() => setBusy(null));
          }}
          className="pressable flex h-7 items-center gap-1 rounded-full bg-fill-1 px-3 text-footnote text-label hover:bg-fill-2 disabled:opacity-50 material:bg-secondary-container material:text-on-secondary-container"
        >
          {p.favorite && <Star size={11} weight="fill" className="text-yellow" />}
          {p.name || t("Ohne Namen")}
          {busy === p.id && <ArrowsClockwise size={11} className="animate-spin" />}
        </button>
      ))}
    </div>
  );
}

/** The last profile's result: what failed and why, with Try again for what may pass. */
function Report() {
  const state = screensState.use();
  const r = state.report;
  if (!r) return null;
  const { failed, total } = outcome(r.results, r.absent);
  if (!failed.length && !r.absent.length) return null;
  const name = (id: string) => {
    const at = state.screens.findIndex((s) => s.id === id);
    return at >= 0 ? screenName(state.screens[at], screenPrefs.get(), at) : t("Nicht angeschlossen");
  };
  return (
    <div role="status" className="flex flex-col gap-1 rounded-[12px] bg-fill-1 px-3 py-2 text-caption material:rounded-[16px]">
      <span className="flex items-center gap-1.5 font-medium text-label">
        <Warning size={12} weight="fill" className="text-orange" />
        {failed.length ? t("{p}: {f} von {t} nicht angewendet", { p: r.name, f: failed.length, t: total }) : r.name}
      </span>
      {failed.map((f) => (
        <span key={`${f.screen}/${f.setting}`} className="text-label-3">
          {name(f.screen)} · {settingName(f.setting)} · {t(errorText(f.error!))}
        </span>
      ))}
      {r.absent.length > 0 && <span className="text-label-3">{t("{n} Bildschirm(e) nicht angeschlossen: ihre Werte bleiben im Profil", { n: r.absent.length })}</span>}
      <div className="flex gap-1.5 pt-1">
        {retryable(failed).length > 0 && <Button onClick={() => void retryProfile()}>{t("Erneut versuchen")}</Button>}
        <Button onClick={() => screensState.set((s) => ({ ...s, report: null }))}>{t("Schließen")}</Button>
      </div>
    </div>
  );
}

const settingName = (s: string) => t(s === "brightness" ? "Helligkeit" : s === "contrast" ? "Kontrast" : s === "volume" ? "Lautsprecher des Monitors" : s === "color" ? "Farbvoreinstellung" : s === "input" ? "Eingang" : s === "power" ? "Energiemodus" : "Drehung");

function Badge({ children, tone = "plain" }: { children: ReactNode; tone?: "plain" | "warn" }) {
  return <span className={`rounded-full px-1.5 py-px text-[10px] font-medium ${tone === "warn" ? "bg-orange/15 text-orange" : "bg-fill-2 text-label-2"}`}>{children}</span>;
}

function ScreenCard({ screen, index, open, onToggle }: { screen: Screen; index: number; open: boolean; onToggle: () => void }) {
  const prefs = screenPrefs.use();
  const state = screensState.use();
  const own = ownOf(prefs, screen.id);
  const name = screenName(screen, prefs, index);
  const values = state.values[screen.id] ?? {};
  const refused = refusal(screen.id, "brightness");
  const link = settings.use().display.brightnessAll;

  useEffect(() => {
    if (!refused) void readOnce(screen.id, "brightness");
  }, [screen, refused]);

  // Unfolded: the other settings and the discrete choices, once.
  useEffect(() => {
    if (!open || refused) return;
    for (const s of ["contrast", "volume"] as const) void readOnce(screen.id, s);
    if (own.color || own.input || own.power) {
      void loadChoices(screen.id);
      for (const s of ["color", "input", "power"] as const) if (own[s]) void readOnce(screen.id, s);
    }
  }, [screen, open, refused, own.color, own.input, own.power]);

  return (
    <section aria-label={name} className="flex flex-col gap-1.5 rounded-[14px] bg-fill-1 px-3 pt-2 pb-2.5 material:rounded-[20px]">
      <div className="flex items-center gap-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-fill-2 text-caption font-semibold text-label-2" aria-hidden>
          {index + 1}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-footnote font-semibold text-label">{name}</span>
          <span className="flex flex-wrap items-center gap-1">
            {own.alias && <span className="truncate text-[10px] text-label-3">{screen.model}</span>}
            {screen.primary && <Badge>{t("Hauptbildschirm")}</Badge>}
            {screen.internal && <Badge>{t("Eingebaut")}</Badge>}
            {link && own.outOfGroup && <Badge>{t("Nicht verknüpft")}</Badge>}
            {own.exclude && <Badge tone="warn">{t("Ausgeschlossen")}</Badge>}
            {screen.ambiguous && !own.associated && <Badge tone="warn">{t("Zuordnung unklar")}</Badge>}
            {screen.blocked && !own.exclude && <Badge tone="warn">{t("Gesperrt")}</Badge>}
          </span>
        </span>
        {!refused && (
          <button aria-expanded={open} aria-label={open ? t("Weniger") : t("Mehr Einstellungen")} onClick={onToggle} className="pressable flex size-7 items-center justify-center rounded-full text-label-2 hover:bg-fill-2 hover:text-label">
            <CaretDown size={13} weight="bold" className={`transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        )}
      </div>
      {screen.ambiguous && !own.associated && (
        <Notice text={t("Zwei Ausgänge könnten dieser Monitor sein: nichts wird übernommen, bis du ihn zuordnest.")}>
          <Button onClick={() => updateOwn(screen.id, { associated: true })}>{t("Diesem Monitor zuordnen")}</Button>
        </Notice>
      )}
      {screen.interrupted && !own.exclude && (
        <Notice text={t("Eine Analyse wurde unterbrochen (Absturz oder Neustart). Bis zur Freigabe bekommt der Monitor keine Anfrage.")}>
          <Button onClick={() => void screensApi.clearBlock(screen.id).then(() => relist())}>{t("Freigeben")}</Button>
        </Notice>
      )}
      {!refused && <LevelRow screen={screen.id} name={name} setting="brightness" reading={values.brightness} />}
      {open && !refused && (
        <>
          <LevelRow screen={screen.id} name={name} setting="contrast" reading={values.contrast} optional />
          <LevelRow screen={screen.id} name={name} setting="volume" reading={values.volume} optional />
          {(["color", "input", "power"] as const).map((s) => own[s] && <ChoiceRow key={s} screen={screen} name={name} setting={s} reading={values[s]} />)}
          {!own.color && !own.input && !own.power && !screen.internal && (
            <button className="pressable self-start text-start text-caption text-label-2 hover:text-label" onClick={() => navigate("settings", "screens")}>
              {t("Farben, Eingänge und Energiemodus in den Einstellungen erlauben")}
            </button>
          )}
          <RotationRow screen={screen} name={name} />
        </>
      )}
    </section>
  );
}

function Notice({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] bg-orange/10 px-2.5 py-2 text-caption text-label-2">
      <span className="flex gap-1.5">
        <Warning size={12} weight="fill" className="mt-px shrink-0 text-orange" />
        {text}
      </span>
      {children && <div className="flex gap-1.5">{children}</div>}
    </div>
  );
}

const LEVEL_NAMES: Record<LevelSetting, string> = { brightness: "Helligkeit", contrast: "Kontrast", volume: "Lautsprecher des Monitors" };

/** A level slider; while dragged it shows the drag, then the level confirmed (or the error, with the last level known). */
function LevelRow({ screen, name, setting, reading, optional }: { screen: string; name: string; setting: LevelSetting; reading?: Reading; optional?: boolean }) {
  const [drag, setDrag] = useState<number | null>(null);
  const release = useRef(0);
  if (optional && reading?.error === "unsupported") return null;
  if (optional && !reading) return null;
  const value = drag ?? reading?.value ?? null;
  const label = `${name} · ${t(LEVEL_NAMES[setting])}`;
  const error = reading?.error && reading.error !== "superseded" ? reading.error : null;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-2">
        <span className="w-[30%] max-w-32 shrink-0 text-caption leading-tight text-label-2 [overflow-wrap:anywhere]">{t(LEVEL_NAMES[setting])}</span>
        <div className="min-w-0 flex-1" dir="ltr">
          {value === null ? (
            <div className="h-6 rounded-full bg-fill-2" aria-label={label} role="img" />
          ) : (
            <Slider
              label={label}
              value={value}
              min={0}
              max={100}
              valueText={`${value} %`}
              onChange={(v) => {
                setDrag(v);
                window.clearTimeout(release.current);
                void setLevel(screen, setting, v).catch(() => {});
              }}
              onRelease={() => {
                window.clearTimeout(release.current);
                release.current = window.setTimeout(() => setDrag(null), 900);
              }}
            />
          )}
        </div>
        <span className="tabular w-9 shrink-0 text-end text-caption font-semibold text-label-2">{value === null ? "–" : value}</span>
      </div>
      {error && (
        <span role="alert" className="ps-26 text-[11px] text-orange">
          {t(errorText(error))}
          {reading?.value === null ? ` · ${t("Wert unbekannt")}` : ` · ${t("bestätigt: {p} %", { p: reading!.value! })}`}
        </span>
      )}
    </div>
  );
}

/** A colour preset, an input or a power mode: the values the monitor offered, an input and a power mode asked first. */
function ChoiceRow({ screen, name, setting, reading }: { screen: Screen; name: string; setting: ChoiceSetting; reading?: Reading }) {
  const state = screensState.use();
  const prefs = screenPrefs.use();
  const own = ownOf(prefs, screen.id);
  const offered = state.choices[screen.id]?.[setting];
  const labels = { global: prefs.labels, own: own.labels };
  const label = (v: number) => choiceName(setting, v, labels, t);
  const ask = (v: number) => {
    if (setting === "color") return void setChoice(screen.id, "color", v, false).catch(() => {});
    screensState.set((s) => ({
      ...s,
      pending: { screen: screen.id, setting, value: v, resolve: (ok) => (screensState.set((x) => ({ ...x, pending: null })), ok && void setChoice(screen.id, setting, v, true).catch(() => {})) },
    }));
  };
  const title = settingName(setting);
  if (!offered?.length)
    return (
      <div className="flex items-center gap-2 text-caption text-label-3">
        <span className="w-[30%] max-w-32 shrink-0 leading-tight [overflow-wrap:anywhere]">{title}</span>
        {t("Noch nicht ermittelt")}
        <button className="pressable text-label-2 underline-offset-2 hover:underline" onClick={() => navigate("settings", "screens")}>
          {t("In den Einstellungen ermitteln")}
        </button>
      </div>
    );
  const error = reading?.error && reading.error !== "superseded" ? reading.error : null;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-2">
        <span className="w-[30%] max-w-32 shrink-0 text-caption leading-tight text-label-2 [overflow-wrap:anywhere]">{title}</span>
        {setting === "input" && own.quickInputs.length > 0 ? (
          <div role="group" aria-label={`${name} · ${title}`} className="flex flex-wrap gap-1">
            {own.quickInputs.filter((v) => offered.includes(v)).map((v) => (
              <button key={v} aria-pressed={reading?.value === v} onClick={() => ask(v)} className={`pressable rounded-full px-2 py-0.5 text-caption ${reading?.value === v ? "bg-primary text-on-primary" : "bg-fill-2 text-label"}`}>
                {label(v)}
              </button>
            ))}
          </div>
        ) : (
          <Select
            width="min-w-0 flex-1"
            value={reading?.value != null ? String(reading.value) : ""}
            options={[...(reading?.value == null ? [{ value: "", label: t("Unbekannt") }] : []), ...offered.map((v) => ({ value: String(v), label: label(v) }))]}
            onChange={(v) => v && ask(Number(v))}
          />
        )}
      </div>
      {error && (
        <span role="alert" className="ps-26 text-[11px] text-orange">
          {error === "unverified" || error === "disconnected" ? t("Ergebnis prüfen: der Monitor antwortet nicht mehr. Holmlet versucht nichts erneut.") : t(errorText(error))}
        </span>
      )}
    </div>
  );
}

function RotationRow({ screen, name }: { screen: Screen; name: string }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-2">
      <span className="w-[30%] max-w-32 shrink-0 text-caption leading-tight text-label-2 [overflow-wrap:anywhere]">{t("Drehung")}</span>
      <div role="radiogroup" aria-label={`${name} · ${t("Drehung")}`} className="flex flex-wrap gap-1">
        {[0, 90, 180, 270].map((deg) => (
          <button
            key={deg}
            role="radio"
            aria-checked={screen.rotation === deg}
            onClick={() => {
              if (deg === screen.rotation) return;
              setError(null);
              void rotate(screen.id, deg).catch((e) => setError(t(errorText(e))));
            }}
            className={`pressable rounded-full px-2 py-0.5 text-caption tabular ${screen.rotation === deg ? "bg-primary text-on-primary" : "bg-fill-2 text-label"}`}
          >
            {deg}°
          </button>
        ))}
      </div>
      {error && <span className="text-[11px] text-orange">{error}</span>}
    </div>
  );
}

/** The confirmations: an input or a power mode before it is sent, and a rotation to keep before 15 s are up. Esc says no. */
function Dialogs() {
  const state = screensState.use();
  const prefs = screenPrefs.use();
  const p = state.pending;
  const r = state.rotation;
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!r) return;
    const tick = () => setLeft(Math.max(0, Math.ceil((r.until - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [r]);
  useEffect(() => {
    if (!p && !r) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (p) p.resolve(false);
      else void keepRotation(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p, r]);
  if (!p && !r) return null;
  const nameOf = (id: string) => {
    const at = state.screens.findIndex((s) => s.id === id);
    return at >= 0 ? screenName(state.screens[at], prefs, at) : id;
  };
  if (r)
    return (
      <Sheet title={t("Diese Drehung behalten?")} text={t("{n} geht in {s} s zurück, wenn du nichts wählst.", { n: nameOf(r.screen), s: left })}>
        <Button primary icon={Check} onClick={() => void keepRotation(true)}>{t("Behalten")}</Button>
        <Button icon={ArrowCounterClockwise} onClick={() => void keepRotation(false)}>{t("Zurück")}</Button>
      </Sheet>
    );
  const own = ownOf(prefs, p!.screen);
  const value = choiceName(p!.setting, p!.value, { global: prefs.labels, own: own.labels }, t);
  const text =
    p!.setting === "input"
      ? t("Das Bild von {n} kann verschwinden. Zurück geht es über die Tasten des Monitors (Menü Eingang).", { n: nameOf(p!.screen) })
      : powersOff(p!.value)
        ? t("{n} geht aus. Vielleicht weckt ihn nur seine Ein-/Aus-Taste wieder.", { n: nameOf(p!.screen) })
        : t("{n} wechselt den Energiemodus.", { n: nameOf(p!.screen) });
  return (
    <Sheet title={p!.setting === "input" ? t("Zu {v} wechseln?", { v: value }) : t("Energiemodus {v}?", { v: value })} text={text}>
      <Button primary onClick={() => p!.resolve(true)}>{t("Wechseln")}</Button>
      <Button icon={X} onClick={() => p!.resolve(false)}>{t("Abbrechen")}</Button>
    </Sheet>
  );
}

function Sheet({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div className="fixed inset-x-4 bottom-3 z-20 flex flex-col gap-2 rounded-[16px] bg-elevated p-3 shadow-lg ring-1 ring-separator material:rounded-[24px]" role="alertdialog" aria-label={title}>
      <span className="text-footnote font-semibold text-label">{title}</span>
      <span className="text-caption text-label-2">{text}</span>
      <div className="flex gap-1.5">{children}</div>
    </div>
  );
}
