//! Windows monitor controls shared by Overview, the hardware buttons and the screen panel.
pub(crate) mod cli;
pub(crate) mod desktop;
mod device;
mod topology;

pub(crate) use desktop::shortcut;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    mpsc, LazyLock, Mutex, MutexGuard,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use topology::{layout, Screen};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, HMONITOR, MONITORINFOEXW};
pub(crate) type Choices = HashMap<String, Vec<u32>>;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
struct Permission {
    exclude: bool,
    color: bool,
    input: bool,
    power: bool,
    associated: bool,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Config {
    enabled: bool,
    delay_ms: u64,
    tray_wheel: bool,
    permissions: HashMap<String, Permission>,
    excluded_models: Vec<String>,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Disk {
    blocked: HashSet<String>,
    choices: HashMap<String, Choices>,
    exclusions: HashSet<String>,
    models: Vec<String>,
}
#[derive(Default)]
struct Settings {
    config: Config,
    disk: Disk,
    file: Option<std::path::PathBuf>,
    workers: HashMap<String, mpsc::SyncSender<Job>>,
}
impl Settings {
    fn blocked(&self, s: &Screen) -> bool {
        self.disk.blocked.contains(&s.id) || self.disk.exclusions.contains(&s.id) || self.disk.models.contains(&s.model)
    }
    fn save(&self) -> Result<(), String> {
        let file = self.file.as_ref().ok_or("failed")?;
        crate::write_atomic(file, &serde_json::to_vec(&self.disk).map_err(|_| "failed")?).map_err(|_| "failed".into())
    }
}
static STATE: LazyLock<Mutex<Settings>> = LazyLock::new(Default::default);
// Keep the window runtime out of the hardware state. In particular a read-only
// inventory must work in console tools without loading Tauri's GUI resources.
static APP: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();
fn state() -> MutexGuard<'static, Settings> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}
pub(crate) fn enabled() -> bool {
    state().config.enabled
}
/// Keep the original path when off, except when an exclusion or interrupted
/// scan must still protect the hardware from every caller, including Overview.
pub(super) fn managed() -> bool {
    let s = state();
    s.config.enabled || s.file.is_none() || !s.disk.blocked.is_empty() || !s.disk.exclusions.is_empty() || !s.disk.models.is_empty()
}
pub(crate) fn init(app: AppHandle) {
    let mut st = state();
    let _ = APP.set(app.clone());
    if let Ok(dir) = crate::portable::local_data_dir(&app) {
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("screen-controls.json");
        if let Ok(bytes) = std::fs::read(&file) {
            match serde_json::from_slice(&bytes) {
                Ok(disk) => st.disk = disk,
                Err(_) => {
                    eprintln!("Unusable screen controls cache, disabling DDC");
                    return;
                }
            }
        }
        st.file = Some(file);
    }
    drop(st);
    tauri::async_runtime::spawn(cli::serve());
}

pub(crate) fn notify(event: &str, payload: Value) {
    if let Some(app) = APP.get() {
        let _ = app.emit_to("notch", event, payload);
    }
}
static GENERATION: AtomicU64 = AtomicU64::new(0);
static CHANGING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub(crate) fn changed() {
    let n = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    CHANGING.store(true, Ordering::SeqCst);
    // Keep the worker until an outstanding driver call returns, even when
    // Windows reports several changes for the same dock. Retire only old IDs.
    let delay = Duration::from_millis(state().config.delay_ms.clamp(250, 15000));
    std::thread::spawn(move || {
        std::thread::sleep(delay);
        while crate::standby::settling() && GENERATION.load(Ordering::SeqCst) == n {
            std::thread::sleep(Duration::from_millis(300));
        }
        if GENERATION.load(Ordering::SeqCst) == n {
            CHANGING.store(false, Ordering::SeqCst);
            if let Ok(now) = layout() {
                state().workers.retain(|id, _| now.screens.iter().any(|s| &s.id == id));
            }
            if enabled() {
                if let Some(app) = APP.get() {
                    let _ = app.emit("screen://topology", ());
                }
            }
        }
    });
}

#[derive(Clone, Debug)]
struct Op {
    key: String,
    value: Option<u32>,
    confirm: bool,
    legacy: bool,
}
impl Op {
    fn read(key: &str) -> Self {
        Self { key: key.into(), value: None, confirm: false, legacy: false }
    }
    fn slider(&self) -> bool {
        self.value.is_some() && matches!(self.key.as_str(), "brightness" | "contrast" | "volume")
    }
}
type Reply = Result<Value, String>;
struct Job {
    op: Op,
    generation: u64,
    deadline: Instant,
    reply: mpsc::Sender<Reply>,
}
struct Ticket {
    rx: mpsc::Receiver<Reply>,
    deadline: Instant,
}
impl Ticket {
    fn wait(self) -> Reply {
        self.rx.recv_timeout(self.deadline.saturating_duration_since(Instant::now())).map_err(|_| "timeout")?
    }
}
fn enqueue(id: &str, op: Op) -> Result<Ticket, String> {
    if crate::standby::settling() || CHANGING.load(Ordering::SeqCst) {
        return Err("busy".into());
    }
    if !matches!(id.len(), 24 | 49) || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("invalid".into());
    }
    let mut st = state();
    if st.workers.len() >= 64 && !st.workers.contains_key(id) {
        return Err("busy".into());
    }
    let sender = st.workers.entry(id.to_owned()).or_insert_with(|| {
        let (tx, rx) = mpsc::sync_channel(128);
        let key = id.to_owned();
        std::thread::spawn(move || {
            use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
            let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
            run(rx, |op, generation| {
                let s = layout()?.screens.into_iter().find(|s| s.id == key).ok_or("disconnected")?;
                if !s.internal && state().file.is_none() {
                    return Err("denied".into());
                }
                if generation != GENERATION.load(Ordering::SeqCst) {
                    return Err("disconnected".into());
                }
                let value = device::execute(&s, op)?;
                if op.key != "rotation" && generation != GENERATION.load(Ordering::SeqCst) {
                    return Err("disconnected".into());
                }
                if op.value.is_some() && enabled() {
                    if let Some(a) = APP.get() {
                        let _ = a.emit("screen://changed", json!({"id":key,"setting":op.key,"value":value}));
                    }
                    if op.legacy {
                        notify("screen://manual", json!({"id":key,"value":value}));
                    }
                }
                Ok(value)
            });
            if com {
                unsafe { CoUninitialize() }
            }
        });
        tx
    });
    let (reply, rx) = mpsc::channel();
    let deadline = Instant::now() + Duration::from_secs(if op.key == "probe" { 20 } else { 4 });
    sender.try_send(Job { op, generation: GENERATION.load(Ordering::SeqCst), deadline, reply }).map_err(|_| "busy")?;
    Ok(Ticket { rx, deadline })
}

// One consumer per output. Never abandon a blocked driver call to start a second
// one on the same display. Expired and obsolete writes die before reaching I/O.
fn run(rx: mpsc::Receiver<Job>, mut perform: impl FnMut(&Op, u64) -> Reply) {
    let mut next = None;
    let mut failures: HashMap<String, (u8, Instant)> = HashMap::new();
    while let Some(mut job) = next.take().or_else(|| rx.recv().ok()) {
        if job.op.slider() {
            let until = Instant::now() + Duration::from_millis(35);
            while let Ok(new) = rx.recv_timeout(until.saturating_duration_since(Instant::now())) {
                if !new.op.slider() || new.op.key != job.op.key || new.op.legacy != job.op.legacy {
                    next = Some(new);
                    break;
                }
                let _ = job.reply.send(Err("superseded".into()));
                job = new;
            }
        }
        let current = || job.generation == GENERATION.load(Ordering::SeqCst) && !crate::standby::settling();
        let key = &job.op.key;
        let result = if Instant::now() >= job.deadline {
            Err("timeout".into())
        } else if !current() {
            Err("disconnected".into())
        } else if failures.get(key).is_some_and(|(n, t)| *n >= 3 && t.elapsed() < super::RETRY) {
            Err("busy".into())
        } else {
            let result = perform(&job.op, job.generation);
            if result.is_ok() {
                failures.remove(key);
            } else if matches!(result.as_ref().err().map(String::as_str), Some("unsupported" | "failed" | "timeout")) {
                let item = failures.entry(key.clone()).or_insert((0, Instant::now()));
                item.0 = item.0.saturating_add(1);
                item.1 = Instant::now();
            }
            if current() || key == "rotation" {
                result
            } else {
                Err("disconnected".into())
            }
        };
        let _ = job.reply.send(result);
    }
}

pub(super) fn legacy(handle: isize, value: Option<u8>) -> Option<u8> {
    let s = layout().ok()?.screens.into_iter().find(|s| s.handle == handle)?;
    let op = Op { legacy: true, value: value.map(u32::from), ..Op::read("brightness") };
    enqueue(&s.id, op).ok()?.wait().ok()?.as_u64().map(|n| n as u8)
}
pub(super) fn poll() -> HashMap<(isize, usize), u8> {
    let Ok(layout) = layout() else { return HashMap::new() };
    let reads: Vec<_> = layout
        .screens
        .into_iter()
        .filter(|s| !s.internal && !s.blocked)
        .filter_map(|s| Some((s.handle, enqueue(&s.id, Op { legacy: true, ..Op::read("brightness") }).ok()?)))
        .collect();
    reads.into_iter().filter_map(|(h, r)| Some(((h, 0), r.wait().ok()?.as_u64()? as u8))).collect()
}
pub(super) fn external(handle: isize, value: u8) {
    if !enabled() {
        return;
    }
    if let Some(s) = layout().ok().and_then(|l| l.screens.into_iter().find(|s| s.handle == handle && !s.blocked)) {
        notify("screen://external", json!({"id":s.id,"value":value}));
        if let Some(app) = APP.get() {
            let _ = app.emit("screen://changed", json!({"id":s.id,"setting":"brightness","value":value}));
        }
    }
}

async fn request(id: String, op: Op) -> Reply {
    let ticket = enqueue(&id, op)?;
    tauri::async_runtime::spawn_blocking(move || ticket.wait()).await.map_err(|_| "failed")?
}
#[tauri::command]
pub(crate) async fn screen_current(window: tauri::WebviewWindow) -> Result<String, String> {
    let handle = super::notch_monitor(&window).ok_or("disconnected")?;
    screen_list().await?.into_iter().find(|s| s.handle == handle && !s.blocked).map(|s| s.id).ok_or_else(|| "disconnected".into())
}
#[tauri::command]
pub(crate) async fn screen_list() -> Result<Vec<Screen>, String> {
    tauri::async_runtime::spawn_blocking(|| layout().map(|l| l.screens)).await.map_err(|_| "failed")?
}
#[tauri::command]
pub(crate) async fn screen_get(id: String, setting: String) -> Reply {
    request(id, Op::read(&setting)).await
}
#[tauri::command]
pub(crate) async fn screen_set(id: String, setting: String, value: u32, confirm: bool) -> Reply {
    if setting == "probe" {
        return Err("invalid".into());
    }
    request(id, Op { key: setting, value: Some(value), confirm, legacy: false }).await
}
#[tauri::command]
pub(crate) async fn screen_probe(id: String, confirm: bool) -> Reply {
    request(id, Op { confirm, ..Op::read("probe") }).await
}
#[tauri::command]
pub(crate) fn screen_choices(id: String) -> Choices {
    state().disk.choices.get(&id).cloned().unwrap_or_default()
}
#[tauri::command]
pub(crate) fn screen_clear_block(id: String) -> Result<(), String> {
    let mut s = state();
    s.disk.blocked.remove(&id);
    s.save()
}
#[tauri::command]
pub(crate) async fn screen_confirm_rotation(id: String, keep: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || topology::finish(Some(&id), None, keep)).await.map_err(|_| "failed")?
}
#[tauri::command]
pub(crate) async fn screen_configure(config: Config) -> Result<(), String> {
    let wheel = config.enabled && config.tray_wheel;
    let exclusions_changed = {
        let mut s = state();
        let excluded = config.permissions.iter().filter(|(_, p)| p.exclude).map(|(id, _)| id.clone()).collect::<HashSet<_>>();
        let dirty = s.disk.exclusions != excluded || s.disk.models != config.excluded_models;
        s.disk.exclusions = excluded;
        s.disk.models = config.excluded_models.clone();
        s.config = config;
        if dirty {
            s.save()?;
        }
        dirty
    };
    if exclusions_changed {
        if let Some(app) = APP.get() {
            let _ = app.emit("screen://topology", ());
        }
    }
    desktop::wheel(wheel);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn simulated_drag_keeps_last_and_respects_read_barriers() {
        let (tx, rx) = mpsc::sync_channel(64);
        let mut replies = Vec::new();
        for v in (0..50).map(Some).chain([None, Some(12)]) {
            let (reply, r) = mpsc::channel();
            tx.send(Job { generation: 0, deadline: Instant::now() + Duration::from_secs(3), reply, op: Op { value: v, ..Op::read("brightness") } })
                .unwrap();
            replies.push(r);
        }
        drop(tx);
        let mut actual = vec![];
        run(rx, |op, _| {
            actual.push(op.value);
            Ok(json!(op.value))
        });
        assert_eq!(actual, [Some(49), None, Some(12)]);
        assert_eq!(replies[0].recv().unwrap(), Err("superseded".into()));
    }

    #[test]
    fn stale_expired_and_unresponsive_requests_are_filtered_before_io() {
        let (tx, rx) = mpsc::sync_channel(10);
        let now = Instant::now();
        let (reply, replies) = mpsc::channel();
        for (generation, ttl, key) in [
            (12, 1, "contrast"),
            (0, 0, "contrast"),
            (0, 1, "contrast"),
            (0, 1, "contrast"),
            (0, 1, "contrast"),
            (0, 1, "contrast"),
            (0, 1, "brightness"),
        ] {
            tx.send(Job { generation, deadline: now + Duration::from_secs(ttl), reply: reply.clone(), op: Op::read(key) }).unwrap();
        }
        drop(tx);
        drop(reply);
        let mut count = 0;
        run(rx, |op, _| {
            count += 1;
            if op.key == "brightness" {
                Ok(json!(55))
            } else {
                Err("unsupported".into())
            }
        });
        let results: Vec<_> = replies.into_iter().collect();
        assert_eq!(count, 4);
        assert_eq!(results[0], Err("disconnected".into()));
        assert_eq!(results[1], Err("timeout".into()));
        assert_eq!(results[5], Err("busy".into()));
        assert_eq!(results[6], Ok(json!(55)));
    }

    #[test]
    fn permission_cache_never_grants_write_access_by_itself() {
        let mut settings = Settings::default();
        settings.config.enabled = true;
        let mut s = Screen {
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
        settings.disk.choices.insert("a".into(), HashMap::from([("power".into(), vec![1, 4])]));
        let mut op = Op { key: "power".into(), value: Some(4), confirm: true, legacy: false };
        assert!(device::check(&settings, &s, &op).is_err());
        settings.config.permissions.entry("a".into()).or_default().power = true;
        assert!(device::check(&settings, &s, &op).is_ok());
        op.confirm = false;
        assert!(device::check(&settings, &s, &op).is_err());
        op.confirm = true;
        op.value = Some(3);
        assert!(device::check(&settings, &s, &op).is_err());
        s.internal = true;
        assert!(device::check(&settings, &s, &Op::read("volume")).is_err());
        s.internal = false;
        let legacy = Op { legacy: true, ..Op::read("brightness") };
        s.ambiguous = true;
        assert!(device::check(&settings, &s, &legacy).is_err());
        s.ambiguous = false;
        settings.disk.blocked.insert("a".into());
        assert!(device::check(&settings, &s, &legacy).is_err());
        settings.disk.blocked.clear();
        settings.disk.models.push("m".into());
        assert!(device::check(&settings, &s, &legacy).is_err());
    }

    #[test]
    #[ignore = "read only Windows metadata on a real desktop, no DDC or WMI calls"]
    fn desktop_inventory() {
        let now = layout().expect("Windows desktop layout");
        assert!(!now.screens.is_empty());
        let ids: HashSet<_> = now.screens.iter().map(|s| &s.id).collect();
        assert_eq!(ids.len(), now.screens.len());
        for screen in now.screens {
            println!(
                "primary={} internal={} ambiguous={} blocked={} rotation={}",
                screen.primary, screen.internal, screen.ambiguous, screen.blocked, screen.rotation
            );
            let result = json!(screen);
            assert!(result.get("port").is_none() && result.get("handle").is_none());
        }
    }
}
