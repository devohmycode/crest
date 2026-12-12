// The features the Resources page measures one by one: where the meter counts each one's work (measure.ts `Source`). Only
// features whose switch stops that work are here. A feature switched off shows Off, and what its thread still does (a wait
// that checks whether it was switched on again) counts with the notch, as does what runs whatever the settings: the notch,
// the window rules, the system events, the clipboard's watch (it reads the clipboard's number with the tool off too), the
// player's.

import type { Source } from "./measure.ts";

export type FeatureId = "bar" | "genie" | "pomelo" | "brightness" | "locks" | "focus" | "hideOsd" | "equalizer";

export const SOURCES: Record<FeatureId, Source> = {
  // The bar's threads (taskbar/mod.rs, badges.rs, pins.rs, start.rs, tray.rs, taskband.rs) and the guard that gives Windows'
  // taskbar back (explorer.rs); what its windows draw is WebView2's.
  bar: { threads: ["taskbar", "taskbar.*"], processes: ["taskbar-guard"] },
  // The thread that plays the animation (taskbar/genie/overlay.rs).
  genie: { threads: ["genie"] },
  pomelo: { processes: ["pomelo.exe"] },
  // External monitors read over DDC/CI while the Brightness alert is on (brightness.rs).
  brightness: { threads: ["brightness"] },
  // The lock keys' poll (sysevents.rs), at rest while their alerts are off.
  locks: { threads: ["system-events.locks"] },
  // Do not disturb's poll (sysevents.rs).
  focus: { threads: ["system-events.focus"] },
  // The guard that gives Windows' indicator back (osd.rs).
  hideOsd: { processes: ["osd-guard"] },
  // The sound levels, read only while an equalizer shows (audio.rs).
  equalizer: { threads: ["audio"] },
};

export const FEATURE_IDS = Object.keys(SOURCES) as FeatureId[];
