//! What Holmlet adds to crest's Rust side, kept apart so a merge from crest touches only the lines that plug it in.

pub mod bench;
#[cfg(windows)]
pub mod display_events;
pub mod gpu;
#[cfg(windows)]
pub mod media_events;
#[cfg(windows)]
pub mod keys;
pub mod meter;
pub mod resources;
