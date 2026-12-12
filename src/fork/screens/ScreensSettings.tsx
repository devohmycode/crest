// Settings → Screens: the module on or off, each monitor's own choices (its name, its card, the permissions, the values it offers and
// their labels, the way back to its first colour preset, a reset), the models left out, then the profiles, the rules and the shortcuts
// (ProfileSettings.tsx). Works in the settings window, which lists the screens itself.

import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { t } from "../../i18n";
import { isNative, settingsWindow } from "../../platform/native";
import { navigate } from "../../notch/nav";
import { Button, Group, Row, Select, Switch, TextField } from "../../ui/controls";
import { onScreens, screensApi, screensAvailable } from "./bridge";
import { DELAYS, ownOf, resetOwn, type ScreenOwn } from "./prefs";
import { relist, screenName, screenPrefs, screensState, updateOwn, updatePrefs } from "./store";
import { choiceName } from "./vcp";
import { errorText } from "./osd";
import { AutomationSettings, ProfileSettings, ShortcutSettings } from "./ProfileSettings";
import { restoreColor } from "./controller";
import { CHOICE_SETTINGS, screenError, type ChoiceSetting, type Screen } from "./types";

export function ScreensSettings() {
  const prefs = screenPrefs.use();
  const state = screensState.use();
  useEffect(() => {
    if (!screensAvailable || !prefs.enabled) return;
    void relist();
    if (isNative && getCurrentWindow().label === "settings") {
      return onScreens({ topology: () => void relist() });
    }
  }, [prefs.enabled]);
  if (!screensAvailable) return null;
  return (
    <>
      <Group title={t("Bildschirme")} id="settings-screens">
        <Row icon="desktop_windows" label={t("Bildschirmeinstellungen")} hint={t("Jeden Monitor einzeln einstellen, mit Profilen und Automatiken, ohne PowerToys. Aus: die Helligkeit funktioniert wie bisher.")}>
          <Switch label={t("Bildschirmeinstellungen")} checked={prefs.enabled} onChange={(enabled) => updatePrefs((p) => ({ ...p, enabled }))} />
        </Row>
        {prefs.enabled && (
          <>
            <Row icon="update" label={t("Nach einer Änderung neu erkennen")} hint={t("So lange wartet Holmlet nach dem Anschließen eines Monitors oder dem Aufwachen, bevor es die Bildschirme neu liest")}>
              <Select
                value={String(prefs.delayMs)}
                options={DELAYS.map((ms) => ({ value: String(ms), label: t("{n} s", { n: ms / 1000 }) }))}
                onChange={(v) => updatePrefs((p) => ({ ...p, delayMs: Number(v) }))}
              />
            </Row>
            <Row icon="desktop_windows" label={t("Bildschirme")} hint={state.listed ? t("{n} erkannt", { n: state.screens.length }) : t("Wird gelesen …")}>
              <span className="flex gap-1.5">
                <Button onClick={() => void screensApi.identify().catch(() => {})}>{t("Identifizieren")}</Button>
                <Button onClick={() => void relist()}>{t("Aktualisieren")}</Button>
                <Button onClick={() => (isNative ? void settingsWindow.notchOpen("screens") : navigate("screens"))}>{t("Panel öffnen")}</Button>
              </span>
            </Row>
          </>
        )}
      </Group>
      {prefs.enabled && (
        <>
          {state.screens.map((s, i) => (
            <ScreenGroup key={s.id} screen={s} index={i} />
          ))}
          <ExcludedModels />
          <ProfileSettings />
          <AutomationSettings />
          <ShortcutSettings />
        </>
      )}
    </>
  );
}

const PERMISSIONS: { key: ChoiceSetting; label: string; hint: string }[] = [
  { key: "color", label: "Farbvoreinstellungen erlauben", hint: "Die Farbtemperatur des Monitors (VCP 0x14). Der erste Wert wird für den Weg zurück gemerkt." },
  { key: "input", label: "Eingänge erlauben", hint: "Zu einem anderen Eingang wechseln (VCP 0x60). Das Bild kann verschwinden; zurück geht es über die Tasten des Monitors." },
  { key: "power", label: "Energiemodus erlauben", hint: "Den Monitor in Bereitschaft schalten (VCP 0xD6). Wecken kann seine Ein-/Aus-Taste nötig machen." },
];

function ScreenGroup({ screen, index }: { screen: Screen; index: number }) {
  const prefs = screenPrefs.use();
  const state = screensState.use();
  const own = ownOf(prefs, screen.id);
  const name = screenName(screen, prefs, index);
  const set = (patch: Partial<ScreenOwn>) => updateOwn(screen.id, patch);
  const choices = state.choices[screen.id];
  const errors = Object.entries(state.values[screen.id] ?? {}).filter(([, r]) => r?.error && r.error !== "superseded");
  return (
    <Group title={`${index + 1} · ${name}`} id={`settings-screen-${index}`}>
      <Row label={t("Name")} hint={`${screen.model}${screen.internal ? ` · ${t("Eingebaut")}` : ""}${screen.primary ? ` · ${t("Hauptbildschirm")}` : ""}`}>
        <TextField value={own.alias} placeholder={screen.model} width="w-44" onChange={(alias) => set({ alias: alias.slice(0, 40) })} />
      </Row>
      <Row label={t("Im Panel zeigen")} hint={t("Ausgeblendet bekommt der Monitor weiter alle Befehle")}>
        <Switch label={t("Im Panel zeigen")} checked={!own.hidden} onChange={(v) => set({ hidden: !v })} />
      </Row>
      <Row label={t("Von allen Anfragen ausschließen")} hint={t("Keine DDC/CI-Anfrage mehr, auch nicht für die Helligkeit; für einen Monitor, der schlecht reagiert")}>
        <Switch label={t("Von allen Anfragen ausschließen")} checked={own.exclude} onChange={(exclude) => set({ exclude })} />
      </Row>
      {!own.exclude && (
        <Row label={t("Mit den anderen verknüpfen")} hint={t("Aus: einzeln einstellbar, bewegt die Gruppe nie und folgt ihr nicht")}>
          <Switch label={t("Mit den anderen verknüpfen")} checked={!own.outOfGroup} onChange={(v) => set({ outOfGroup: !v })} />
        </Row>
      )}
      {screen.ambiguous && (
        <Row label={t("Zuordnung")} hint={own.associated ? t("Bestätigt: Profile und Rückstellungen gelten für diesen Monitor") : t("Zwei Ausgänge könnten dieser Monitor sein: nichts wird übernommen, bis du ihn zuordnest.")}>
          <Button onClick={() => set({ associated: !own.associated })}>{own.associated ? t("Zuordnung aufheben") : t("Diesem Monitor zuordnen")}</Button>
        </Row>
      )}
      {screen.interrupted && !own.exclude && (
        <Row label={t("Gesperrt")} hint={t("Eine Analyse wurde unterbrochen (Absturz oder Neustart). Bis zur Freigabe bekommt der Monitor keine Anfrage.")}>
          <Button onClick={() => void screensApi.clearBlock(screen.id).then(() => relist())}>{t("Freigeben")}</Button>
        </Row>
      )}
      {!screen.internal &&
        !own.exclude &&
        PERMISSIONS.map((p) => (
          <Row key={p.key} label={t(p.label)} hint={t(p.hint)}>
            <Switch label={t(p.label)} checked={own[p.key]} onChange={(v) => set({ [p.key]: v })} />
          </Row>
        ))}
      {!screen.internal && !own.exclude && (own.color || own.input || own.power) && <Capabilities screen={screen} />}
      {choices && (own.color || own.input) && <Labels screen={screen} />}
      {own.input && choices?.input?.length ? (
        <Row label={t("Eingänge im Panel")} hint={t("Als Knöpfe auf der Karte, statt der Liste")}>
          <span className="flex flex-wrap justify-end gap-1">
            {choices.input.map((v) => {
              const on = own.quickInputs.includes(v);
              return (
                <button
                  key={v}
                  aria-pressed={on}
                  onClick={() => set({ quickInputs: on ? own.quickInputs.filter((x) => x !== v) : [...own.quickInputs, v] })}
                  className={`pressable rounded-full px-2 py-0.5 text-caption ${on ? "bg-primary text-on-primary" : "bg-fill-2 text-label"}`}
                >
                  {choiceName("input", v, { global: prefs.labels, own: own.labels }, t)}
                </button>
              );
            })}
          </span>
        </Row>
      ) : null}
      {own.initialColor !== null && <RestoreColor screen={screen} initial={own.initialColor} />}
      {errors.length > 0 && (
        <Row label={t("Letzte Fehler")} hint={errors.map(([s, r]) => `${t(SETTING_LABELS[s] ?? s)}: ${t(errorText(r!.error!))}`).join(" · ")} />
      )}
      <Row label={t("Zurücksetzen")} hint={t("Name, Karte, Erlaubnisse und Bezeichnungen dieses Monitors; seine Werte in Profilen bleiben")}>
        <span className="flex gap-1.5">
          {screen.model && !prefs.excludedModels.includes(screen.model) && (
            <Button onClick={() => updatePrefs((p) => ({ ...p, excludedModels: [...p.excludedModels, screen.model] }))}>{t("Modell ausschließen")}</Button>
          )}
          <Button onClick={() => updatePrefs((p) => resetOwn(p, screen.id))}>{t("Zurücksetzen")}</Button>
        </span>
      </Row>
    </Group>
  );
}

const SETTING_LABELS: Record<string, string> = { brightness: "Helligkeit", contrast: "Kontrast", volume: "Lautsprecher des Monitors", color: "Farbvoreinstellung", input: "Eingang", power: "Energiemodus", rotation: "Drehung" };

/** Reading what the monitor offers: only on request, after a warning, never at start. */
function Capabilities({ screen }: { screen: Screen }) {
  const state = screensState.use();
  const [step, setStep] = useState<"idle" | "warn" | "busy">("idle");
  const [error, setError] = useState<string | null>(null);
  const choices = state.choices[screen.id];
  useEffect(() => {
    if (choices) return;
    void screensApi.choices(screen.id).then(
      (c) => screensState.set((s) => ({ ...s, choices: { ...s.choices, [screen.id]: c } })),
      () => {},
    );
  }, [screen.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const known = CHOICE_SETTINGS.filter((s) => choices?.[s]?.length).map((s) => `${t(SETTING_LABELS[s])}: ${choices![s]!.map((v) => choiceName(s, v, { global: {}, own: {} }, t)).join(", ")}`);
  return (
    <>
      <Row label={t("Fähigkeiten ermitteln")} hint={known.length ? known.join(" · ") : t("Noch nicht ermittelt: Farben, Eingänge und Energiemodus zeigen erst danach ihre Werte")}>
        {step === "idle" && <Button onClick={() => setStep("warn")}>{known.length ? t("Erneut ermitteln") : t("Ermitteln")}</Button>}
      </Row>
      {step !== "idle" && (
        <div className="flex flex-col gap-2 px-3 py-2 text-caption text-label-2">
          <span>
            {t("Selten bringt das Lesen der Fähigkeiten einen Treiber oder Windows zum Absturz (laut Microsoft). Holmlet liest nur diesen Monitor und merkt sich eine unterbrochene Analyse, um sie nicht von selbst zu wiederholen.")}
          </span>
          {error && <span className="text-orange">{error}</span>}
          <span className="flex gap-1.5">
            <Button
              primary
              disabled={step === "busy"}
              onClick={() => {
                setStep("busy");
                setError(null);
                void screensApi.probe(screen.id).then(
                  (c) => {
                    screensState.set((s) => ({ ...s, choices: { ...s.choices, [screen.id]: c } }));
                    setStep("idle");
                  },
                  (e) => {
                    setError(t(errorText(screenError(e))));
                    setStep("warn");
                  },
                );
              }}
            >
              {step === "busy" ? t("Wird gelesen …") : t("Trotzdem ermitteln")}
            </Button>
            <Button disabled={step === "busy"} onClick={() => setStep("idle")}>{t("Abbrechen")}</Button>
          </span>
        </div>
      )}
    </>
  );
}

/** The user's names for the colour presets and inputs this monitor offers; "for every screen" writes the global label. */
function Labels({ screen }: { screen: Screen }) {
  const prefs = screenPrefs.use();
  const own = ownOf(prefs, screen.id);
  const choices = screensState.use().choices[screen.id] ?? {};
  const rows = (["color", "input"] as const).filter((s) => own[s]).flatMap((s) => (choices[s] ?? []).map((v) => ({ s, v })));
  if (!rows.length) return null;
  const setLabel = (s: ChoiceSetting, v: number, text: string) =>
    updateOwn(screen.id, { labels: { ...own.labels, [s]: { ...own.labels[s], [String(v)]: text } } });
  return (
    <Row label={t("Bezeichnungen")} hint={t("Eigene Namen für Farbvoreinstellungen und Eingänge; leer zeigt den üblichen Namen")}>
      <span className="flex flex-col items-end gap-1">
        {rows.map(({ s, v }) => (
          <span key={`${s}${v}`} className="flex items-center gap-1.5 text-caption text-label-3">
            {choiceName(s, v, { global: {}, own: {} }, t)}
            <TextField value={own.labels[s]?.[String(v)] ?? ""} placeholder={prefs.labels[s]?.[String(v)] ?? ""} width="w-32" onChange={(text) => setLabel(s, v, text)} />
          </span>
        ))}
      </span>
    </Row>
  );
}

function RestoreColor({ screen, initial }: { screen: Screen; initial: number }) {
  const prefs = screenPrefs.use();
  const own = ownOf(prefs, screen.id);
  const [result, setResult] = useState<string | null>(null);
  return (
    <Row label={t("Erste Farbvoreinstellung")} hint={result ?? choiceName("color", initial, { global: prefs.labels, own: own.labels }, t)}>
      <Button
        onClick={async () => {
          setResult(t("Wird gelesen …"));
          setResult((await restoreColor(screen.id).catch(() => false)) ? t("Wiederhergestellt und geprüft") : t("Nicht bestätigt"));
        }}
      >
        {t("Wiederherstellen")}
      </Button>
    </Row>
  );
}

function ExcludedModels() {
  const prefs = screenPrefs.use();
  if (!prefs.excludedModels.length) return null;
  return (
    <Group title={t("Ausgeschlossene Modelle")}>
      {prefs.excludedModels.map((m) => (
        <Row key={m} label={m} hint={t("Kein Monitor dieses Modells bekommt eine DDC/CI-Anfrage")}>
          <Button onClick={() => updatePrefs((p) => ({ ...p, excludedModels: p.excludedModels.filter((x) => x !== m) }))}>{t("Entfernen")}</Button>
        </Row>
      ))}
    </Group>
  );
}
