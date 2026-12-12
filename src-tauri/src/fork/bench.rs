//! What the micro-benchmarks (src-tauri/benches/hot.rs, `cargo bench`) measure of the app's private code. Each piece is a
//! child module of the code it measures (the only place its private functions are seen from), plugged in by one line there,
//! and shown here.

#[cfg(windows)]
pub use crate::audio::bench as audio;
pub use crate::lyrics::bench as lyrics;
