//! Only explicit discovery may read the DDC capabilities string. Ordinary reads
//! and writes never enumerate unknown commands or attempt a factory reset.
use super::super::{ddc_level, ddc_percent, ddc_set, ddc_value, panel, panel_level, panel_set, physical};
use super::*;
use windows::Win32::Devices::Display::*;
use windows::Win32::Foundation::HANDLE;

const DISCRETE: [(&str, u8); 3] = [("color", 0x14), ("input", 0x60), ("power", 0xd6)];
fn code(key: &str) -> Option<u8> {
    match key {
        "contrast" => Some(0x12),
        "volume" => Some(0x62),
        _ => DISCRETE.iter().find(|x| x.0 == key).map(|p| p.1),
    }
}

fn group(bytes: &[u8]) -> Option<(&[u8], &[u8])> {
    if bytes.first() != Some(&b'(') {
        return None;
    }
    let mut depth = 0;
    for (i, c) in bytes.iter().enumerate() {
        match c {
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return Some((&bytes[1..i], &bytes[i + 1..]));
                }
            }
            _ => {}
        }
    }
    None
}
fn choices(data: &[u8]) -> Option<Choices> {
    let pos = data.windows(4).position(|s| s.eq_ignore_ascii_case(b"vcp("))?;
    let (mut text, _) = group(&data[pos + 3..])?;
    let mut result = Choices::new();
    while !text.trim_ascii().is_empty() {
        text = text.trim_ascii_start();
        let k = u8::from_str_radix(std::str::from_utf8(text.get(..2)?).ok()?, 16).ok()?;
        text = text[2..].trim_ascii_start();
        if text.starts_with(b"(") {
            let (values, rest) = group(text)?;
            text = rest;
            if let Some((key, _)) = DISCRETE.iter().find(|p| p.1 == k) {
                let mut out = Vec::new();
                for s in std::str::from_utf8(values).ok()?.split_ascii_whitespace() {
                    if s.len() != 2 {
                        return None;
                    }
                    let n = u8::from_str_radix(s, 16).ok()? as u32;
                    if !out.contains(&n) {
                        out.push(n)
                    }
                }
                if !out.is_empty() && result.insert((*key).into(), out).is_some() {
                    return None;
                }
            }
        }
    }
    Some(result)
}

fn probe(handle: HANDLE, id: &str) -> Result<Choices, String> {
    // Flush first: even an abrupt restart during either driver call must
    // prevent an automatic retry, including from the legacy HUD.
    {
        let mut st = state();
        st.disk.blocked.insert(id.to_owned());
        st.save()?;
    }
    let mut len = 0;
    let read = unsafe {
        if GetCapabilitiesStringLength(handle, &mut len) == 0 || !(1..=65536).contains(&len) || crate::standby::settling() {
            None
        } else {
            let mut buf = vec![0; len as usize];
            if CapabilitiesRequestAndCapabilitiesReply(handle, &mut buf) == 0 {
                None
            } else {
                choices(&buf)
            }
        }
    };
    let mut st = state();
    st.disk.blocked.remove(id);
    st.disk.choices.remove(id);
    if let Some(c) = &read {
        st.disk.choices.insert(id.into(), c.clone());
    }
    st.save()?;
    read.ok_or("unsupported".into())
}

pub(super) fn check(settings: &Settings, s: &Screen, op: &Op) -> Result<(), String> {
    let p = settings.config.permissions.get(&s.id).cloned().unwrap_or_default();
    if s.unsafe_target || settings.blocked(s) {
        return Err("denied".into());
    }
    if s.ambiguous && !p.associated {
        return Err("ambiguous".into());
    }
    if !op.legacy && !settings.config.enabled {
        return Err("denied".into());
    }
    let key = op.key.as_str();
    if key == "probe" {
        return if op.confirm && !s.internal { Ok(()) } else { Err("denied".into()) };
    }
    if !matches!(key, "brightness" | "rotation") && (s.internal || code(key).is_none()) {
        return Err("unsupported".into());
    }
    if matches!(key, "color" | "input" | "power") {
        let allowed = match key {
            "color" => p.color,
            "input" => p.input,
            _ => p.power,
        };
        if !allowed || (op.value.is_some() && key != "color" && !op.confirm) {
            return Err("denied".into());
        }
        if let Some(value) = op.value {
            if !settings.disk.choices.get(&s.id).and_then(|c| c.get(key)).is_some_and(|v| v.contains(&value)) {
                return Err("invalid".into());
            }
        }
    } else if key != "rotation" && op.value.is_some_and(|v| v > 100) {
        return Err("invalid".into());
    }
    Ok(())
}

pub(super) fn execute(s: &Screen, op: &Op) -> Result<Value, String> {
    check(&state(), s, op)?;
    let h = HMONITOR(s.handle as _);
    if op.key == "rotation" {
        return Ok(json!(match op.value {
            Some(a) => topology::rotate(s, a)?,
            None => s.rotation,
        }));
    }
    if crate::standby::settling() {
        return Err("busy".into());
    }
    if op.key == "brightness" {
        if op.value.is_some() {
            super::super::power_switched();
        }
        let result = unsafe {
            if s.internal {
                let (services, name) = panel(h).ok_or("unsupported")?;
                if let Some(v) = op.value {
                    panel_set(&services, &name, v as u8).map_err(|_| "failed")?;
                }
                panel_level(&services, &name)
            } else {
                if let Some(v) = op.value {
                    if !ddc_set(h, v as u8).ok_or("unsupported")? {
                        return Err("failed".into());
                    }
                    std::thread::sleep(Duration::from_millis(55));
                }
                if crate::standby::settling() {
                    None
                } else {
                    ddc_level(h)
                }
            }
        };
        if op.value.is_some() {
            super::super::power_switched();
        }
        return result.map(|v| json!(v)).ok_or_else(|| if op.value.is_some() { "unverified" } else { "unsupported" }.into());
    }
    unsafe {
        physical(h, |handles| {
            let [m] = handles else { return Err("ambiguous".into()) };
            let handle = m.hPhysicalMonitor;
            if op.key == "probe" {
                return probe(handle, &s.id).map(|v| json!(v));
            }
            let k = code(&op.key).ok_or("invalid")?;
            let continuous = matches!(op.key.as_str(), "volume" | "contrast");
            let read = || {
                let (mut cur, mut max) = (0, 0);
                if crate::standby::settling() || GetVCPFeatureAndVCPFeatureReply(handle, k, None, &mut cur, Some(&mut max)) == 0 {
                    return None;
                }
                if continuous {
                    ddc_percent(0, cur, max).map(|p| (u32::from(p), max))
                } else {
                    Some((cur, max))
                }
            };
            if let Some(v) = op.value {
                let raw = if continuous { ddc_value(0, read().ok_or("unsupported")?.1, v as u8) } else { v };
                if crate::standby::settling() {
                    return Err("busy".into());
                }
                if SetVCPFeature(handle, k, raw) == 0 {
                    return Err("failed".into());
                }
                std::thread::sleep(Duration::from_millis(80));
            }
            let (actual, _) = read().ok_or(if op.value.is_some() { "unverified" } else { "unsupported" })?;
            if !continuous && op.value.is_some_and(|v| v != actual) {
                return Err("unverified".into());
            }
            Ok(json!(actual))
        })
    }
    .ok_or("unsupported")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_named_discrete_values() {
        let c = choices(b"(model(Test) vcp(10 12 14(03 05 0B) 60(0f 11 12) 62 d6(01 04)))").unwrap();
        assert_eq!(c["input"], [15, 17, 18]);
        assert_eq!(c["color"], [3, 5, 11]);
        assert_eq!(c["power"], [1, 4]);
        assert_eq!(c.len(), 3);
        for bad in [b"vcp(60(11)".as_slice(), b"vcp(60(gg))", b"vcp(60(111))", b"vcp(60(01)60(02))", b"broken"] {
            assert!(choices(bad).is_none())
        }
    }
}
