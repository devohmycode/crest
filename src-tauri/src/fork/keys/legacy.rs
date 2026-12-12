//! Restore only the characters recorded by an earlier release. Never restart Explorer.

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::System::Registry::{RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ};

use crate::taskbar::explorer;

const ADVANCED: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced");
const VALUE: PCWSTR = w!("DisabledHotkeys");
/// Each character is a virtual-key code, so letters are upper case (a lower-case 't' would be VK_F5). Every modifier of a key
/// goes with it.
const OURS: &str = "1234567890TB";

/// The value once `added` is taken out again; None deletes it (it did not exist before Crest and nothing else is in it).
/// Characters someone else added since stay.
fn unmerge(now: Option<&str>, added: &str, existed: bool) -> Option<String> {
    let rest: String = now?.chars().filter(|c| !added.contains(*c)).collect();
    (existed || !rest.is_empty()).then_some(rest)
}

fn parse_record(text: &str) -> Option<(bool, String)> {
    let (flag, added) = text.split_once('\n')?;
    let existed = match flag {
        "1" => true,
        "0" => false,
        _ => return None,
    };
    added.chars().all(|c| OURS.contains(c)).then(|| (existed, added.to_owned()))
}

// Missing is already restored. A failed read (including a changed registry type) must never cause a deletion.
fn read_value() -> Result<Option<String>, ()> {
    let mut size = 0u32;
    match unsafe { RegGetValueW(HKEY_CURRENT_USER, ADVANCED, VALUE, RRF_RT_REG_SZ, None, None, Some(&mut size)) } {
        ERROR_FILE_NOT_FOUND => return Ok(None),
        ERROR_SUCCESS => (),
        _ => return Err(()),
    }
    let mut buf = vec![0u16; size as usize / 2 + 1];
    let mut size = (buf.len() * 2) as u32;
    unsafe { RegGetValueW(HKEY_CURRENT_USER, ADVANCED, VALUE, RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr().cast()), Some(&mut size)) }
        .ok().map_err(|_| ())?;
    String::from_utf16(&buf[..(size as usize / 2).saturating_sub(1)]).map(Some).map_err(|_| ())
}

fn write_value(value: &str) -> Result<(), String> {
    let wide: Vec<u16> = value.encode_utf16().chain([0]).collect();
    unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, ADVANCED, VALUE, REG_SZ.0, Some(wide.as_ptr().cast()), (wide.len() * 2) as u32) }.ok().map_err(|e| e.to_string())
}

/// Older versions recorded exactly which characters they added. Keep the record on failure for the next start.
pub(crate) fn restore_value() {
    let Some(path) = explorer::keys_path() else { return };
    let Ok(text) = std::fs::read_to_string(&path) else { return };
    if let Some((existed, added)) = parse_record(&text) {
        let Ok(current) = read_value() else { return };
        let restored = unmerge(current.as_deref(), &added, existed);
        if current != restored {
            let ok = match restored {
                Some(value) => write_value(&value).is_ok(),
                None => unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, ADVANCED, VALUE) }.is_ok(),
            };
            if !ok {
                return;
            }
        }
    }
    let _ = std::fs::remove_file(path);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_only_the_characters_added_by_older_versions() {
        assert_eq!(unmerge(Some("F1234567890TB"), "234567890TB", true), Some("F1".to_owned()));
        assert_eq!(unmerge(Some(OURS), OURS, false), None);
        assert_eq!(unmerge(Some("1234567890TBX"), OURS, false), Some("X".to_owned())); // added since by someone else
        assert_eq!(unmerge(None, OURS, false), None);
        assert_eq!(unmerge(Some(OURS), OURS, true), Some(String::new())); // an empty value of the user's stays
        assert!(OURS.chars().all(|c| c.is_ascii_digit() || c.is_ascii_uppercase()));
    }

    #[test]
    fn only_a_valid_old_record_allows_restoration() {
        assert_eq!(parse_record("1\n234567890TB"), Some((true, "234567890TB".into())));
        assert_eq!(parse_record("0\n1234567890TB"), Some((false, OURS.into())));
        assert_eq!(parse_record("1\n"), Some((true, String::new())));
        assert_eq!(parse_record("junk"), None);
        assert_eq!(parse_record("2\n1"), None);
        assert_eq!(parse_record("1\nxyz"), None);
    }
}
