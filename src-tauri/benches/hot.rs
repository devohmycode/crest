//! Micro-benchmarks of the app's hot code: `cargo bench --bench hot` (npm run bench:micro runs it with the pages' own).
//! The equalizer's work for one tick, done about 30 times a second while music plays, and the lyrics sources' parsing, done
//! for each song found. Criterion writes each estimate to target/criterion/<group>/<name>/new/; scripts/bench/micro.mjs
//! gathers them.

use criterion::{criterion_group, criterion_main, Criterion};
use crest_lib::fork::bench::lyrics;
use std::hint::black_box;

fn equalizer(c: &mut Criterion) {
    #[cfg(windows)]
    {
        use crest_lib::fork::bench::audio::{ring, Tick};
        let ring = ring(48_000.0);
        let mut tick = Tick::new(48_000.0);
        c.bench_function("audio/equalizer tick", |b| b.iter(|| tick.run(black_box(&ring))));
    }
    #[cfg(not(windows))]
    let _ = c;
}

fn lyrics_sources(c: &mut Criterion) {
    let text = lyrics::song_krc(60);
    let served = lyrics::served(&text);
    let netease = lyrics::song_netease(60);
    c.bench_function("lyrics/krc to lrc, 60 lines", |b| b.iter(|| lyrics::krc(black_box(&text))));
    c.bench_function("lyrics/krc as served, 60 lines", |b| b.iter(|| lyrics::krc_served(black_box(&served))));
    c.bench_function("lyrics/netease answer, 60 lines", |b| b.iter(|| lyrics::netease(black_box(&netease))));
}

criterion_group!(benches, equalizer, lyrics_sources);
criterion_main!(benches);
