// The measuring build's Tauri configuration, merged over tauri.conf.json (`tauri build --config`): every window's WebView2
// opens a debugging port, the one the bench drives the app through, and the pages are built in Vite's "bench" mode, which
// adds the bench's hook (hook.ts). Nothing else changes: the build measured is the one people get.

/** The debugging port of the measuring build. Only that build opens it. */
export const BENCH_PORT = 9233;

interface WindowConfig {
  label: string;
  additionalBrowserArgs?: string;
  [key: string]: unknown;
}

export interface TauriConfig {
  app: { windows: WindowConfig[] };
}

/** The windows are given whole (Tauri replaces the list it merges), each with the port added to its browser arguments. */
export function benchConfig(config: TauriConfig, port = BENCH_PORT) {
  return {
    build: { beforeBuildCommand: "npm run build -- --mode bench" },
    bundle: { createUpdaterArtifacts: false },
    app: {
      windows: config.app.windows.map((w) => ({
        ...w,
        additionalBrowserArgs: `${w.additionalBrowserArgs ?? ""} --remote-debugging-port=${port}`.trim(),
      })),
    },
  };
}

/** A copy of a settings object with one value changed at a dotted path, the objects along it copied too. */
export function setPath<T extends object>(target: T, path: string, value: unknown): T {
  const [head, ...rest] = path.split(".");
  const current = (target as Record<string, unknown>)[head];
  const next = rest.length ? setPath((current && typeof current === "object" ? current : {}) as object, rest.join("."), value) : value;
  return { ...target, [head]: next };
}

/** The value at a dotted path, or undefined. */
export function getPath(target: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), target);
}
