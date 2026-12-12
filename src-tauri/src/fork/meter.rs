//! The meter: what the app's own work costs, counted as it runs and read on demand.
//!
//! - Threads: CPU time and wake-ups (context switches) of every thread of the process, from the counters Windows keeps for each
//!   thread, under the name of the task that runs on it (`task`). The same for every process the app started, WebView2's first.
//! - Commands: how many times each command from the pages ran, and how long it held the thread that dispatched it, through
//!   `command`, which wraps the command handler. A command that is not async runs there whole, on the main thread; an async
//!   one only starts there, and the page measures its round trip (src/fork/meter/page.ts).
//!
//! Nothing runs between two reads: Windows keeps the thread counters, and a command costs one clock read and one map update.
//! The pages read it all with the `holmlet_meter` command: the measuring panel of a development build, and the scenarios that
//! measure the app.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The command that reads the meter: answered here, never passed on to the app's handler.
pub const READ: &str = "holmlet_meter";

type Invoke = tauri::ipc::Invoke<tauri::Wry>;

#[derive(Default, Clone, Copy)]
struct Tally {
    count: u64,
    total: Duration,
    max: Duration,
}

fn commands() -> &'static Mutex<HashMap<String, Tally>> {
    static COMMANDS: OnceLock<Mutex<HashMap<String, Tally>>> = OnceLock::new();
    COMMANDS.get_or_init(Default::default)
}

/// The meter's clock: readings carry the time since it started, so the panel turns two readings into rates.
fn clock() -> Instant {
    static START: OnceLock<Instant> = OnceLock::new();
    *START.get_or_init(Instant::now)
}

/// Names the calling thread after the task it runs, at the top of the task's thread: its CPU time and wake-ups are then shown
/// under that name. Windows keeps the name too, for debuggers and crash dumps.
pub fn task(name: &'static str) {
    #[cfg(windows)]
    windows_side::name_current(name);
    #[cfg(not(windows))]
    let _ = name;
}

/// The command handler, wrapped: counts and times every command, and answers `READ` and the Resources page's reading
/// (resources.rs) itself.
pub fn command(invoke: Invoke, handler: fn(Invoke) -> bool) -> bool {
    if invoke.message.command() == READ {
        invoke.resolver.resolve(read());
        return true;
    }
    if invoke.message.command() == super::resources::READ {
        invoke.resolver.resolve(super::resources::read());
        return true;
    }
    let name = invoke.message.command().to_owned();
    let started = Instant::now();
    let handled = handler(invoke);
    record(name, started.elapsed());
    handled
}

fn record(name: String, took: Duration) {
    let Ok(mut all) = commands().lock() else { return };
    let tally = all.entry(name).or_default();
    tally.count += 1;
    tally.total += took;
    tally.max = tally.max.max(took);
}

/// Everything the meter counted since the app started.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    /// Milliseconds on the meter's clock: two readings' difference is the time their counters cover.
    at_ms: f64,
    cores: usize,
    /// CPU cycles in a millisecond at the processor's rated speed, to turn cycles into time (0 when unknown).
    cycles_per_ms: f64,
    threads: Vec<ThreadReading>,
    processes: Vec<ProcessReading>,
    commands: Vec<CommandReading>,
    /// The graphics processors, the economical one first (fork/gpu.rs), as `name` and the LUID's "high,low".
    gpus: Vec<(String, String)>,
}

impl Reading {
    /// The ids of the app's process and of every process it started.
    pub(crate) fn pids(&self) -> Vec<u32> {
        self.processes.iter().map(|p| p.pid).collect()
    }
}

// Filled on Windows only.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadReading {
    id: u32,
    /// The task's name (`task`), else the name the thread was given when it started, else empty.
    name: String,
    /// CPU time as Windows charges it, by whole clock ticks (15.6 ms): exact over minutes, coarse over a second.
    cpu_ms: f64,
    /// CPU cycles the thread ran: exact over any span.
    cycles: u64,
    wakeups: u64,
}

// Filled on Windows only.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessReading {
    pid: u32,
    parent: u32,
    name: String,
    /// What the process is to the app: "app" for its own, WebView2's "browser", "renderer", "gpu-process",
    /// "utility NetworkService"…, a guard's flag ("taskbar-guard", "osd-guard"), from its command line; empty for the tools
    /// the app runs.
    role: String,
    cpu_ms: f64,
    cycles: u64,
    wakeups: u64,
    threads: u32,
    /// Memory in KB: the private working set (Task Manager's Memory column), the whole working set, and the private
    /// bytes committed (in RAM or in the page file).
    private_working_set_kb: u64,
    working_set_kb: u64,
    private_kb: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandReading {
    name: String,
    count: u64,
    total_ms: f64,
    max_ms: f64,
}

pub fn read() -> Reading {
    let at_ms = clock().elapsed().as_secs_f64() * 1000.0;
    let commands = commands()
        .lock()
        .map(|all| {
            all.iter()
                .map(|(name, t)| CommandReading {
                    name: name.clone(),
                    count: t.count,
                    total_ms: t.total.as_secs_f64() * 1000.0,
                    max_ms: t.max.as_secs_f64() * 1000.0,
                })
                .collect()
        })
        .unwrap_or_default();
    #[cfg(windows)]
    let ((threads, processes), cycles_per_ms) = (windows_side::threads_and_processes(), windows_side::cycles_per_ms());
    #[cfg(not(windows))]
    let (threads, processes, cycles_per_ms) = (Vec::new(), Vec::new(), 0.0);
    static GPUS: OnceLock<Vec<(String, String)>> = OnceLock::new();
    let gpus = GPUS.get_or_init(|| crate::fork::gpu::adapters().into_iter().map(|a| (a.name, format!("{},{}", a.luid.0, a.luid.1))).collect()).clone();
    Reading { at_ms, cores: std::thread::available_parallelism().map_or(1, |n| n.get()), cycles_per_ms, threads, processes, commands, gpus }
}

#[cfg(windows)]
mod windows_side {
    use super::{ProcessReading, ThreadReading};
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::sync::{Mutex, OnceLock};
    use windows::core::{w, HSTRING};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_DWORD};
    use windows::Win32::Foundation::{CloseHandle, LocalFree, HLOCAL};
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, GetCurrentProcessId, GetCurrentThread, GetCurrentThreadId, GetThreadDescription, OpenThread, SetThreadDescription,
        THREAD_QUERY_LIMITED_INFORMATION,
    };

    /// SYSTEM_PROCESS_INFORMATION, as NtQuerySystemInformation writes it on 64-bit Windows (256 bytes), followed by one
    /// `ThreadEntry` per thread.
    #[allow(dead_code)]
    #[repr(C)]
    struct ProcessEntry {
        next_entry_offset: u32,
        number_of_threads: u32,
        working_set_private_size: i64,
        hard_fault_count: u32,
        number_of_threads_high_watermark: u32,
        cycle_time: u64,
        create_time: i64,
        user_time: i64,
        kernel_time: i64,
        image_name_length: u16,
        image_name_maximum_length: u16,
        image_name_buffer: *const u16,
        base_priority: i32,
        unique_process_id: usize,
        inherited_from_unique_process_id: usize,
        handle_count: u32,
        session_id: u32,
        unique_process_key: usize,
        peak_virtual_size: usize,
        virtual_size: usize,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_page_count: usize,
        read_operation_count: i64,
        write_operation_count: i64,
        other_operation_count: i64,
        read_transfer_count: i64,
        write_transfer_count: i64,
        other_transfer_count: i64,
    }

    /// SYSTEM_THREAD_INFORMATION (80 bytes on 64-bit Windows).
    #[allow(dead_code)]
    #[repr(C)]
    struct ThreadEntry {
        kernel_time: i64,
        user_time: i64,
        create_time: i64,
        wait_time: u32,
        start_address: usize,
        unique_process: usize,
        unique_thread: usize,
        priority: i32,
        base_priority: i32,
        context_switches: u32,
        thread_state: u32,
        wait_reason: u32,
    }

    #[cfg(target_pointer_width = "64")]
    const _: () = assert!(std::mem::size_of::<ProcessEntry>() == 256 && std::mem::size_of::<ThreadEntry>() == 80);

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQuerySystemInformation(class: u32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationProcess(process: *mut c_void, class: u32, info: *mut c_void, length: u32, returned: *mut u32) -> i32;
    }

    const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;

    /// A process's command line, read the way Task Manager reads it (UNICODE_STRING at the head of the buffer).
    fn command_line(pid: u32) -> Option<String> {
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
        let mut buffer: Vec<u64> = vec![0; 1024];
        let mut written = 0u32;
        let mut status = unsafe {
            NtQueryInformationProcess(handle.0, PROCESS_COMMAND_LINE_INFORMATION, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, &mut written)
        };
        if status == STATUS_INFO_LENGTH_MISMATCH {
            buffer.resize(written as usize / 8 + 2, 0);
            status = unsafe {
                NtQueryInformationProcess(handle.0, PROCESS_COMMAND_LINE_INFORMATION, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, &mut written)
            };
        }
        let _ = unsafe { CloseHandle(handle) };
        if status < 0 {
            return None;
        }
        let base = buffer.as_ptr().cast::<u8>();
        // SAFETY: the buffer starts with the UNICODE_STRING, whose text lies in the same buffer.
        let (length, text) = unsafe { (*base.cast::<u16>(), *base.add(8).cast::<*const u16>()) };
        let end = buffer.as_ptr() as usize + buffer.len() * 8;
        if text.is_null() || (text as usize) < base as usize || text as usize + usize::from(length) > end {
            return None;
        }
        Some(String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, usize::from(length) / 2) }))
    }

    /// What a process started by the app is, from its command line: WebView2's process type (`--type=`, with the
    /// service of a utility process), "browser" for WebView2's main process, a guard's flag (the app's own exe started with
    /// `--taskbar-guard` or `--osd-guard`, main.rs), or empty.
    pub(super) fn role_of(name: &str, command_line: &str) -> String {
        let arg = |key: &str| command_line.split_whitespace().find_map(|a| a.trim_matches('"').strip_prefix(key).map(str::to_owned));
        let guard = || command_line.split_whitespace().find_map(|a| a.strip_prefix("--").filter(|flag| flag.ends_with("-guard")).map(str::to_owned));
        match arg("--type=") {
            Some(kind) if kind == "utility" => match arg("--utility-sub-type=") {
                Some(sub) => format!("utility {}", sub.rsplit('.').next().unwrap_or(&sub)),
                None => kind,
            },
            Some(kind) => kind,
            None if name.eq_ignore_ascii_case("msedgewebview2.exe") => "browser".to_owned(),
            None => guard().unwrap_or_default(),
        }
    }

    /// Roles by process id, with the process's creation time: a reused id is read again.
    fn roles() -> &'static Mutex<HashMap<u32, (i64, String)>> {
        static ROLES: OnceLock<Mutex<HashMap<u32, (i64, String)>>> = OnceLock::new();
        ROLES.get_or_init(Default::default)
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn QueryThreadCycleTime(thread: *mut c_void, cycles: *mut u64) -> i32;
    }

    /// The processor's rated speed, from the registry (`~MHz`), in cycles per millisecond: thread cycles are counted at that rate.
    pub(super) fn cycles_per_ms() -> f64 {
        static RATE: OnceLock<f64> = OnceLock::new();
        *RATE.get_or_init(|| {
            let mut mhz = 0u32;
            let mut size = 4u32;
            let status = unsafe {
                RegGetValueW(
                    HKEY_LOCAL_MACHINE,
                    w!(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0"),
                    w!("~MHz"),
                    RRF_RT_REG_DWORD,
                    None,
                    Some((&mut mhz as *mut u32).cast()),
                    Some(&mut size),
                )
            };
            if status.is_ok() { f64::from(mhz) * 1000.0 } else { 0.0 }
        })
    }

    const SYSTEM_PROCESS_INFORMATION: u32 = 5;
    const STATUS_INFO_LENGTH_MISMATCH: i32 = 0xC000_0004_u32 as i32;

    /// Thread names by thread id: the tasks' own (`task`) and those read from Windows.
    fn names() -> &'static Mutex<HashMap<u32, String>> {
        static NAMES: OnceLock<Mutex<HashMap<u32, String>>> = OnceLock::new();
        NAMES.get_or_init(Default::default)
    }

    pub(super) fn name_current(name: &'static str) {
        let id = unsafe { GetCurrentThreadId() };
        let _ = unsafe { SetThreadDescription(GetCurrentThread(), &HSTRING::from(name)) };
        if let Ok(mut names) = names().lock() {
            names.insert(id, name.to_owned());
        }
    }

    /// A thread's CPU cycles, and the name it was given when it started (Rust's named threads, tokio's) when `describe` asks.
    fn cycles_and_name(id: u32, describe: bool) -> (u64, Option<String>) {
        let Ok(handle) = (unsafe { OpenThread(THREAD_QUERY_LIMITED_INFORMATION, false, id) }) else { return (0, None) };
        let mut cycles = 0u64;
        if unsafe { QueryThreadCycleTime(handle.0, &mut cycles) } == 0 {
            cycles = 0;
        }
        let name = if describe { described(handle) } else { None };
        let _ = unsafe { CloseHandle(handle) };
        (cycles, name)
    }

    fn described(handle: windows::Win32::Foundation::HANDLE) -> Option<String> {
        let text = unsafe { GetThreadDescription(handle) };
        let text = text.ok()?;
        let name = unsafe { text.to_string() }.ok();
        unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
        name.filter(|n| !n.is_empty())
    }

    struct Process {
        pid: u32,
        parent: u32,
        created: i64,
        name: String,
        cpu: u64,
        cycles: u64,
        switches: u64,
        thread_count: u32,
        private_working_set: u64,
        working_set: u64,
        private: u64,
        threads: Vec<(u32, i64, u64, u32)>,
    }

    /// Every process on the system, with its threads' counters (id, creation time, CPU time in 100 ns, context switches).
    fn processes() -> Option<Vec<Process>> {
        // u64 for the alignment the entries need.
        let mut buffer: Vec<u64> = vec![0; 1 << 17];
        let mut written = 0u32;
        for _ in 0..4 {
            let status = unsafe {
                NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, &mut written)
            };
            if status == STATUS_INFO_LENGTH_MISMATCH {
                buffer.resize((written as usize + (1 << 16)) / 8 + 1, 0);
                continue;
            }
            if status < 0 {
                return None;
            }
            return Some(parse(&buffer, written as usize, unsafe { GetCurrentProcessId() }));
        }
        None
    }

    fn parse(buffer: &[u64], written: usize, own: u32) -> Vec<Process> {
        let base = buffer.as_ptr().cast::<u8>();
        let size = (buffer.len() * 8).min(written.max(1));
        let mut all = Vec::new();
        let mut offset = 0usize;
        while offset + std::mem::size_of::<ProcessEntry>() <= size {
            // SAFETY: the entry lies inside the buffer (checked above) and is 8-aligned: Windows aligns every entry.
            let entry = unsafe { &*base.add(offset).cast::<ProcessEntry>() };
            let first = offset + std::mem::size_of::<ProcessEntry>();
            let count = entry.number_of_threads as usize;
            let pid = entry.unique_process_id as u32;
            let mut threads = Vec::new();
            let (mut cpu, mut switches) = (0u64, 0u64);
            for i in 0..count {
                let at = first + i * std::mem::size_of::<ThreadEntry>();
                if at + std::mem::size_of::<ThreadEntry>() > size {
                    break;
                }
                // SAFETY: inside the buffer, checked just above.
                let t = unsafe { &*base.add(at).cast::<ThreadEntry>() };
                let time = (t.kernel_time + t.user_time).max(0) as u64;
                cpu += time;
                switches += u64::from(t.context_switches);
                if pid == own {
                    threads.push((t.unique_thread as u32, t.create_time, time, t.context_switches));
                }
            }
            let name = if entry.image_name_buffer.is_null() {
                String::new()
            } else {
                // SAFETY: Windows points the name into the same buffer, `image_name_length` bytes long.
                let chars = unsafe { std::slice::from_raw_parts(entry.image_name_buffer, usize::from(entry.image_name_length) / 2) };
                String::from_utf16_lossy(chars)
            };
            // Only the app's own process keeps its threads one by one: the others count as a whole.
            all.push(Process {
                pid,
                parent: entry.inherited_from_unique_process_id as u32,
                created: entry.create_time,
                name,
                cpu,
                cycles: entry.cycle_time,
                switches,
                thread_count: entry.number_of_threads,
                private_working_set: entry.working_set_private_size.max(0) as u64,
                working_set: entry.working_set_size as u64,
                private: entry.pagefile_usage as u64,
                threads,
            });
            if entry.next_entry_offset == 0 {
                break;
            }
            offset += entry.next_entry_offset as usize;
        }
        all
    }

    /// The app's own threads, and the processes it started and theirs (WebView2's, the command-line tools it runs).
    pub(super) fn threads_and_processes() -> (Vec<ThreadReading>, Vec<ProcessReading>) {
        let Some(all) = processes() else { return (Vec::new(), Vec::new()) };
        let own = unsafe { GetCurrentProcessId() };
        let Some(me) = all.iter().find(|p| p.pid == own) else { return (Vec::new(), Vec::new()) };

        // The process tree from the app down. A parent id can belong to a later process that reused it: a child is older than it.
        let mut tree: Vec<&Process> = vec![me];
        let mut seen: HashSet<u32> = HashSet::from([own]);
        let mut i = 0;
        while i < tree.len() {
            let parent = tree[i];
            for child in all.iter().filter(|p| p.parent == parent.pid && p.created >= parent.created) {
                if seen.insert(child.pid) {
                    tree.push(child);
                }
            }
            i += 1;
        }
        let mut roles = roles().lock().unwrap_or_else(|e| e.into_inner());
        roles.retain(|pid, _| seen.contains(pid));
        let processes = tree
            .iter()
            .map(|p| ProcessReading {
                pid: p.pid,
                parent: p.parent,
                name: p.name.clone(),
                role: if p.pid == own {
                    "app".to_owned()
                } else {
                    match roles.get(&p.pid) {
                        Some((created, role)) if *created == p.created => role.clone(),
                        _ => {
                            let role = command_line(p.pid).map(|c| role_of(&p.name, &c)).unwrap_or_default();
                            roles.insert(p.pid, (p.created, role.clone()));
                            role
                        }
                    }
                },
                cpu_ms: p.cpu as f64 / 10_000.0,
                cycles: p.cycles,
                wakeups: p.switches,
                threads: p.thread_count,
                private_working_set_kb: p.private_working_set / 1024,
                working_set_kb: p.working_set / 1024,
                private_kb: p.private / 1024,
            })
            .collect();

        let alive: HashSet<u32> = me.threads.iter().map(|t| t.0).collect();
        let main = me.threads.iter().min_by_key(|t| t.1).map(|t| t.0);
        let mut names = names().lock().unwrap_or_else(|e| e.into_inner());
        names.retain(|id, _| alive.contains(id));
        let threads = me
            .threads
            .iter()
            .map(|&(id, _, cpu, switches)| {
                let (cycles, described) = cycles_and_name(id, !names.contains_key(&id));
                if let Some(name) = described {
                    names.insert(id, name);
                }
                let name = match names.get(&id) {
                    Some(name) => name.clone(),
                    None if Some(id) == main => "main".to_owned(),
                    None => String::new(),
                };
                ThreadReading { id, name, cpu_ms: cpu as f64 / 10_000.0, cycles, wakeups: u64::from(switches) }
            })
            .collect();
        (threads, processes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_are_counted_and_timed() {
        record("meter_test_command".into(), Duration::from_millis(3));
        record("meter_test_command".into(), Duration::from_millis(1));
        let reading = read();
        let c = reading.commands.iter().find(|c| c.name == "meter_test_command").expect("counted");
        assert_eq!(c.count, 2);
        assert!((c.total_ms - 4.0).abs() < 0.01);
        assert!((c.max_ms - 3.0).abs() < 0.01);
    }

    /// What counting adds to each command: `cargo test --release --lib meter_cost -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn meter_cost() {
        let names: Vec<String> = (0..40).map(|i| format!("command_{i}")).collect();
        let n = 1_000_000u32;
        let started = Instant::now();
        for i in 0..n {
            let name = names[i as usize % names.len()].as_str().to_owned();
            let t = Instant::now();
            record(name, t.elapsed());
        }
        println!("{:.0} ns per command", started.elapsed().as_secs_f64() * 1e9 / f64::from(n));
    }

    #[cfg(windows)]
    #[test]
    fn webview2_processes_are_named_by_their_role() {
        use windows_side::role_of;
        let exe = r#""C:\Program Files (x86)\Microsoft\EdgeWebView\Application\msedgewebview2.exe""#;
        assert_eq!(role_of("msedgewebview2.exe", &format!("{exe} --embedded-browser-webview=1 --webview-exe-name=Holmlet.exe")), "browser");
        assert_eq!(role_of("msedgewebview2.exe", &format!("{exe} --type=renderer --renderer-client-id=5")), "renderer");
        assert_eq!(role_of("msedgewebview2.exe", &format!("{exe} --type=gpu-process")), "gpu-process");
        assert_eq!(
            role_of("msedgewebview2.exe", &format!("{exe} --type=utility --utility-sub-type=network.mojom.NetworkService")),
            "utility NetworkService"
        );
        assert_eq!(role_of("agy.exe", "agy -p /usage"), "");
        assert_eq!(role_of("Holmlet.exe", r#""C:\Apps\Holmlet\Holmlet.exe" --taskbar-guard 4242"#), "taskbar-guard");
        assert_eq!(role_of("Holmlet.exe", r#""C:\Apps\Holmlet\Holmlet.exe" --osd-guard 4242"#), "osd-guard");
    }

    #[test]
    fn readings_move_forward() {
        let first = read().at_ms;
        std::thread::sleep(Duration::from_millis(5));
        assert!(read().at_ms > first);
    }

    #[cfg(windows)]
    #[test]
    fn a_named_task_shows_its_cpu_time_and_wakeups() {
        let worker = std::thread::spawn(|| {
            task("meter-test");
            for _ in 0..5 {
                let until = Instant::now() + Duration::from_millis(20);
                while Instant::now() < until {
                    std::hint::spin_loop();
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            read()
        });
        let reading = worker.join().unwrap();
        let thread = reading.threads.iter().find(|t| t.name == "meter-test").expect("the task's thread is named");
        assert!(thread.cpu_ms >= 30.0, "cpu {} ms", thread.cpu_ms);
        assert!(thread.wakeups >= 5, "wakeups {}", thread.wakeups);
        // About 100 ms of spinning, counted in cycles at the rated speed.
        assert!(reading.cycles_per_ms > 0.0);
        let spun = thread.cycles as f64 / reading.cycles_per_ms;
        assert!((60.0..300.0).contains(&spun), "{spun} ms from cycles");
        let own = reading.processes.first().expect("the app's own process comes first");
        assert_eq!(own.pid, std::process::id());
        assert!(own.cpu_ms >= thread.cpu_ms);
        assert!(reading.threads.iter().any(|t| t.name == "main"));
        assert_eq!(own.role, "app");
        assert!(own.private_working_set_kb > 0 && own.working_set_kb >= own.private_working_set_kb && own.private_kb > 0);
    }
}
