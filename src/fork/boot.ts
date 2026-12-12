// The first import of every window that reads the settings (main.tsx and the settings, bar and timer windows): what Holmlet leaves
// out leaves crest's lists here, before any other module reads them. The order of the imports is the point: leave.ts takes out the
// tools and parts before the bar's model, read next, builds its own lists from them.

//
// The meter starts here too, before any module calls Rust or makes a store, so it counts them all; its panel, in a development
// build's settings window only (Ctrl+Shift+M), is loaded apart and stays out of a release build.

import "./meter/start.ts";
import "./leave.ts";
import { WIDGET_VARIANTS } from "../features/taskbar/model.ts";
import { OFF, leaveOutVariants } from "./disabled.ts";
import { windowKind } from "../lib/windowKind.ts";

leaveOutVariants(WIDGET_VARIANTS, OFF);
// `import.meta.env.DEV` as Vite writes it, so a release build drops the panel; tests have no `import.meta.env`.
if (typeof import.meta.env !== "undefined" && import.meta.env.DEV && windowKind === "settings") void import("./meter/panel.ts");
// The measuring build's hook (Vite's "bench" mode), in the notch window: the bench changes settings through it.
if (typeof import.meta.env !== "undefined" && import.meta.env.MODE === "bench" && windowKind === "notch") void import("./bench/hook.ts");
