// Builds the measuring version of the app: a release build whose WebView2 opens a debugging port and whose pages carry the
// bench's hook (src/fork/bench/config.ts), then puts it in src-tauri/target/bench/app as a portable copy, so it keeps its
// data in its own folder, apart from an installed Holmlet's, and registers nothing with Windows.
//   npm run bench:build
// The build goes through src-tauri/target/release like any other: the next normal build replaces it there.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { benchConfig } from "../../src/fork/bench/config.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const out = join(root, "src-tauri/target/bench");
const app = join(out, "app");
mkdirSync(app, { recursive: true });

const tauri = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const config = join(out, "tauri.bench.json");
writeFileSync(config, `${JSON.stringify(benchConfig(tauri), null, 2)}\n`);

// One command line: npx is a .cmd file, which only a shell starts.
const build = spawnSync(`npx tauri build --no-bundle --config "${config}"`, { cwd: root, stdio: "inherit", shell: true });
if (build.status !== 0) process.exit(build.status ?? 1);

const name = `${tauri.mainBinaryName ?? tauri.productName}.exe`;
copyFileSync(join(root, "src-tauri/target/release", name), join(app, name));
// The marker of a portable copy (src-tauri/src/portable.rs): its data, WebView2's profile included, stays in app/data.
writeFileSync(join(app, `${tauri.productName}.portable`), "The bench's copy: its data stays in the data folder next to it.\r\n");
console.log(`bench: ${join(app, name)}`);
