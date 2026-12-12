// Settings → Resources in Holmlet, in place of crest's page (src/features/settings/ResourcesSettings.tsx): the same switches,
// with measured figures instead of estimates. The app's memory as Task Manager counts it, process by process; and what each
// feature costs on this PC, from the meter's counts of the app's threads and processes (measure.ts). Read every 2 s, only
// while the page is open.

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { isNative, noWinApis } from "../../platform/native";
import { settings, updateSettings, type Settings } from "../../settings/store";
import { Group, Row, Switch } from "../../ui/controls";
import type { RowSymbol } from "../../ui/materialNames";
import type { ClosedSettings } from "../../notch/row/parts";
import { pomeloOffered } from "../../features/pomelo/store";
import { setTaskbar } from "../../features/taskbar/store";
import { useTaskbarShown } from "../../features/taskbar/TaskbarSettings";
import { GlassFps } from "../../features/themes/ThemeSettings";
import { FEATURE_IDS, SOURCES, type FeatureId } from "./features";
import { byCost, costs, formatMb, formatPercent, formatRate, keep, now, type Cost, type ProcessKind, type ResourcesReading, type Source } from "./measure";

/** How often the figures are read, only while this page is open. */
const EVERY_MS = 2000;

/** The readings of the last 10 s, newest last; empty outside the app. */
function useReadings(): ResourcesReading[] {
  const [history, setHistory] = useState<ResourcesReading[]>([]);
  useEffect(() => {
    if (!isNative || noWinApis) return;
    let alive = true;
    const read = () =>
      void invoke<ResourcesReading>("holmlet_resources").then(
        (r) => alive && setHistory((h) => keep(h, r)),
        () => {},
      );
    read();
    const id = window.setInterval(read, EVERY_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);
  return history;
}

export function ResourcesSettings() {
  const history = useReadings();
  const before = history.length > 1 ? history[0] : undefined;
  const after = history.at(-1);
  return (
    <>
      <Now before={before} after={after} />
      <Costs before={before} after={after} />
    </>
  );
}

const DASH = "–";

const NONE: Cost = { cpuPercent: 0, wakeupsPerSecond: 0, memoryMb: 0 };

const KIND_LABELS: Record<ProcessKind, string> = {
  app: "Hauptprozess",
  guard: "Wächterprozesse",
  browser: "WebView2-Hauptprozess",
  renderer: "WebView2-Seiten",
  gpu: "WebView2-Grafik",
  network: "WebView2-Netzwerk",
  storage: "WebView2-Speicherdienst",
  webview: "WebView2, weitere",
  pomelo: "Pomelo-Rad",
};

const Value = ({ children }: { children: string }) => <span className="tabular text-body text-label">{children}</span>;

/** The app now, as Task Manager shows it, its memory process by process. */
function Now({ before, after }: { before?: ResourcesReading; after?: ResourcesReading }) {
  const n = after && now(before, after);
  return (
    <Group title={t("Jetzt")} id="settings-resources">
      <Row icon="memory" label={t("Arbeitsspeicher")} hint={t("Privater Arbeitsspeicher aller Prozesse, wie im Task-Manager")}>
        <Value>{n ? formatMb(n.memoryMb) : DASH}</Value>
      </Row>
      {n?.groups.map((g) => (
        <Row key={g.kind} label={g.count > 1 ? `${t(KIND_LABELS[g.kind])} (${g.count})` : t(KIND_LABELS[g.kind])}>
          <Value>{formatMb(g.memoryMb)}</Value>
        </Row>
      ))}
      <Row icon="developer_board" label={t("CPU")} hint={t("Anteil an allen Prozessorkernen")}>
        <Value>{n?.cpuPercent != null ? formatPercent(n.cpuPercent) : DASH}</Value>
      </Row>
      <Row icon="graphic_eq" label={t("GPU")} hint={t("Die am stärksten genutzte Einheit der Grafikkarte, wie im Task-Manager")}>
        <Value>{n ? formatPercent(n.gpuPercent) : DASH}</Value>
      </Row>
      <Row
        icon="layers"
        label={t("Grafikspeicher")}
        hint={n && t("Auf der Grafikkarte {dedicated}, geteilt mit dem Arbeitsspeicher {shared}", { dedicated: formatMb(n.dedicatedMb), shared: formatMb(n.sharedMb) })}
      >
        <Value>{n ? formatMb(n.dedicatedMb + n.sharedMb) : DASH}</Value>
      </Row>
    </Group>
  );
}

interface Feature {
  label: string;
  icon: RowSymbol;
  on: (s: Settings) => boolean;
  set: (v: boolean) => void;
}

const setAlert = (key: keyof ClosedSettings["statusAlerts"]) => (v: boolean) =>
  updateSettings((cur) => ({ closed: { ...cur.closed, statusAlerts: { ...cur.closed.statusAlerts, [key]: v } } }));

/** Each measured feature's row: label, icon and the same switch as on its own page. */
const FEATURES: Record<FeatureId, Feature> = {
  bar: { label: "Crest-Taskleiste", icon: "dock_to_bottom", on: (s) => s.taskbar.enabled, set: (enabled) => setTaskbar({ enabled }) },
  genie: {
    label: "Fensteranimation",
    icon: "auto_awesome",
    on: (s) => s.taskbar.windowAnimation === "genie",
    set: (v) => setTaskbar({ windowAnimation: v ? "genie" : "off" }),
  },
  pomelo: { label: "Pomelo-Rad", icon: "data_usage", on: (s) => s.pomelo.wheel, set: (wheel) => updateSettings((cur) => ({ pomelo: { ...cur.pomelo, wheel } })) },
  brightness: { label: "Helligkeit", icon: "brightness_5", on: (s) => s.closed.statusAlerts.brightness, set: setAlert("brightness") },
  locks: { label: "Feststell- und Num-Taste", icon: "keyboard_capslock", on: (s) => s.closed.statusAlerts.lock, set: setAlert("lock") },
  focus: { label: "Nicht stören", icon: "do_not_disturb_on", on: (s) => s.closed.statusAlerts.focus, set: setAlert("focus") },
  hideOsd: { label: "Windows-Anzeige ausblenden", icon: "layers_clear", on: (s) => s.closed.statusAlerts.hideOsd, set: setAlert("hideOsd") },
  equalizer: {
    label: "Equalizer",
    icon: "graphic_eq",
    on: (s) => s.closed.parts.equalizer,
    set: (equalizer) => updateSettings((cur) => ({ closed: { ...cur.closed, parts: { ...cur.closed.parts, equalizer } } })),
  },
};

/** The status alerts' rows carry their group's name, as their own labels are short ("Brightness"). */
const ALERTS = new Set<FeatureId>(["brightness", "locks", "focus", "hideOsd"]);

const labelOf = (id: FeatureId) => (ALERTS.has(id) ? `${t("Statusmeldungen")} › ${t(FEATURES[id].label)}` : t(FEATURES[id].label));

function costText(c: Cost, withMemory: boolean): string {
  const values = { cpu: formatPercent(c.cpuPercent), wakeups: formatRate(c.wakeupsPerSecond) };
  return withMemory
    ? t("{memory}, {cpu} eines Prozessorkerns, {wakeups}-mal pro Sekunde geweckt", { memory: formatMb(c.memoryMb), ...values })
    : t("{cpu} eines Prozessorkerns, {wakeups}-mal pro Sekunde geweckt", values);
}

/** What each feature costs, ranked once by what it cost at the first measure so the rows stay put under the pointer. */
function Costs({ before, after }: { before?: ResourcesReading; after?: ResourcesReading }) {
  const s = settings.use();
  const barOffered = useTaskbarShown();
  const offered = FEATURE_IDS.filter((id) => (barOffered || (id !== "bar" && id !== "genie")) && (pomeloOffered || id !== "pomelo"));
  // A feature switched off shows Off: what its threads still do (a wait that checks it was not switched on again) counts with
  // the notch.
  const active: Record<string, Source> = Object.fromEntries(FEATURE_IDS.filter((id) => FEATURES[id].on(s)).map((id) => [id, SOURCES[id]]));
  const c = before && after ? costs(before, after, active) : undefined;
  const costOf = (id: FeatureId): Cost => c?.features[id] ?? NONE;
  const order = useRef<FeatureId[] | null>(null);
  if (c && !order.current) order.current = byCost(FEATURE_IDS, costOf);
  const rows = (order.current ?? FEATURE_IDS).filter((id) => offered.includes(id));
  const measuring = t("Wird gemessen …");
  const hintOf = (id: FeatureId) => {
    if (!FEATURES[id].on(s)) return t("Aus");
    if (!c) return measuring;
    const cost = costOf(id);
    return costText(cost, cost.memoryMb > 0);
  };
  const glassNote = t("In WebView2 und der Grafikkarte enthalten, oben gemessen");
  return (
    <Group title={t("Was am meisten kostet")}>
      {rows.map((id) => (
        <Row key={id} icon={FEATURES[id].icon} label={labelOf(id)} hint={hintOf(id)}>
          <Switch label={labelOf(id)} checked={FEATURES[id].on(s)} onChange={FEATURES[id].set} />
        </Row>
      ))}
      <Row icon="widgets" label={t("Notch und Grundfunktionen")} hint={c ? costText(c.notch, true) : measuring} />
      <Row icon="web_asset" label={t("WebView2, alle Fenster")} hint={c ? costText(c.webview, true) : measuring} />
      {barOffered && (
        <Row icon="blur_on" label={t("Glas der Taskleiste")} hint={glassNote}>
          <Switch label={t("Glas der Taskleiste")} checked={s.taskbar.glass} onChange={(glass) => setTaskbar({ glass })} />
        </Row>
      )}
      <Row icon="blur_linear" label={t("Glas der geschlossenen Notch und Kapsel")} hint={glassNote}>
        <Switch
          label={t("Glas der geschlossenen Notch und Kapsel")}
          checked={s.themes.glassLive}
          onChange={(glassLive) => updateSettings((cur) => ({ themes: { ...cur.themes, glassLive } }))}
        />
      </Row>
      <GlassFps note={glassNote} />
      <Row
        icon="info"
        label={
          <span className="whitespace-normal text-caption text-label-3">
            {t("Gemessen auf diesem PC in den letzten 10 Sekunden, solange diese Seite offen ist. Was eine Funktion in ihren Fenstern zeichnet, zählt bei WebView2.")}
          </span>
        }
      />
    </Group>
  );
}
