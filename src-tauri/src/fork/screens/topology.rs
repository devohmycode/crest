//! Match Windows desktop sources to targets. Never use DISPLAYn as persistent identity.
use super::*;
use sha2::{Digest, Sha256};
use windows::core::{w, HSTRING};
use windows::Win32::Devices::Display::*;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_BINARY};

#[derive(Clone, Serialize, Debug)]
pub(crate) struct Screen {
    pub id: String,
    pub name: String,
    pub model: String,
    pub primary: bool,
    pub internal: bool,
    pub ambiguous: bool,
    pub blocked: bool,
    pub interrupted: bool,
    pub rotation: u32,
    #[serde(skip)]
    pub handle: isize,
    #[serde(skip)]
    pub path: usize,
    #[serde(skip)]
    pub port: String,
    #[serde(skip)]
    pub unsafe_target: bool,
}

fn wide(a: &[u16]) -> String {
    String::from_utf16_lossy(&a[..a.iter().position(|v| *v == 0).unwrap_or(a.len())]).trim().to_owned()
}

fn serial(edid: &[u8]) -> Option<String> {
    if edid.len() < 128 || edid[..8] != [0, 255, 255, 255, 255, 255, 255, 0] || edid[..128].iter().fold(0u8, |s, v| s.wrapping_add(*v)) != 0 {
        return None;
    }
    for descriptor in edid[54..126].chunks_exact(18) {
        if descriptor[..5] == [0, 0, 0, 255, 0] {
            let s = std::str::from_utf8(&descriptor[5..]).ok()?.trim_matches(|c: char| c.is_whitespace() || c == '\0');
            if s.bytes().any(|b| b.is_ascii_alphanumeric() && b != b'0') {
                return Some(s.to_owned());
            }
        }
    }
    let n = u32::from_le_bytes(edid[12..16].try_into().ok()?);
    (n != 0 && n != u32::MAX).then(|| n.to_string())
}

// Windows' cached EDID only. Discovery never asks the monitor for its DDC capabilities.
fn identity(port: &str) -> Option<String> {
    let mut parts = port.split('#');
    parts.next()?;
    let (model, instance) = (parts.next()?, parts.next()?);
    let path = HSTRING::from(format!(r"SYSTEM\CurrentControlSet\Enum\DISPLAY\{model}\{instance}\Device Parameters"));
    let mut bytes = [0u8; 4096];
    let mut len = bytes.len() as u32;
    unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, &path, w!("EDID"), RRF_RT_REG_BINARY, None, Some(bytes.as_mut_ptr().cast()), Some(&mut len)) }
        .ok()
        .ok()?;
    Some(format!("{model}:{}", serial(bytes.get(..len as usize)?)?))
}
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))[..24].to_owned()
}

pub(super) struct Layout {
    paths: Vec<DISPLAYCONFIG_PATH_INFO>,
    modes: Vec<DISPLAYCONFIG_MODE_INFO>,
    pub screens: Vec<Screen>,
}
pub(super) fn layout() -> Result<Layout, String> {
    if crate::standby::settling() {
        return Err("busy".into());
    }
    unsafe {
        let (mut n, mut m) = (0, 0);
        GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut n, &mut m).ok().map_err(|_| "disconnected")?;
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); n as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); m as usize];
        QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, &mut n, paths.as_mut_ptr(), &mut m, modes.as_mut_ptr(), None).ok().map_err(|_| "busy")?;
        paths.truncate(n as usize);
        modes.truncate(m as usize);
        let mut sources = HashMap::new();
        for h in super::super::monitors() {
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = std::mem::size_of_val(&info) as u32;
            if GetMonitorInfoW(h, &mut info.monitorInfo).as_bool() {
                sources.insert(wide(&info.szDevice), (h.0 as isize, info.monitorInfo.dwFlags & 1 != 0));
            }
        }
        let mut screens = Vec::new();
        for (i, p) in paths.iter().enumerate() {
            let mut source = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
            source.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME;
            source.header.size = std::mem::size_of_val(&source) as u32;
            source.header.adapterId = p.sourceInfo.adapterId;
            source.header.id = p.sourceInfo.id;
            let mut target = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
            target.header.r#type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME;
            target.header.size = std::mem::size_of_val(&target) as u32;
            target.header.adapterId = p.targetInfo.adapterId;
            target.header.id = p.targetInfo.id;
            if DisplayConfigGetDeviceInfo(&mut source.header) != 0 {
                return Err("busy".into());
            }
            let known = DisplayConfigGetDeviceInfo(&mut target.header) == 0;
            let name = wide(&source.viewGdiDeviceName);
            let Some(&(handle, primary)) = sources.get(&name) else { continue };
            let port = wide(&target.monitorDevicePath).to_ascii_uppercase();
            let model = wide(&target.monitorFriendlyDeviceName);
            let model = if model.is_empty() { port.split('#').nth(1).unwrap_or(&name).to_owned() } else { model };
            let tech = p.targetInfo.outputTechnology;
            let internal = super::super::embedded(tech);
            let external = matches!(
                tech,
                DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HDMI
                    | DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EXTERNAL
                    | DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DVI
                    | DISPLAYCONFIG_OUTPUT_TECHNOLOGY_HD15
                    | DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EXTERNAL
                    | DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_USB_TUNNEL
            );
            let unsafe_target = !known || port.is_empty() || !(internal || external);
            let id = identity(&port).map(|s| hash(&s)).unwrap_or_else(|| hash(if port.is_empty() { &name } else { &port }));
            let rotation = (p.targetInfo.rotation.0.saturating_sub(1) as u32) * 90;
            screens.push(Screen {
                id,
                name,
                model,
                primary,
                internal,
                ambiguous: false,
                blocked: false,
                interrupted: false,
                rotation,
                handle,
                path: i,
                port,
                unsafe_target,
            });
        }
        distinguish(&mut screens);
        let st = state();
        for s in &mut screens {
            s.blocked = s.unsafe_target || st.blocked(s);
            s.interrupted = st.disk.blocked.contains(&s.id);
        }
        Ok(Layout { paths, modes, screens })
    }
}

fn distinguish(screens: &mut [Screen]) {
    let all = screens.to_vec();
    for s in screens {
        // There is no reliable mapping from the index of a physical handle to a cloned target.
        s.unsafe_target |= all.iter().any(|o| o.path != s.path && o.handle == s.handle);
        if all.iter().any(|o| o.path != s.path && o.id == s.id) {
            s.id = format!("{}-{}", s.id, hash(&s.port));
            s.ambiguous = true;
        } else if all.iter().any(|o| o.path != s.path && o.model == s.model) && identity(&s.port).is_none() {
            s.ambiguous = true;
        }
    }
}

impl Layout {
    fn apply(&self, save: bool) -> Result<(), String> {
        let flags = SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_ALLOW_CHANGES;
        let set = |f| unsafe { SetDisplayConfig(Some(&self.paths), Some(&self.modes), flags | f) };
        let mut apply = SDC_APPLY;
        if save {
            apply |= SDC_SAVE_TO_DATABASE;
        }
        if set(SDC_VALIDATE) != 0 || set(apply) != 0 {
            return Err("failed".into());
        }
        Ok(())
    }
    fn targets(&self) -> Vec<String> {
        let mut ids: Vec<_> = self.screens.iter().map(|s| s.port.clone()).collect();
        ids.sort();
        ids
    }
}
struct Pending {
    id: String,
    before: Layout,
    generation: u64,
}
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
static NEXT: AtomicU64 = AtomicU64::new(1);

pub(super) fn rotate(s: &Screen, angle: u32) -> Result<u32, String> {
    if !matches!(angle, 0 | 90 | 180 | 270) {
        return Err("invalid".into());
    }
    let mut pending = PENDING.lock().unwrap();
    if pending.is_some() {
        return Err("busy".into());
    }
    let before = layout()?;
    let target = before.screens.iter().find(|t| t.id == s.id && t.port == s.port && !t.blocked).ok_or("disconnected")?;
    if target.rotation == angle {
        return Ok(angle);
    }
    let i = target.path;
    let mut preview = Layout { paths: before.paths.clone(), modes: before.modes.clone(), screens: Vec::new() };
    let path = &mut preview.paths[i];
    if target.rotation % 180 != angle % 180 {
        let mode = preview.modes.get_mut(unsafe { path.sourceInfo.Anonymous.modeInfoIdx } as usize).ok_or("unsupported")?;
        if mode.infoType != DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE {
            return Err("unsupported".into());
        }
        let source = unsafe { &mut mode.Anonymous.sourceMode };
        std::mem::swap(&mut source.width, &mut source.height);
    }
    path.targetInfo.rotation = DISPLAYCONFIG_ROTATION((angle / 90 + 1) as i32);
    preview.apply(false)?;
    let generation = NEXT.fetch_add(1, Ordering::Relaxed);
    *pending = Some(Pending { id: s.id.clone(), before, generation });
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(15));
        // A preview can expire during sleep. Wait for the driver to wake
        // and never use this timer to undo a later preview.
        loop {
            if !crate::standby::settling() && !matches!(finish(None, Some(generation), false).as_ref().err().map(String::as_str), Some("busy")) {
                break;
            }
            std::thread::sleep(Duration::from_secs(1));
        }
    });
    Ok(angle)
}
pub(super) fn finish(id: Option<&str>, generation: Option<u64>, keep: bool) -> Result<(), String> {
    let mut guard = PENDING.lock().unwrap();
    let p = guard.as_ref().filter(|p| id.is_none_or(|v| v == p.id) && generation.is_none_or(|g| g == p.generation)).ok_or("invalid")?;
    let current = layout()?;
    if p.before.targets() != current.targets() {
        guard.take();
        return Err("disconnected".into());
    }
    if keep {
        current.apply(true)?;
        guard.take();
        Ok(())
    } else {
        let result = p.before.apply(false);
        guard.take();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edid_requires_valid_checksum() {
        let mut e = [0u8; 128];
        e[..8].copy_from_slice(&[0, 255, 255, 255, 255, 255, 255, 0]);
        e[12] = 6;
        assert_eq!(serial(&e).as_deref(), Some("6"));
        e[127] = 1;
        assert!(serial(&e).is_none());
    }
    #[test]
    fn cloned_handles_and_duplicate_ids_are_not_silently_assigned() {
        let a = Screen {
            id: "a".into(),
            port: "p".into(),
            handle: 1,
            path: 0,
            primary: true,
            internal: false,
            name: "A".into(),
            model: "m".into(),
            rotation: 0,
            blocked: false,
            interrupted: false,
            ambiguous: false,
            unsafe_target: false,
        };
        let mut pair = [a.clone(), Screen { path: 1, port: "q".into(), ..a }];
        distinguish(&mut pair);
        assert!(pair.iter().all(|s| s.unsafe_target && s.ambiguous));
        assert_ne!(pair[0].id, pair[1].id);
    }
}
