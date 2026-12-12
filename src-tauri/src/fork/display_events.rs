//! Wakes crest's display loop (display.rs `spawn`) when a window changes, instead of every 400 ms. These are heard:
//! - the window in front, from any app, Crest's own windows included (maximizing a window brings it to the front again);
//! - a window minimized or restored from its button;
//! - a window shown or hidden while it is maximized or covers its monitor: one behind the window in front can decide the rule;
//! - the end of a move or resize by hand, Crest's own windows included (the floating timer dragged to another monitor);
//! - from the shell hook: a window made, destroyed, activated or moved to another monitor, and a window entering or leaving
//!   full screen, which Windows tells the shell of whether it is in front or not.
//!
//! Every move of the window in front is not heard: a hook on them, even for that window's process alone, also hears each move of
//! the pointer over it. The loop polls instead while that is the one change it would miss (`sized`): a maximized window in front
//! with a rule for maximized windows, which a restore from its button or the keyboard changes; and while a reading needs the
//! pointer (a bar kept up over a full-screen app while the pointer is on it) or the screen is off (`park`).
//!
//! The hooks run on a thread of their own, which only wakes the loop; the loop reads and decides as before. A burst of events
//! is read at most every `GAP`.
//!
//! Adapted from PixelPerch (MIT).

use std::cell::Cell;
use std::time::{Duration, Instant};

use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetAncestor, GetDesktopWindow, GetMessageW, GetWindowRect, IsZoomed,
    RegisterClassW, RegisterShellHookWindow, RegisterWindowMessageW, TranslateMessage, CHILDID_SELF, EVENT_OBJECT_HIDE,
    EVENT_OBJECT_SHOW, EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MOVESIZEEND,
    GA_PARENT, MSG, OBJID_WINDOW, WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS, WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_POPUP,
};

use crate::screen_policy::{Behavior, Context, Rules};

/// The least time between two readings.
const GAP: Duration = Duration::from_millis(100);

/// The shell hook's codes that wake the loop, without the high bit (`HSHELL_RUDEAPPACTIVATED` is an activation with it).
const CREATED: u32 = 1; // HSHELL_WINDOWCREATED
const DESTROYED: u32 = 2; // HSHELL_WINDOWDESTROYED
const ACTIVATED: u32 = 4; // HSHELL_WINDOWACTIVATED
const REPLACED: u32 = 13; // HSHELL_WINDOWREPLACED
const MONITOR: u32 = 16; // HSHELL_MONITORCHANGED
/// A window entering and leaving full screen. Undocumented; seen on Windows 11 for a window made to cover its monitor and back.
const FULLSCREEN_ENTER: u32 = 0x35;
const FULLSCREEN_EXIT: u32 = 0x36;

thread_local! {
    /// On the hooks' thread: the shell hook's message.
    static SHELLHOOK: Cell<u32> = const { Cell::new(0) };
    /// On the display loop's thread: when its last reading began.
    static LAST: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// Starts the hooks on their own thread. The loop reads once as soon as they are set.
pub fn start() {
    let spawned = std::thread::Builder::new().name("display-events".into()).spawn(|| {
        crate::fork::meter::task("display-events");
        let own = WINEVENT_OUTOFCONTEXT;
        let others = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
        let hooks = unsafe {
            [
                SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(on_event), 0, 0, own),
                SetWinEventHook(EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND, None, Some(on_event), 0, 0, others),
                SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_HIDE, None, Some(on_event), 0, 0, others),
                SetWinEventHook(EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZEEND, None, Some(on_event), 0, 0, own),
            ]
        };
        if hooks.iter().any(|hook| hook.is_invalid()) {
            eprintln!("display events: a WinEvent hook failed");
        }
        if !unsafe { shell_hook() } {
            eprintln!("display events: no shell hook, full screen is heard only when the window in front changes");
        }
        crate::display::wake();
        let mut msg = MSG::default();
        // Out-of-context hooks and the shell hook are delivered through this thread's messages.
        while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {
            unsafe {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    });
    if let Err(e) = spawned {
        eprintln!("display events: no thread ({e}), the notch follows nothing");
    }
}

/// A hidden window that hears the shell hook. Top-level, never shown or activated.
unsafe fn shell_hook() -> bool {
    unsafe {
        let Ok(instance) = GetModuleHandleW(None) else { return false };
        let class = WNDCLASSW { lpfnWndProc: Some(shell_proc), hInstance: instance.into(), lpszClassName: w!("HolmletDisplayEvents"), ..Default::default() };
        RegisterClassW(&class);
        let Ok(window) = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            w!("HolmletDisplayEvents"),
            w!(""),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(instance.into()),
            None,
        ) else {
            return false;
        };
        SHELLHOOK.set(RegisterWindowMessageW(w!("SHELLHOOK")));
        RegisterShellHookWindow(window).as_bool()
    }
}

unsafe extern "system" fn shell_proc(window: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let hook = SHELLHOOK.get();
    if hook != 0 && msg == hook {
        if shell_wakes(wparam.0 as u32) {
            crate::display::wake();
        }
        return LRESULT(0);
    }
    unsafe { DefWindowProcW(window, msg, wparam, lparam) }
}

/// Whether a shell hook code changes what the loop reads: not a title redrawn or a window flashing, which come often. Pure.
fn shell_wakes(code: u32) -> bool {
    matches!(code & 0x7FFF, CREATED | DESTROYED | ACTIVATED | REPLACED | MONITOR | FULLSCREEN_ENTER | FULLSCREEN_EXIT)
}

/// The display loop's wait: until a window event or `display::wake`, or `poll` while a reading needs polling (`sized`, the screen
/// off, a bar kept up by the pointer). Then no reading comes less than `GAP` after the last one began.
pub fn park(poll: Duration, sized: bool) {
    match wait(crate::standby::asleep(), crate::taskbar::front::kept_up(), sized, poll) {
        Some(timeout) => std::thread::park_timeout(timeout),
        None => std::thread::park(),
    }
    LAST.with(|last| {
        let rest = rest(last.get().map(|at| at.elapsed()));
        if !rest.is_zero() {
            std::thread::sleep(rest);
        }
        last.set(Some(Instant::now()));
    });
}

/// A maximized window in front (`context`) while a rule acts on maximized windows: restoring it from its button or the keyboard
/// changes what the notch does, and no event tells it. Pure.
pub fn sized(rules: &Rules, context: Context) -> bool {
    let acts = rules.maximized != Behavior::Normal || rules.apps.iter().any(|a| a.maximized.is_some_and(|b| b != Behavior::Normal));
    acts && context == Context::Maximized
}

/// How long the loop waits without an event: `poll` while the screen is off (its return is not an event), while a bar is kept up
/// by the pointer alone, or while `sized`; otherwise for ever. Pure.
fn wait(asleep: bool, kept_up: bool, sized: bool, poll: Duration) -> Option<Duration> {
    (asleep || kept_up || sized).then_some(poll)
}

/// How long to hold a reading back, `since` the last one began. Pure.
fn rest(since: Option<Duration>) -> Duration {
    since.map_or(Duration::ZERO, |since| GAP.saturating_sub(since))
}

unsafe extern "system" fn on_event(_hook: HWINEVENTHOOK, event: u32, hwnd: HWND, object: i32, child: i32, _thread: u32, _time: u32) {
    let wake = match event {
        EVENT_SYSTEM_FOREGROUND | EVENT_SYSTEM_MINIMIZESTART | EVENT_SYSTEM_MINIMIZEEND | EVENT_SYSTEM_MOVESIZEEND => true,
        EVENT_OBJECT_SHOW | EVENT_OBJECT_HIDE => object == OBJID_WINDOW.0 && child == CHILDID_SELF as i32 && fills_or_maximized(hwnd),
        _ => false,
    };
    if wake {
        crate::display::wake();
    }
}

/// A top-level window that is maximized or covers its monitor.
fn fills_or_maximized(hwnd: HWND) -> bool {
    unsafe {
        if GetAncestor(hwnd, GA_PARENT) != GetDesktopWindow() {
            return false;
        }
        if IsZoomed(hwnd).as_bool() {
            return true;
        }
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL);
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        let mut frame = RECT::default();
        !monitor.is_invalid()
            && GetMonitorInfoW(monitor, &mut info).as_bool()
            && GetWindowRect(hwnd, &mut frame).is_ok()
            && covers(frame, info.rcMonitor)
    }
}

/// `frame` reaches every edge of `monitor`. Pure.
fn covers(frame: RECT, monitor: RECT) -> bool {
    frame.left <= monitor.left && frame.top <= monitor.top && frame.right >= monitor.right && frame.bottom >= monitor.bottom
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen_policy::AppRule;

    const POLL: Duration = Duration::from_millis(400);

    #[test]
    fn the_loop_polls_only_while_a_reading_needs_it() {
        assert_eq!(wait(false, false, false, POLL), None);
        assert_eq!(wait(true, false, false, POLL), Some(POLL), "screen off");
        assert_eq!(wait(false, true, false, POLL), Some(POLL), "a bar kept up by the pointer");
        assert_eq!(wait(false, false, true, POLL), Some(POLL), "a maximized window a rule acts on");
    }

    #[test]
    fn a_maximized_window_is_polled_only_when_a_rule_acts_on_it() {
        let none = Rules::default();
        assert!(!sized(&none, Context::Maximized));
        let line = Rules { maximized: Behavior::Line, ..Rules::default() };
        assert!(sized(&line, Context::Maximized));
        assert!(!sized(&line, Context::Desktop));
        let app = AppRule { name: "Code".into(), path: String::new(), maximized: Some(Behavior::Hide), borderless: None, exclusive: None };
        assert!(sized(&Rules { apps: vec![app], ..Rules::default() }, Context::Maximized));
    }

    #[test]
    fn titles_and_flashes_do_not_wake_the_loop() {
        for code in [CREATED, DESTROYED, ACTIVATED, 0x8004, REPLACED, MONITOR, FULLSCREEN_ENTER, FULLSCREEN_EXIT] {
            assert!(shell_wakes(code), "{code:#x}");
        }
        for code in [6, 0x8006, 5, 3] {
            assert!(!shell_wakes(code), "{code:#x}");
        }
    }

    #[test]
    fn readings_are_at_least_a_gap_apart() {
        assert_eq!(rest(None), Duration::ZERO, "the first reading waits for nothing");
        assert_eq!(rest(Some(Duration::from_millis(30))), Duration::from_millis(70));
        assert_eq!(rest(Some(Duration::from_secs(5))), Duration::ZERO);
    }

    #[test]
    fn a_window_counts_when_it_reaches_every_edge_of_its_monitor() {
        let monitor = RECT { left: 0, top: 0, right: 1920, bottom: 1080 };
        assert!(covers(monitor, monitor));
        assert!(covers(RECT { left: -8, top: -8, right: 1928, bottom: 1088 }, monitor));
        assert!(!covers(RECT { bottom: 1040, ..monitor }, monitor), "short of the taskbar");
        assert!(!covers(RECT { left: 1920, right: 3840, ..monitor }, monitor), "on the next monitor");
    }
}
