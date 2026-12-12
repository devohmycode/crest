# The bench

Runs the real app through six scenarios and records what it costs, so two versions of Holmlet can be compared on one PC.

```
npm run bench:build      # once, and after each change to measure
npm run bench            # about 16 minutes; Holmlet must not be running
npm run bench:compare    # scripts/bench/reference.json against the latest result
```

## What it measures

`npm run bench:build` makes the measuring build: a release build whose WebView2 opens a debugging port (9233), whose pages
carry the bench's hook (`src/fork/bench/hook.ts`, Vite's `bench` mode), and which runs as a portable copy in
`src-tauri/target/bench/app`, so its data stays in its own folder. Nothing else differs from the build people get.

`npm run bench` starts that copy, drives it over the debugging port and reads the meter (`src-tauri/src/fork/meter.rs`,
`src/fork/meter/`) before and after each run:

| Scenario | What happens |
|---|---|
| cold-start | the app is started; time until its notch page has loaded, then the CPU time and memory of its first 12 s |
| idle | a minute with nothing happening, notch closed |
| notch-open-close | the notch opened and closed three times, as its shortcut does |
| tool-switch | the notch opened on its first tool, then each of the next five, then closed |
| music | half a minute while a media session plays (`media.ps1`, silent unless `--volume`), notch closed |
| taskbar-30 | half a minute with the app's taskbar on and 30 more windows open (`windows.ps1`, minimized) |

Each scenario runs five times (`--runs`); the result keeps every run and the median of each metric, in
`src-tauri/target/bench/results/<date>.json`. `--only idle,music` runs some of them, and `--reference` also writes the
result to `scripts/bench/reference.json`.

Metrics, per run: CPU as a share of one core (from CPU cycles, for the whole app and by process role: the app, WebView2's
browser, renderer, GPU and utility processes) and by task (`task.<name>`, the app's named threads); wake-ups per second;
private working set in MB, in all and by role; for the notch page (and the bar's in taskbar-30): frame times while
something animates (`frames.p50`, `frames.p95`, `frames.over20`), time in frames over 50 ms (`longFrameMs`), calls to Rust,
events and store writes per second.

## Reading a comparison

`npm run bench:compare` shows the key metrics of each scenario (marked `*`) and any other metric that moved more than 10 %
(`--threshold`), and exits with 1 when a key metric did. Compare results from the same PC only: the reference holds the
machine it was measured on.

## Micro-benchmarks

`npm run bench:micro` times hot code on its own, in a few minutes and without starting the app (`--pages-only` skips
the Rust build):

- Rust, `cargo bench --bench hot` (`src-tauri/benches/hot.rs`, criterion, built as the release is): the equalizer's work
  for one tick, done about 30 times a second while music plays, and the lyrics sources' parsing (Kugou's KRC decoded and
  turned into LRC, NetEase's answer read). Each piece is a child module of the code it measures
  (`src-tauri/src/fork/bench_*.rs`), the only place its private functions are seen from.
- Pages, tinybench (`src/fork/bench/micro.ts`): the closed notch's row planned, the bar's search over 300 apps and over
  the tools, an enhanced LRC song of 60 lines parsed, with and without its translation.

Both go to `src-tauri/target/bench/micro/<date>.json`, in nanoseconds per call.

## While it runs

The app opens and closes its notch and takes the keyboard focus, turns its taskbar on for the last scenario (Windows'
taskbar comes back after), and opens 30 minimized windows. Leave the PC alone until it ends. Ctrl+C stops the bench and
closes what it started.
