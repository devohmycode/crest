// Takes what Holmlet leaves out of crest's lists of tools, parts and presets as it loads: boot.ts imports it before any module
// that reads them.

import { OFF, leaveOut } from "./disabled.ts";

leaveOut(OFF);
