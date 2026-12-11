// Starts the meter as it is imported: boot.ts imports this first, so the meter counts what every later module does.

import { installMeter } from "./page.ts";

installMeter();
