//! What the Resources page of the settings measures: the meter's reading (meter.rs: every process the app started, with its
//! role, memory and CPU, and the app's threads by task), and the graphics processor's share of each of those processes,
//! Task Manager's way: the time each engine kind ran for it, and its dedicated and shared graphics memory.
//!
//! Read only while that page is open, every 2 s, through the meter's command wrapper (`READ`), as the meter is.

use serde::Serialize;

/// The command the Resources page reads: answered by the meter's wrapper (meter.rs `command`), never passed on.
pub const READ: &str = "holmlet_resources";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resources {
    meter: super::meter::Reading,
    /// The processes of the reading that use the graphics processor, each once.
    gpu: Vec<GpuUse>,
}

/// One process's use of the graphics processors (all of them together).
#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GpuUse {
    pid: u32,
    /// Per engine kind ("3D", "Copy", "VideoDecode"…) its engines' utilization summed, in percent.
    engines: Vec<(String, f64)>,
    /// Graphics memory in KB: on the card, and in the computer's memory shared with it.
    dedicated_kb: u64,
    shared_kb: u64,
}

pub fn read() -> Resources {
    let meter = super::meter::read();
    #[cfg(windows)]
    let gpu = windows_side::read(&meter.pids());
    #[cfg(not(windows))]
    let gpu = Vec::new();
    Resources { meter, gpu }
}

/// The process id in a counter instance's name ("pid_1234_luid_0x0_0x1_phys_0_eng_0_engtype_3D"). Pure.
fn pid_of(instance: &str) -> Option<u32> {
    instance.strip_prefix("pid_")?.split('_').next()?.parse().ok()
}

/// The engine kind at the end of a GPU Engine instance's name. Pure.
fn kind_of(instance: &str) -> Option<&str> {
    instance.rsplit_once("engtype_").map(|(_, kind)| kind).filter(|k| !k.is_empty())
}

/// The use of each process of `pids` from the three counters' (instance, value) lists: engine utilization in percent, and
/// dedicated and shared memory in bytes. Processes with nothing on the graphics processor are left out. Pure.
fn gpu_use(engines: &[(String, f64)], dedicated: &[(String, f64)], shared: &[(String, f64)], pids: &[u32]) -> Vec<GpuUse> {
    let mut all: Vec<GpuUse> = Vec::new();
    // The process's place in `all`, added on its first counter; None for a process that is not one of `pids`.
    let entry = |all: &mut Vec<GpuUse>, pid: u32| -> Option<usize> {
        if !pids.contains(&pid) {
            return None;
        }
        Some(match all.iter().position(|u| u.pid == pid) {
            Some(i) => i,
            None => {
                all.push(GpuUse { pid, ..Default::default() });
                all.len() - 1
            }
        })
    };
    for (name, value) in engines {
        let (Some(pid), Some(kind)) = (pid_of(name), kind_of(name)) else { continue };
        let Some(i) = entry(&mut all, pid) else { continue };
        let kinds = &mut all[i].engines;
        match kinds.iter_mut().find(|(k, _)| k == kind) {
            Some((_, sum)) => *sum += value.max(0.0),
            None => kinds.push((kind.to_owned(), value.max(0.0))),
        }
    }
    for (list, dedicated_side) in [(dedicated, true), (shared, false)] {
        for (name, bytes) in list {
            let Some(pid) = pid_of(name) else { continue };
            let Some(i) = entry(&mut all, pid) else { continue };
            let kb = (bytes.max(0.0) / 1024.0) as u64;
            if dedicated_side {
                all[i].dedicated_kb += kb;
            } else {
                all[i].shared_kb += kb;
            }
        }
    }
    all.retain(|u| u.dedicated_kb + u.shared_kb > 0 || u.engines.iter().any(|(_, v)| *v > 0.0));
    all
}

#[cfg(windows)]
mod windows_side {
    use super::{gpu_use, GpuUse};
    use crate::system::Pdh;
    use std::sync::Mutex;
    use windows::core::w;

    /// The query, opened at the first reading and kept: utilization is a rate between two collections.
    struct Query(Option<Pdh>);
    // Used only under the mutex.
    unsafe impl Send for Query {}

    static QUERY: Mutex<Option<Query>> = Mutex::new(None);

    pub(super) fn read(pids: &[u32]) -> Vec<GpuUse> {
        let mut guard = QUERY.lock().unwrap_or_else(|e| e.into_inner());
        let query = guard.get_or_insert_with(|| {
            Query(Pdh::open(&[
                w!("\\GPU Engine(*)\\Utilization Percentage"),
                w!("\\GPU Process Memory(*)\\Dedicated Usage"),
                w!("\\GPU Process Memory(*)\\Shared Usage"),
            ]))
        });
        match query.0.as_ref().filter(|q| q.collect()) {
            Some(pdh) => gpu_use(&pdh.read(0), &pdh.read(1), &pdh.read(2), pids),
            None => Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(name: &str, value: f64) -> (String, f64) {
        (name.to_owned(), value)
    }

    #[test]
    fn instances_name_their_process_and_engine_kind() {
        assert_eq!(pid_of("pid_1234_luid_0x00000000_0x0000E8BE_phys_0_eng_0_engtype_3D"), Some(1234));
        assert_eq!(pid_of("pid_88_luid_0x00000000_0x0000E8BE_phys_0"), Some(88));
        assert_eq!(pid_of("_Total"), None);
        assert_eq!(kind_of("pid_1234_luid_0x0_0x1_phys_0_eng_3_engtype_VideoDecode"), Some("VideoDecode"));
        assert_eq!(kind_of("pid_1234_luid_0x0_0x1_phys_0"), None);
    }

    #[test]
    fn each_process_gets_its_engines_by_kind_and_its_memory() {
        let engines = [
            c("pid_21_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 3.0),
            c("pid_21_luid_0x0_0x2_phys_0_eng_0_engtype_3D", 1.5), // the other graphics processor
            c("pid_21_luid_0x0_0x1_phys_0_eng_5_engtype_Copy", 4.0),
            c("pid_22_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 0.0),
            c("pid_99_luid_0x0_0x1_phys_0_eng_0_engtype_3D", 80.0), // a game
        ];
        let dedicated = [c("pid_21_luid_0x0_0x1_phys_0", 2048.0 * 1024.0), c("pid_99_luid_0x0_0x1_phys_0", 1e9)];
        let shared = [c("pid_21_luid_0x0_0x1_phys_0", 512.0 * 1024.0), c("pid_23_luid_0x0_0x1_phys_0", 0.0)];
        let got = gpu_use(&engines, &dedicated, &shared, &[21, 22, 23]);
        assert_eq!(
            got,
            vec![GpuUse { pid: 21, engines: vec![("3D".into(), 4.5), ("Copy".into(), 4.0)], dedicated_kb: 2048, shared_kb: 512 }]
        );
    }
}
