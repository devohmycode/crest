//! What Holmlet adds to crest's Rust side, kept apart so a merge from crest touches only the lines that plug it in.

pub mod bench;
pub mod gpu;
#[cfg(windows)]
pub mod media_events;
pub mod meter;
