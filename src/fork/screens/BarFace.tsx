// Each mounted bar follows its own screen. Previews never access hardware.
import { useEffect, useState } from "react";
import { Sun, SunDim } from "../../ui/iconset";

import { measureTabular } from "../../notch/row/measure";
import { isNative, settingsWindow } from "../../platform/native";
import { navigate } from "../../notch/nav";
import { t } from "../../i18n";
import type { Body, WidgetContext } from "../../features/taskbar/window/Widget";
import { onScreens, screensApi, screensAvailable } from "./bridge";
import { screenPrefs } from "./store";

const ICON = 16, GAP = 4;

function BrightnessFace({ sample }: { sample: boolean }) {
  const [live, setLive] = useState<number | null>(null);
  const enabled = screenPrefs.use().enabled;
  useEffect(() => {
    if (sample || !enabled) return;
    let id: string | null = null;
    let revision = 0;
    async function read() {
      const current = ++revision;
      id = null;
      setLive(null);
      const mine = await screensApi.current().catch(() => null);
      if (!mine || current !== revision) return;
      id = mine;
      const value = await screensApi.get(mine, "brightness").catch(() => null);
      if (current === revision) setLive(value);
    }
    const stop = onScreens({
      topology: () => void read(),
      changed: (e) => {
        if (e.id !== id || e.setting !== "brightness") return;
        ++revision;
        setLive(e.value);
      },
    });
    void read();
    return () => {
      ++revision;
      id = null;
      stop();
    };
  }, [sample, enabled]);
  const v = sample ? 65 : enabled ? live : null;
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
