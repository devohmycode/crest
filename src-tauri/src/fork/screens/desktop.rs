//! Windows desktop integration. The mouse hook exists only while hovering our tray icon.
use super::*;
use std::str::FromStr;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
use windows::core::{w, HSTRING};
use windows::Win32::Foundation::{LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::WindowsAndMessaging::*;

#[tauri::command]
pub(crate) fn screen_context() -> Value {
    let mut pid = 0;
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of_val(&info) as u32;
    if enabled() && !crate::standby::asleep() {
        unsafe {
            let foreground = GetForegroundWindow();
            GetWindowThreadProcessId(foreground, Some(&mut pid));
            let _ = GetMonitorInfoW(MonitorFromWindow(foreground, MONITOR_DEFAULTTONEAREST), &mut info.monitorInfo);
        }
    }
    let exe = crate::mixer::process_path(pid).map(|p| crate::mixer::file_name(&p).to_lowercase()).unwrap_or_default();
    let name = String::from_utf16_lossy(&info.szDevice).trim_end_matches('\0').to_owned();
    json!({"exe":exe,"name":name})
}

#[tauri::command]
pub(crate) async fn screen_identify() -> Result<(), String> {
    let screens = super::screen_list().await?;
    std::thread::spawn(move || unsafe {
        let mut windows = Vec::new();
        let font =
            CreateFontW(-68, 0, 0, 0, 700, 0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, 0, w!("Segoe UI"));
        for (i, s) in screens.iter().enumerate() {
            let Some((r, _)) = crate::display::monitor_rect(HMONITOR(s.handle as _)) else { continue };
            let text = HSTRING::from((i + 1).to_string());
            let style = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT;
            // SS_CENTER | SS_CENTERIMAGE
            if let Ok(h) = CreateWindowExW(
                style,
                w!("STATIC"),
                &text,
                WS_POPUP | WS_BORDER | WINDOW_STYLE(0x201),
                (r.left + r.right) / 2 - 72,
                (r.top + r.bottom) / 2 - 52,
                144,
                104,
                None,
                None,
                None,
                None,
            ) {
                SendMessageW(h, WM_SETFONT, Some(WPARAM(font.0 as _)), Some(LPARAM(1)));
                let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
                let _ = UpdateWindow(h);
                windows.push(h);
            }
        }
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(3) {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                DispatchMessageW(&msg);
            }
            std::thread::sleep(Duration::from_millis(32));
        }
        for h in windows {
            let _ = DestroyWindow(h);
        }
        let _ = DeleteObject(font.into());
    });
    Ok(())
}

static BINDINGS: LazyLock<Mutex<HashMap<u32, (Shortcut, String)>>> = LazyLock::new(Default::default);
pub(crate) fn shortcut(id: u32) -> bool {
    let action = BINDINGS.lock().unwrap().get(&id).map(|(_, a)| a.clone());
    if let Some(action) = action {
        if enabled() {
            notify("screen://shortcut", json!(action));
        }
        return true;
    }
    false
}
#[tauri::command]
pub(crate) async fn screen_shortcuts(app: AppHandle, keys: HashMap<String, String>) -> Result<(), String> {
    static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = SERIAL.lock().await;
    let mut wanted = HashMap::new();
    for (action, key) in keys {
        if key.is_empty() {
            continue;
        }
        let s = Shortcut::from_str(&key).map_err(|_| "invalid")?;
        if wanted.insert(s.id(), (s, action)).is_some() {
            return Err("conflict".into());
        }
    }
    let old = BINDINGS.lock().unwrap().clone();
    let manager = app.global_shortcut();
    let mut added: Vec<Shortcut> = vec![];
    for (id, (key, _)) in &wanted {
        if old.contains_key(id) {
            continue;
        }
        if manager.is_registered(*key) || manager.register(*key).is_err() {
            for k in added {
                let _ = manager.unregister(k);
            }
            return Err("conflict".into());
        }
        added.push(*key);
    }
    for (id, (key, _)) in old {
        if !wanted.contains_key(&id) {
            let _ = manager.unregister(key);
        }
    }
    *BINDINGS.lock().unwrap() = wanted;
    Ok(())
}

use std::sync::atomic::AtomicBool;
static WHEEL: AtomicBool = AtomicBool::new(false);
static HOVER: Mutex<Option<RECT>> = Mutex::new(None);
static RUNNING: AtomicBool = AtomicBool::new(false);
pub(super) fn wheel(enabled: bool) {
    WHEEL.store(enabled, Ordering::Relaxed);
    if !enabled {
        *HOVER.lock().unwrap() = None;
    }
}
pub(crate) fn hover(rect: Option<&tauri::Rect>) {
    if !WHEEL.load(Ordering::Relaxed) {
        return;
    }
    let mut hover = HOVER.lock().unwrap();
    *hover = rect.map(|r| {
        let p = r.position.to_physical::<i32>(1.0);
        let size = r.size.to_physical::<u32>(1.0);
        RECT { left: p.x, top: p.y, right: p.x + size.width as i32, bottom: p.y + size.height as i32 }
    });
    if hover.is_none() || RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| unsafe {
        let Ok(h) = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse), None, 0) else {
            RUNNING.store(false, Ordering::SeqCst);
            return;
        };
        let mut remainder = 0;
        loop {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                if msg.message == WM_APP {
                    remainder += msg.lParam.0;
                    if remainder.abs() >= 120 {
                        notify("screen://wheel", json!(remainder / 120));
                        remainder %= 120;
                    }
                } else {
                    DispatchMessageW(&msg);
                }
            }
            if HOVER.lock().unwrap().is_none() {
                break;
            }
            std::thread::sleep(Duration::from_millis(4));
        }
        let _ = UnhookWindowsHookEx(h);
        RUNNING.store(false, Ordering::SeqCst);
    });
}
unsafe extern "system" fn mouse(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        if code >= 0 && w.0 == WM_MOUSEWHEEL as usize {
            let info = &*(l.0 as *const MSLLHOOKSTRUCT);
            if HOVER
                .try_lock()
                .is_ok_and(|r| r.is_some_and(|r| info.pt.x >= r.left && info.pt.x < r.right && info.pt.y >= r.top && info.pt.y < r.bottom))
            {
                let delta = (info.mouseData >> 16) as i16;
                let tid = windows::Win32::System::Threading::GetCurrentThreadId();
                let _ = PostThreadMessageW(tid, WM_APP, WPARAM(0), LPARAM(delta as isize));
            }
        }
        CallNextHookEx(None, code, w, l)
    }
}
