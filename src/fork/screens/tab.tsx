// The Screens panel as a page of the island (src/notch/tabs.ts pageTabs): opened from Overview's brightness row, a shortcut, the bar's
// widget or a script, never on the tool bar. And the button that opens it from Overview.

import { Monitor } from "../../ui/iconset";
import type { NotchTab } from "../../notch/tabs";
import { navigate } from "../../notch/nav";
import { t } from "../../i18n";
import { screensAvailable } from "./bridge";
import { screenPrefs } from "./store";
import { ScreensPanel } from "./ScreensPanel";

export const screensTab: NotchTab = { id: "screens", label: "Bildschirme", icon: Monitor, hue: "indigo", size: { w: 640, h: 440 }, View: ScreensPanel };

/** At the end of Overview's brightness row, while the module runs. */
export function ScreensButton() {
  const on = screenPrefs.use().enabled;
  if (!screensAvailable || !on) return null;
  return (
    <button
      aria-label={t("Bildschirme einzeln einstellen")}
      title={t("Bildschirme einzeln einstellen")}
      onClick={() => navigate("screens")}
      className="pressable -me-1.5 flex size-7 shrink-0 items-center justify-center rounded-full text-label-2 hover:text-label"
    >
      <Monitor size={15} weight="fill" />
    </button>
  );
}
