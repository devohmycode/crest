//! Wakes crest's media thread (media.rs) when Windows reports a change to its media sessions, instead of every 400 ms: a
//! session added or gone and Windows' current one (on the manager), then the title and cover, the play state and the timeline
//! (on each session). The thread still reads and picks the session as before; it only sleeps until there is something to
//! read, or until one of its own timers is due (a cover read again, the position sent again while lyrics show).
//! A manager that stops answering (an Explorer restart) sends nothing more, so a quiet one is asked every `HEALTH` whether
//! it still answers; one that doesn't is handed back to the thread, which asks for a new one.
//!
//! Adapté de PixelPerch (MIT).

use std::sync::{Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant};

use windows::Foundation::TypedEventHandler;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session, GlobalSystemMediaTransportControlsSessionManager as Manager,
};

/// How long the events of one change are let in before the sessions are read, once: a new track brings its title, cover,
/// play state and timeline as separate events.
const SETTLE: Duration = Duration::from_millis(50);
/// How often a quiet manager is asked whether it still answers.
const HEALTH: Duration = Duration::from_secs(30);

/// A change waiting to be read, and the wait for one.
struct Signal {
    changed: Mutex<bool>,
    ready: Condvar,
}

impl Signal {
    const fn new() -> Self {
        Self { changed: Mutex::new(false), ready: Condvar::new() }
    }

    fn raise(&self) {
        *self.changed.lock().unwrap_or_else(PoisonError::into_inner) = true;
        self.ready.notify_all();
    }

    /// Waits for a change, then `settle` for the rest of it; or until `deadline`; or, every `health`, until `alive` says no.
    /// True when a change came. A change raised before the call counts: none is lost between two waits.
    fn wait(&self, deadline: Option<Instant>, settle: Duration, health: Duration, mut alive: impl FnMut() -> bool) -> bool {
        let mut check = Instant::now() + health;
        let mut changed = self.changed.lock().unwrap_or_else(PoisonError::into_inner);
        while !*changed {
            let now = Instant::now();
            if deadline.is_some_and(|d| now >= d) {
                return false;
            }
            if now >= check {
                drop(changed);
                if !alive() {
                    return false;
                }
                check = Instant::now() + health;
                changed = self.changed.lock().unwrap_or_else(PoisonError::into_inner);
                continue;
            }
            let until = deadline.map_or(check, |d| d.min(check));
            changed = self.ready.wait_timeout(changed, until - now).unwrap_or_else(PoisonError::into_inner).0;
        }
        drop(changed);
        std::thread::sleep(settle);
        *self.changed.lock().unwrap_or_else(PoisonError::into_inner) = false;
        true
    }
}

static SIGNAL: Signal = Signal::new();

/// Something the media thread reads has changed: a session event, or a choice of the page (the pinned app, lyrics on screen).
pub fn wake() {
    SIGNAL.raise();
}

/// The manager and the sessions followed, with the tokens of their events.
#[derive(Default)]
pub struct Watch {
    manager: Option<(Manager, [i64; 2])>,
    sessions: Vec<(Session, [i64; 3])>,
}

impl Watch {
    /// Follows `manager`'s sessions, then waits for one of them to change or for the first of `timers`. Returns at once
    /// without a manager, so the thread asks for one.
    pub fn wait(&mut self, manager: Option<&Manager>, timers: impl IntoIterator<Item = Option<Duration>>) {
        let Some(manager) = manager else {
            self.forget();
            return;
        };
        self.follow(manager);
        let deadline = timers.into_iter().flatten().min().map(|d| Instant::now() + d);
        SIGNAL.wait(deadline, SETTLE, HEALTH, || manager.GetSessions().is_ok());
    }

    /// Subscribes to a new manager and to sessions not followed yet; lets go of the sessions that are gone.
    fn follow(&mut self, manager: &Manager) {
        if self.manager.as_ref().is_none_or(|(m, _)| m != manager) {
            self.forget();
            let tokens = [
                manager.SessionsChanged(&TypedEventHandler::new(|_, _| on_event())),
                manager.CurrentSessionChanged(&TypedEventHandler::new(|_, _| on_event())),
            ];
            self.manager = Some((manager.clone(), tokens.map(|t| t.unwrap_or(0))));
        }
        let list: Vec<Session> = manager.GetSessions().map(|l| l.into_iter().collect()).unwrap_or_default();
        let mut gone = std::mem::take(&mut self.sessions);
        for session in list {
            let followed = match gone.iter().position(|(s, _)| *s == session) {
                Some(i) => gone.swap_remove(i),
                None => {
                    let tokens = subscribe(&session);
                    (session, tokens)
                }
            };
            self.sessions.push(followed);
        }
        gone.iter().for_each(unsubscribe);
    }

    fn forget(&mut self) {
        std::mem::take(&mut self.sessions).iter().for_each(unsubscribe);
        if let Some((manager, [sessions, current])) = self.manager.take() {
            let _ = manager.RemoveSessionsChanged(sessions);
            let _ = manager.RemoveCurrentSessionChanged(current);
        }
    }
}

fn on_event() -> windows::core::Result<()> {
    wake();
    Ok(())
}

fn subscribe(session: &Session) -> [i64; 3] {
    [
        session.MediaPropertiesChanged(&TypedEventHandler::new(|_, _| on_event())),
        session.PlaybackInfoChanged(&TypedEventHandler::new(|_, _| on_event())),
        session.TimelinePropertiesChanged(&TypedEventHandler::new(|_, _| on_event())),
    ]
    .map(|t| t.unwrap_or(0))
}

fn unsubscribe((session, [properties, playback, timeline]): &(Session, [i64; 3])) {
    let _ = session.RemoveMediaPropertiesChanged(*properties);
    let _ = session.RemovePlaybackInfoChanged(*playback);
    let _ = session.RemoveTimelinePropertiesChanged(*timeline);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    const LONG: Duration = Duration::from_secs(60);
    const NO_SETTLE: Duration = Duration::ZERO;

    #[test]
    fn a_change_raised_before_the_wait_is_not_lost() {
        let signal = Signal::new();
        signal.raise();
        let started = Instant::now();
        assert!(signal.wait(None, NO_SETTLE, LONG, || true));
        assert!(started.elapsed() < Duration::from_secs(1));
        // Read once: the next wait sleeps until its deadline.
        assert!(!signal.wait(Some(Instant::now() + Duration::from_millis(30)), NO_SETTLE, LONG, || true));
    }

    #[test]
    fn a_change_from_another_thread_wakes_the_wait() {
        let signal = Arc::new(Signal::new());
        let raiser = Arc::clone(&signal);
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            raiser.raise();
        });
        let started = Instant::now();
        assert!(signal.wait(Some(Instant::now() + LONG), NO_SETTLE, LONG, || true));
        assert!(started.elapsed() < Duration::from_secs(5));
        thread.join().unwrap();
    }

    #[test]
    fn changes_during_the_settle_are_read_with_the_first() {
        let signal = Arc::new(Signal::new());
        let raiser = Arc::clone(&signal);
        signal.raise();
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            raiser.raise();
        });
        assert!(signal.wait(None, Duration::from_millis(100), LONG, || true));
        thread.join().unwrap();
        assert!(!signal.wait(Some(Instant::now()), NO_SETTLE, LONG, || true), "the second change was folded into the first");
    }

    #[test]
    fn a_timer_ends_the_wait_without_a_change() {
        let signal = Signal::new();
        let started = Instant::now();
        assert!(!signal.wait(Some(started + Duration::from_millis(80)), NO_SETTLE, LONG, || true));
        assert!(started.elapsed() >= Duration::from_millis(80));
    }

    #[test]
    fn a_quiet_manager_is_checked_and_one_that_no_longer_answers_ends_the_wait() {
        let signal = Signal::new();
        let mut asked = 0;
        let started = Instant::now();
        let changed = signal.wait(None, NO_SETTLE, Duration::from_millis(20), || {
            asked += 1;
            asked < 3
        });
        assert!(!changed);
        assert_eq!(asked, 3);
        assert!(started.elapsed() >= Duration::from_millis(60));
    }
}
