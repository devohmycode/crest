//! Same user/session ACL as notices, independent endpoint. Only the notch can
//! complete a request. Manual writes take the same path as the GUI.
use super::*;
use crate::{
    notices::{client_session, create_pipe, Descriptor},
    notify_wire,
};
use std::os::windows::io::AsRawHandle;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::windows::named_pipe::NamedPipeServer,
    sync::oneshot,
    time::timeout,
};
use windows::Win32::{Foundation::HANDLE, System::Pipes::GetNamedPipeClientProcessId};

static NEXT: AtomicU64 = AtomicU64::new(0);
static REQUESTS: LazyLock<Mutex<HashMap<u64, oneshot::Sender<Reply>>>> = LazyLock::new(Default::default);
#[tauri::command]
pub(crate) fn screen_reply(request: u64, result: Option<Value>, error: Option<String>) {
    if let Some(reply) = REQUESTS.lock().unwrap().remove(&request) {
        let _ = reply.send(match error {
            Some(e) => Err(e),
            None => Ok(result.unwrap_or_default()),
        });
    }
}
async fn route(mut msg: Value) -> Reply {
    if !enabled() {
        return Err("disabled".into());
    }
    let id = msg["id"].as_str().unwrap_or("").to_string();
    let setting = msg["setting"].as_str().unwrap_or("").to_owned();
    let op = msg["op"].as_str().ok_or("invalid")?.to_owned();
    if !matches!(op.as_str(), "profiles" | "list") && id.is_empty() {
        return Err("invalid".into());
    }
    let level = matches!(setting.as_str(), "brightness" | "contrast" | "volume");
    match op.as_str() {
        "list" => return Ok(json!(screen_list().await?)),
        "capabilities" => return Ok(json!(screen_choices(id))),
        "get" if !setting.is_empty() => return screen_get(id, setting).await,
        "up" | "down" if level => {
            let step = if msg["value"].is_null() { 5 } else { msg["value"].as_u64().ok_or("invalid")? };
            if !(1..=100).contains(&step) {
                return Err("invalid".into());
            }
            let current = screen_get(id.clone(), setting.clone()).await?.as_u64().ok_or("failed")?;
            msg["op"] = json!("set");
            msg["value"] = json!(if op == "up" { (current + step).min(100) } else { current.saturating_sub(step) });
        }
        "set" if (level || matches!(setting.as_str(), "color" | "input" | "power" | "rotation")) && msg["value"].is_u64() => {
            let value = msg["value"].as_u64().ok_or("invalid")?;
            if value > u16::MAX as u64 || (level && value > 100) || (setting == "rotation" && !matches!(value, 0 | 90 | 180 | 270)) {
                return Err("invalid".into());
            }
            if !level && msg["confirm"] != true {
                return Err("denied".into());
            }
        }
        "profiles" | "apply-profile" => {}
        _ => return Err("invalid".into()),
    }
    let request = NEXT.fetch_add(1, Ordering::Relaxed) + 1;
    let (send, recv) = oneshot::channel();
    REQUESTS.lock().unwrap().insert(request, send);
    notify("screen://cli", json!({"request":request,"op":msg["op"],"id":id,"setting":setting,"value":msg["value"],"confirm":msg["confirm"]==true}));
    let result = timeout(Duration::from_secs(30), recv).await;
    REQUESTS.lock().unwrap().remove(&request);
    result.map_err(|_| "timeout")?.map_err(|_| "failed")?
}
async fn handle(mut pipe: NamedPipeServer, session: u32, dispatch: impl AsyncFnOnce(Value) -> Reply) {
    let mut pid = 0;
    if client_session(&pipe) != Some(session) || unsafe { GetNamedPipeClientProcessId(HANDLE(pipe.as_raw_handle()), &mut pid) }.is_err() {
        return;
    }
    let (Some(client), Some(own)) = (notify_wire::pid_token(pid), notify_wire::own_token()) else { return };
    if client.0 != own.0 || client.1 < own.1 {
        return;
    }
    let mut buf = Vec::new();
    let mut reader = BufReader::new((&mut pipe).take(8192));
    if !matches!(timeout(Duration::from_secs(2), reader.read_until(b'\n', &mut buf)).await, Ok(Ok(_))) || !buf.ends_with(b"\n") {
        return;
    }
    let reply = match serde_json::from_slice::<Value>(&buf) {
        Ok(msg) if msg.is_object() => dispatch(msg).await,
        _ => Err("invalid".into()),
    };
    let mut bytes = match reply {
        Ok(result) => json!({"result":result}),
        Err(error) => json!({"error":error}),
    }
    .to_string()
    .into_bytes();
    bytes.push(b'\n');
    let _ = timeout(Duration::from_secs(2), pipe.write_all(&bytes)).await;
}
pub(crate) async fn serve() {
    let Some((session, sid)) = notify_wire::identity() else { return };
    let Some(descriptor) = Descriptor::for_user(&sid) else { return };
    let name = format!(r"\\.\pipe\holmlet-display-{session}-{sid}");
    let Ok(mut server) = create_pipe(&name, &descriptor, true) else { return };
    let permits = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
    loop {
        let Ok(permit) = permits.clone().acquire_owned().await else { return };
        let connected = server.connect().await.is_ok();
        let Ok(next) = create_pipe(&name, &descriptor, false) else { return };
        let pipe = std::mem::replace(&mut server, next);
        if connected {
            tauri::async_runtime::spawn(async move {
                handle(pipe, session, route).await;
                drop(permit);
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_pipe_transports_one_json_request_without_monitor_io() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let (session, sid) = notify_wire::identity().unwrap();
        let name = format!(r"\\.\pipe\holmlet-display-test-{session}-{}", std::process::id());
        let descriptor = Descriptor::for_user(&sid).unwrap();
        rt.block_on(async {
            let server = create_pipe(&name, &descriptor, true).unwrap();
            let client = tokio::task::spawn_blocking(move || {
                use std::io::{BufRead, Write};
                let mut pipe = std::fs::OpenOptions::new().read(true).write(true).open(name).unwrap();
                writeln!(pipe, "{}", json!({"op":"profiles"})).unwrap();
                let mut line = String::new();
                std::io::BufReader::new(pipe).read_line(&mut line).unwrap();
                serde_json::from_str::<Value>(&line).unwrap()
            });
            server.connect().await.unwrap();
            handle(server, session, async |msg| {
                assert_eq!(msg["op"], "profiles");
                Ok(json!([{"id":"desk","name":"Bureau"}]))
            })
            .await;
            assert_eq!(client.await.unwrap()["result"][0]["id"], "desk");
        });
    }
}
