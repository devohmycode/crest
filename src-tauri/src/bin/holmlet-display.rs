//! Console client for the running Holmlet instance. No direct monitor access.
#[cfg(windows)]
#[path = "../notify_wire.rs"]
mod notify_wire;
use serde_json::{json, Value};

const HELP: &str = "holmlet-display [--json] COMMAND
  list
  capabilities ID
  get ID SETTING
  set ID SETTING VALUE [--confirm]
  up|down ID SETTING [STEP]
  profiles
  apply-profile PROFILE_ID
Brightness, contrast and volume use percentages. For color, input and power
use the decimal or hex code from capabilities. Rotation takes degrees.
Color, input, power and rotation require --confirm. Switching input can
remove the signal. After sleeping a monitor you may need its power button.";

fn number(s: &str) -> Result<u32, String> {
    s.strip_prefix("0x").map_or_else(|| s.parse(), |hex| u32::from_str_radix(hex, 16)).map_err(|_| "invalid".into())
}
fn parse(mut args: Vec<String>) -> Result<Value, String> {
    let confirm = args.iter().any(|a| a == "--confirm");
    args.retain(|a| a != "--confirm" && a != "--json");
    let parts: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut request = match parts.as_slice() {
        [op @ ("list" | "profiles")] => json!({"op":op}),
        [op @ ("capabilities" | "apply-profile"), id] => json!({"op":op,"id":id}),
        [op @ ("get" | "up" | "down"), id, key] => json!({"op":op,"id":id,"setting":key}),
        [op @ ("set" | "up" | "down"), id, key, v] => json!({"op":op,"id":id,"setting":key,"value":number(v)?}),
        _ => return Err("invalid".into()),
    };
    request["confirm"] = json!(confirm);
    Ok(request)
}
#[cfg(windows)]
fn call(request: Value) -> Result<Value, String> {
    use std::{
        io::{BufRead, BufReader, Read, Write},
        os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    };
    use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::SECURITY_IDENTIFICATION, System::Pipes::GetNamedPipeServerProcessId};
    let (session, sid) = notify_wire::identity().ok_or("unavailable")?;
    let name = format!(r"\\.\pipe\holmlet-display-{session}-{sid}");
    let mut pipe =
        std::fs::OpenOptions::new().read(true).write(true).security_qos_flags(SECURITY_IDENTIFICATION.0).open(name).map_err(|_| "unavailable")?;
    let mut pid = 0;
    unsafe { GetNamedPipeServerProcessId(HANDLE(pipe.as_raw_handle()), &mut pid) }.map_err(|_| "denied")?;
    let server = notify_wire::pid_token(pid).ok_or("denied")?;
    let own = notify_wire::own_token().ok_or("denied")?;
    if server.0 != own.0 || server.1 < own.1 {
        return Err("denied".into());
    }
    writeln!(pipe, "{request}").map_err(|_| "unavailable")?;
    let mut line = String::new();
    BufReader::new(pipe.take(2 * 1024 * 1024)).read_line(&mut line).map_err(|_| "failed")?;
    let reply: Value = serde_json::from_str(&line).map_err(|_| "failed")?;
    if let Some(err) = reply["error"].as_str() {
        return Err(err.to_owned());
    }
    Ok(reply["result"].clone())
}
#[cfg(not(windows))]
fn call(_: Value) -> Result<Value, String> {
    Err("unavailable".into())
}

fn status(s: &str) -> i32 {
    match s {
        "invalid" => 2,
        "unavailable" | "disabled" => 3,
        "denied" | "ambiguous" => 4,
        "unsupported" | "disconnected" => 5,
        "busy" | "timeout" => 6,
        "partial" | "unverified" => 7,
        _ => 1,
    }
}
fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.is_empty() || args.iter().any(|a| a == "--help" || a == "-h") {
        println!("{HELP}");
        return;
    }
    let compact = args.iter().any(|a| a == "--json");
    let result = parse(args).and_then(|msg| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(call(msg));
        });
        rx.recv_timeout(std::time::Duration::from_secs(40)).map_err(|_| "timeout")?
    });
    match result {
        Ok(v) => {
            if compact {
                println!("{v}")
            } else {
                println!("{v:#}")
            }
            if v["partial"] == true {
                std::process::exit(7)
            }
        }
        Err(e) => {
            if compact {
                eprintln!("{}", json!({"error":e}))
            } else {
                eprintln!("holmlet-display: {e}")
            }
            std::process::exit(status(&e));
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn args(s: &str) -> Result<Value, String> {
        parse(s.split_whitespace().map(str::to_owned).collect())
    }
    #[test]
    fn discrete_codes_and_confirmation() {
        let r = args("--json set external input 0x11 --confirm").unwrap();
        assert_eq!(r["value"], 17);
        assert_eq!(r["confirm"], true);
        assert_eq!(args("set external power 4").unwrap()["confirm"], false);
    }
    #[test]
    fn invalid_or_incomplete_arguments() {
        for s in ["list extra", "set id brightness -1", "up", "set id input 0xgg", "get id", "set id power"] {
            assert!(args(s).is_err())
        }
        assert_ne!(status("partial"), status("unavailable"));
    }
}
