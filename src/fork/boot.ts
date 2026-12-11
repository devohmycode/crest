// The first import of every window that reads the settings (main.tsx and the settings, bar and timer windows): what Holmlet leaves
// out leaves crest's lists here, before any other module reads them. The order of the imports is the point: leave.ts takes out the
// tools and parts before the bar's model, read next, builds its own lists from them.

import "./leave.ts";
import { WIDGET_VARIANTS } from "../features/taskbar/model.ts";
import { OFF, leaveOutVariants } from "./disabled.ts";

leaveOutVariants(WIDGET_VARIANTS, OFF);
