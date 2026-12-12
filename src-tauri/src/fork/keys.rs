//! The bar owns its Windows shortcuts only while this thread has a keyboard hook.
//! Windows removes the hook with the process, including on an abnormal exit.

use std::cell::Cell;
use std::sync::{mpsc, Mutex};
use std::thread::JoinHandle;

use tauri::AppHandle;
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, PeekMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx,
    HC_ACTION, KBDLLHOOKSTRUCT, LLKHF_INJECTED, LLKHF_UP, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_APP, WM_QUIT,
};

use crate::taskbar::keys::pressed;

mod legacy;
pub(crate) use legacy::restore_value;

// Keep the notch command and its status events in Crest. Only the implementation changes.
pub(crate) fn taskbar_keys(app: &AppHandle, on: bool, start: bool) -> &'static str {
    if start {
        restore_value();
    }
    apply(app, on)
}

// Names understood by Crest's existing router, which also handles its search shortcut.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Key {
    Number(u8, &'static str),
    Named(&'static str),
}

impl Key {
    fn dispatch(self, app: &AppHandle) {
        match self {
            Self::Number(n, mods) => pressed(app, &format!("n:{n}:{mods}")),
            Self::Named(name) => pressed(app, name),
        }
    }
}

const SHIFT: usize = 1;
const CTRL: usize = 2;
const ALT: usize = 4;
const CTRL_SHIFT: usize = CTRL | SHIFT;

// A bit per key, including overlapping presses. Windows calls the hook on the installing thread.
thread_local! {
    static HELD: Cell<u16> = const { Cell::new(0) };
}

fn slot(vk: u32) -> Option<u32> {
    match vk {
        0x30..=0x39 => Some(vk - 0x30),
        0x54 => Some(10), // T
        0x42 => Some(11), // B
        _ => None,
    }
}

fn shortcut(slot: u32, modifiers: usize) -> Option<Key> {
    match (slot, modifiers) {
        (0..=9, _) => {
            let mods = match modifiers {
                0 => "plain",
                SHIFT => "shift",
                CTRL => "ctrl",
                CTRL_SHIFT => "ctrlShift",
                ALT => "alt",
                _ => return None,
            };
            Some(Key::Number(if slot == 0 { 10 } else { slot as u8 }, mods))
        }
        (10, 0) => Some(Key::Named("apps:1")),
        (10, SHIFT) => Some(Key::Named("apps:-1")),
        (11, 0) => Some(Key::Named("tray")),
        _ => None,
    }
}

fn down(key: VIRTUAL_KEY) -> bool {
    unsafe { GetAsyncKeyState(i32::from(key.0)) < 0 }
}

fn modifiers() -> Option<usize> {
    (down(VK_LWIN) || down(VK_RWIN)).then(|| {
        (usize::from(down(VK_SHIFT)) * SHIFT) | (usize::from(down(VK_CONTROL)) * CTRL) | (usize::from(down(VK_MENU)) * ALT)
    })
}

// A neutral press prevents Windows from treating the release of Win as a tap on Start.
fn neutral_press() -> [INPUT; 2] {
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0xE8), dwFlags: flags, ..Default::default() } },
    };
    [key(Default::default()), key(KEYEVENTF_KEYUP)]
}

fn consume(event: &KBDLLHOOKSTRUCT, mods: impl FnOnce() -> Option<usize>, post: impl FnOnce(u32, usize) -> bool) -> bool {
    if event.flags.contains(LLKHF_INJECTED) {
        return false;
    }
    let Some(slot) = slot(event.vkCode) else { return false };
    let bit = 1 << slot;
    let held = HELD.get();
    if held & bit != 0 {
        // Swallow repeats and the matching release even if Win came up first.
        if event.flags.contains(LLKHF_UP) {
            HELD.set(held & !bit);
        }
        return true;
    }
    if event.flags.contains(LLKHF_UP) {
        return false;
    }
    let Some(mods) = mods() else { return false };
    if shortcut(slot, mods).is_none() || !post(slot, mods) {
        return false;
    }
    HELD.set(held | bit);
    true
}

unsafe extern "system" fn keyboard(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: for HC_ACTION Windows supplies a KBDLLHOOKSTRUCT for the duration of this call.
        let event = unsafe { &*(lp.0 as *const KBDLLHOOKSTRUCT) };
        if consume(event, modifiers, |slot, mods| {
            // Defer all monitor lookup and Tauri work until after returning from the hook.
            if unsafe { PostThreadMessageW(GetCurrentThreadId(), WM_APP, WPARAM(mods), LPARAM(slot as isize)) }.is_err() {
                return false;
            }
            unsafe {
                SendInput(&neutral_press(), size_of::<INPUT>() as i32);
            }
            true
        }) {
            return LRESULT(1);
        }
    }
    unsafe { CallNextHookEx(None, code, wp, lp) }
}

struct Hook {
    id: u32,
    thread: JoinHandle<()>,
}

fn run(ready: mpsc::Sender<windows::core::Result<u32>>, dispatch: impl Fn(Key)) {
    crate::fork::meter::task("taskbar.keys");
    let mut msg = MSG::default();
    let hook = unsafe {
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        GetModuleHandleW(None).and_then(|module| SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard), Some(module.into()), 0))
    };
    let hook = match hook {
        Ok(hook) => hook,
        Err(error) => {
            let _ = ready.send(Err(error));
            return;
        }
    };
    if ready.send(Ok(unsafe { GetCurrentThreadId() })).is_ok() {
        while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {
            if msg.message == WM_APP {
                if let Some(key) = shortcut(msg.lParam.0 as u32, msg.wParam.0) {
                    dispatch(key);
                }
            }
        }
    }
    unsafe {
        let _ = UnhookWindowsHookEx(hook);
    }
}

impl Hook {
    fn start(dispatch: impl Fn(Key) + Send + 'static) -> Result<Self, String> {
        let (tx, rx) = mpsc::channel();
        let thread = std::thread::Builder::new().name("taskbar.keys".into()).spawn(move || run(tx, dispatch)).map_err(|e| e.to_string())?;
        let id = rx.recv().map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
        Ok(Self { id, thread })
    }

    fn stop(self) {
        if !self.thread.is_finished() {
            unsafe {
                let _ = PostThreadMessageW(self.id, WM_QUIT, WPARAM(0), LPARAM(0));
            }
        }
        let _ = self.thread.join();
    }
}

static HOOK: Mutex<Option<Hook>> = Mutex::new(None);

pub(crate) fn apply(app: &AppHandle, on: bool) -> &'static str {
    let mut hook = HOOK.lock().unwrap_or_else(|e| e.into_inner());
    if !on {
        if let Some(old) = hook.take() {
            old.stop();
        }
        return "off";
    }
    if hook.as_ref().is_none_or(|h| h.thread.is_finished()) {
        let app = app.clone();
        // Keep this thread pumping messages even when the main window is busy.
        match Hook::start(move |key| {
            let target = app.clone();
            let _ = app.run_on_main_thread(move || key.dispatch(&target));
        }) {
            Ok(new) => *hook = Some(new),
            Err(error) => {
                eprintln!("taskbar: could not install Windows shortcuts: {error}");
                return "failed";
            }
        }
    }
    "on"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_is_masked_with_one_neutral_press_and_release() {
        let [down, up] = neutral_press();
        assert!(down.r#type == INPUT_KEYBOARD && up.r#type == INPUT_KEYBOARD);
        // SAFETY: both entries are keyboard inputs.
        let (down, up) = unsafe { (down.Anonymous.ki, up.Anonymous.ki) };
        assert_eq!(down.wVk, VIRTUAL_KEY(0xE8));
        assert_eq!(up.wVk, down.wVk);
        assert_eq!(down.dwFlags.0, 0);
        assert_eq!(up.dwFlags, KEYEVENTF_KEYUP);
    }

    #[test]
    fn only_the_bars_53_shortcuts_match() {
        let map = |vk, mods| slot(vk).and_then(|s| shortcut(s, mods));
        assert_eq!(map(b'2' as u32, 0), Some(Key::Number(2, "plain")));
        assert_eq!(map(b'0' as u32, ALT), Some(Key::Number(10, "alt")));
        assert_eq!(map(b'9' as u32, CTRL_SHIFT), Some(Key::Number(9, "ctrlShift")));
        assert_eq!(map(b'T' as u32, SHIFT), Some(Key::Named("apps:-1")));
        assert_eq!(map(b'T' as u32, 0), Some(Key::Named("apps:1")));
        assert_eq!(map(b'B' as u32, 0), Some(Key::Named("tray")));
        assert_eq!(map(b'B' as u32, CTRL), None);
        assert_eq!(map(b'2' as u32, CTRL | ALT), None);
        assert_eq!(map(0x62, 0), None); // numpad 2
        let count: usize = (0..256).map(|vk| (0..8).filter(|&m| map(vk, m).is_some()).count()).sum();
        assert_eq!(count, 53);
    }

    #[test]
    fn overlapping_keys_fire_once_and_own_their_releases_even_after_win_is_up() {
        let mut posted = Vec::new();
        let mut event = |digit: u8, up, mods| {
            let mut k = KBDLLHOOKSTRUCT { vkCode: digit.into(), ..Default::default() };
            if up {
                k.flags = LLKHF_UP;
            }
            consume(&k, || mods, |slot, flags| {
                posted.push(shortcut(slot, flags).unwrap());
                true
            })
        };
        assert!(!event(b'2', false, None));
        assert!(!event(b'2', true, Some(0)));
        assert!(event(b'2', false, Some(0)));
        assert!(event(b'3', false, Some(SHIFT)));
        assert!(event(b'2', false, None));
        assert!(event(b'2', true, None));
        assert!(event(b'3', true, None));
        assert!(!event(b'2', false, None));
        assert_eq!(posted, [Key::Number(2, "plain"), Key::Number(3, "shift")]);
    }

    #[test]
    fn injected_unrelated_and_undeliverable_keys_pass_through() {
        let mut k = KBDLLHOOKSTRUCT { vkCode: 0x32, flags: LLKHF_INJECTED, ..Default::default() };
        assert!(!consume(&k, || unreachable!(), |_, _| unreachable!()));
        k.flags = Default::default();
        assert!(!consume(&k, || Some(0), |_, _| false));
        assert_eq!(HELD.get(), 0);
        k.vkCode = 0xE8;
        assert!(!consume(&k, || unreachable!(), |_, _| unreachable!()));
    }

    #[test]
    #[ignore = "installs the Windows keyboard hook briefly on the calling desktop"]
    fn hook_starts_dispatches_and_stops_twice() {
        for _ in 0..2 {
            let (tx, rx) = mpsc::channel();
            let hook = Hook::start(move |key| { let _ = tx.send(key); }).unwrap();
            unsafe { PostThreadMessageW(hook.id, WM_APP, WPARAM(0), LPARAM(2)).unwrap(); }
            let key = rx.recv_timeout(std::time::Duration::from_secs(2));
            hook.stop();
            assert_eq!(key.unwrap(), Key::Number(2, "plain"));
            assert!(matches!(rx.try_recv(), Err(mpsc::TryRecvError::Disconnected)));
        }
    }
}
