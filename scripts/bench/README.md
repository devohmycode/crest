# The bench

Runs the real app through six scenarios and records what it costs, so two versions of Holmlet can be compared on one PC.

```
npm run bench:build      # once, and after each change to measure
npm run bench            # about 17 minutes; Holmlet must not be running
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

Metrics, per run: CPU as a share of one core (from CPU cycles, for the whole app and by process role: the app, its guards, WebView2's
browser, renderer, GPU and utility processes) and by task (`task.<name>`, the app's named threads); wake-ups per second, in all and by task
(`task.<name>.wakeupsPerSecond`);
private working set in MB, in all and by role; for the notch page (and the bar's in taskbar-30): frame times while
something animates (`frames.p50`, `frames.p95`, `frames.over20`), time in frames over 50 ms (`longFrameMs`), calls to Rust,
events and store writes per second.

## Reading a comparison

`npm run bench:compare` shows the key metrics of each scenario (marked `*`) and any other metric that moved more than 10 %
(`--threshold`), and exits with 1 when a key metric did. Compare results from the same PC only: the reference holds the
machine it was measured on.

## Budgets and regressions

`scripts/bench/budgets.json` holds what the app aims for: under 0.1 % of one core at rest, opening and switching tools at
60 frames a second or better (95th percentile under 16.7 ms), ready within a second of launch. It also holds the
tolerance (10 %) and, per metric, the smallest change that is not noise.

```
npm run bench:check      # the latest result against scripts/bench/reference.json and the budgets
npm run bench:history    # every result on this PC, oldest first, with its verdict
```

`bench:check` exits with 1 when a key metric got worse than the reference beyond the tolerance (CPU, wake-ups and memory
at rest, CPU and frame times when the notch opens and switches tools, time to ready), or when a budget the reference met is
broken. A budget the reference already breaks is shown as known, not counted, until the reference meets it. Run it after
each change that may cost something, and after each merge of crest.

The reference holds for the PC's state it was measured in. Other apps change what Holmlet costs: its taskbar lists and
draws their windows, and an app that raises Windows' timer resolution wakes every thread more often. Re-measure the
reference (`npm run bench -- --reference`) on the code before the change when the PC's state changed; `bench:check` says
so when the two were measured more than two hours apart. Medians of five runs and the noise floors absorb the rest: two
passes in one evening agreed within 6.6 %, while the taskbar scenario cost 1.6 % of one core one evening and 14 % the next
morning with more apps open.

The `Bench` workflow (Actions tab, or the `bench` label on a pull request) does the same on GitHub: it measures the base
and the change one after the other in one job, because two runners differ more than two changes do, and puts the verdict
in the job's summary.

## The graphics processor

Each result records which graphics processors the PC has and which one WebView2's GPU process opened (`gpu`), and the time
its 3D engines worked for the app (`gpuPercent`, split into `.economical` and `.other` on a PC with two).
`HOLMLET_GPU=economical npm run bench` asks WebView2 for the economical processor, the one Windows picks to save power
(`src-tauri/src/fork/gpu.rs`, `--use-adapter-luid`); the app does the same when started with that variable. It is not the
default: on a laptop with an Intel chip and an RTX card, the Intel chip cost 43 % more CPU and some 250 MB more memory
while the notch opened and closed, at the same frame times, while other apps kept the card awake anyway.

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
