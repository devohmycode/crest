// The bar's Brightness widget: the brightness of the bar's screen (crest draws widgets on the primary bar only, so the primary screen's),
// read once as the face first shows and then followed through screen://changed, which reaches every window: never on a timer. A click
// opens the Screens panel, where the favourite profiles come first.

import { useEffect } from "react";
import { Sun, SunDim } from "../../ui/iconset";
import { createStore } from "../../lib/store";
import { measureTabular } from "../../notch/row/measure";
import { isNative, settingsWindow } from "../../platform/native";
import { navigate } from "../../notch/nav";
import { t } from "../../i18n";
import type { Body, WidgetContext } from "../../features/taskbar/window/Widget";
import { onScreens, screensApi, screensAvailable } from "./bridge";
import { screenPrefs } from "./store";

const level = createStore<number | null>(null);
let started = false;

function follow() {
  if (started) return;
  started = true;
  let id: string | null = null;
  const read = () =>
    void screensApi.list().then((list) => {
      const mine = list.find((s) => s.primary) ?? list[0];
      id = mine?.id ?? null;
      if (id) void screensApi.get(id, "brightness").then(level.set, () => level.set(null));
      else level.set(null);
    }, () => {});
  read();
  onScreens({ changed: (e) => e.id === id && e.setting === "brightness" && level.set(e.value) });
  // A change of monitors reaches the notch only; the bar reads again when the module comes back on.
  screenPrefs.subscribe(() => screenPrefs.get().enabled && read());
}

const ICON = 16, GAP = 4;

function BrightnessFace({ sample }: { sample: boolean }) {
  const live = level.use();
  useEffect(() => {
    if (!sample) follow();
  }, [sample]);
  const v = sample ? 65 : live;
  const Icon = v !== null && v < 50 ? SunDim : Sun;
  return (
    <span role="img" aria-label={v === null ? t("Helligkeit") : t("Helligkeit {p} %", { p: v })} className="flex shrink-0 items-center whitespace-nowrap text-label">
      <Icon size={ICON} weight="fill" className="shrink-0" />
      <span className="tabular text-footnote font-medium" style={{ marginInlineStart: GAP, width: measureTabular("100") }}>
        {v === null ? "–" : v}
      </span>
    </span>
  );
}

/** The widget's face; null while the module is off, so the bar shows the dimmed icon. */
export function screensPart(ctx: WidgetContext): Body | null {
  if (!screensAvailable || !screenPrefs.get().enabled) return null;
  return { node: <BrightnessFace sample={!!ctx.sample} />, width: ICON + GAP + measureTabular("100"), tip: t("Bildschirme einzeln einstellen") };
}

/** A click on the widget. */
export function openScreensPanel() {
  if (isNative) void settingsWindow.notchOpen("screens");
  else navigate("screens");
}
