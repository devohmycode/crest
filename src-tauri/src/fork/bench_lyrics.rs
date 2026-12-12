//! The lyrics sources' parsing, as lyrics.rs does it for each song it finds: Kugou's KRC decoded (base64, key, zlib) and turned
//! into enhanced LRC with its translation and romanisation, and NetEase's answer read. A child of lyrics.rs, the only place its
//! private steps are seen from; the micro-benchmarks (src-tauri/benches/hot.rs) reach it through fork::bench, with songs
//! made here in the shapes the two sources send.

use super::{decode_krc, krc_to_found, netease_found, KRC_KEY};
use base64::Engine;
use serde_json::{json, Value};
use std::io::Write;

/// KRC text to enhanced LRC; whether lyrics came out.
pub fn krc(text: &str) -> bool {
    krc_to_found(text).is_some()
}

/// KRC as Kugou serves it, decoded first.
pub fn krc_served(b64: &str) -> bool {
    decode_krc(b64).and_then(|text| krc_to_found(&text)).is_some()
}

/// NetEase's lyric answer read.
pub fn netease(answer: &Value) -> bool {
    netease_found(answer).is_some()
}

const WORDS: [&str; 6] = ["Like ", "sinking ", "into ", "the ", "night ", "sky"];

/// A song of `lines` KRC lines with word timing, its translation and romanisation in the `[language:]` tag.
pub fn song_krc(lines: usize) -> String {
    let language = json!({ "content": [
        { "type": 1, "language": 0, "lyricContent": (0..lines).map(|i| vec![format!("Line {i} translated")]).collect::<Vec<_>>() },
        { "type": 0, "language": 0, "lyricContent": (0..lines).map(|_| WORDS.to_vec()).collect::<Vec<_>>() },
    ] });
    let mut text = format!("\u{feff}[ti:Song]\n[ar:Artist]\n[offset:0]\n[language:{}]\n", base64::engine::general_purpose::STANDARD.encode(language.to_string()));
    for i in 0..lines {
        let start = 1_000 + i as u64 * 4_000;
        text.push_str(&format!("[{start},3600]"));
        for (w, word) in WORDS.iter().enumerate() {
            text.push_str(&format!("<{},{},0>{word}", w * 600, 550));
        }
        text.push('\n');
    }
    text
}

/// KRC text packed as Kugou serves it: "krc1", zlib, XORed with the key, base64.
pub fn served(text: &str) -> String {
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    z.write_all(text.as_bytes()).expect("in memory");
    let packed: Vec<u8> = z.finish().expect("in memory").iter().enumerate().map(|(i, b)| b ^ KRC_KEY[i % KRC_KEY.len()]).collect();
    base64::engine::general_purpose::STANDARD.encode([b"krc1".as_slice(), &packed].concat())
}

/// NetEase's answer for a song of `lines` lines, with its translation and romanisation.
pub fn song_netease(lines: usize) -> Value {
    let lrc = |text: &dyn Fn(usize) -> String| (0..lines).map(|i| format!("[{:02}:{:02}.{:02}]{}\n", i * 4 / 60, i * 4 % 60, 0, text(i))).collect::<String>();
    json!({
        "lrc": { "lyric": lrc(&|_| WORDS.concat()) },
        "tlyric": { "lyric": lrc(&|i| format!("Line {i} translated")) },
        "romalrc": { "lyric": lrc(&|_| "ra ra ra".to_string()) },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_songs_made_here_parse_as_the_sources_answers_do() {
        let text = song_krc(40);
        assert!(krc(&text));
        assert!(krc_served(&served(&text)));
        assert!(netease(&song_netease(40)));
        let found = krc_to_found(&text).unwrap();
        assert_eq!(found.lrc.unwrap().lines().count(), 40);
        assert_eq!(found.translation.unwrap().lines().count(), 40);
    }
}
