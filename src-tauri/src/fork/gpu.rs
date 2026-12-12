//! The graphics processor WebView2 draws on. On a PC with two (a laptop's integrated one and its graphics card), Chromium
//! draws on the one Windows lists first, which can be the card. HOLMLET_GPU=economical asks WebView2 for the processor
//! Windows itself picks to save power instead (`--use-adapter-luid`, read by Chromium's GPU process), in every window's
//! browser arguments, before the first window opens; with one processor nothing changes.
//! It is not the default: measured on a laptop with an Intel chip and an RTX card, the Intel chip cost 43 % more CPU and
//! some 250 MB more memory while the notch opened and closed (its memory is the PC's), at the same frame times, while the
//! card stayed awake for other apps anyway. The bench records which processor WebView2 opened (scripts/bench/README.md).

/// A graphics processor as DXGI lists it, by Windows' power-saving preference (the economical one first).
#[derive(Debug, Clone, PartialEq)]
pub struct Adapter {
    pub name: String,
    /// The LUID's high and low parts, as Chromium's switch takes them ("high,low").
    pub luid: (i32, u32),
}

/// The hardware graphics processors, the economical one first; empty off Windows or when DXGI answers nothing.
#[cfg(windows)]
pub fn adapters() -> Vec<Adapter> {
    use windows::Win32::Graphics::Dxgi::{
        CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory6, DXGI_ADAPTER_FLAG_SOFTWARE, DXGI_GPU_PREFERENCE_MINIMUM_POWER,
    };
    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory6>() }) else { return Vec::new() };
    let mut out = Vec::new();
    for i in 0..16 {
        let Ok(adapter) = (unsafe { factory.EnumAdapterByGpuPreference::<IDXGIAdapter1>(i, DXGI_GPU_PREFERENCE_MINIMUM_POWER) }) else { break };
        let Ok(desc) = (unsafe { adapter.GetDesc1() }) else { continue };
        // The Basic Render Driver: Windows' software renderer, not a processor to choose.
        if desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
            continue;
        }
        let len = desc.Description.iter().position(|&c| c == 0).unwrap_or(desc.Description.len());
        out.push(Adapter { name: String::from_utf16_lossy(&desc.Description[..len]), luid: (desc.AdapterLuid.HighPart, desc.AdapterLuid.LowPart) });
    }
    out
}

#[cfg(not(windows))]
pub fn adapters() -> Vec<Adapter> {
    Vec::new()
}

/// The browser argument that asks for the economical processor: with HOLMLET_GPU=economical, and two processors or more.
pub fn argument(adapters: &[Adapter], choice: Option<&str>) -> Option<String> {
    if choice != Some("economical") || adapters.len() < 2 {
        return None;
    }
    let (high, low) = adapters[0].luid;
    Some(format!("--use-adapter-luid={high},{low}"))
}

/// The app's configuration, with the economical processor asked for in every window when HOLMLET_GPU=economical: they
/// share one WebView2 environment, whose browser arguments must be the same for all.
pub fn economical(mut context: tauri::Context<tauri::Wry>) -> tauri::Context<tauri::Wry> {
    let choice = std::env::var("HOLMLET_GPU").ok();
    if let Some(arg) = argument(&adapters(), choice.as_deref()) {
        for window in &mut context.config_mut().app.windows {
            window.additional_browser_args = Some(match window.additional_browser_args.take() {
                Some(args) if !args.trim().is_empty() => format!("{args} {arg}"),
                _ => arg.clone(),
            });
        }
    }
    context
}

#[cfg(test)]
mod tests {
    use super::*;

    fn adapter(name: &str, high: i32, low: u32) -> Adapter {
        Adapter { name: name.into(), luid: (high, low) }
    }

    #[test]
    fn the_economical_processor_is_asked_for_only_on_request_and_with_a_choice() {
        let two = [adapter("Intel(R) Graphics", 0, 61_234), adapter("NVIDIA GeForce", 0, 70_001)];
        let economical = Some("economical");
        assert_eq!(argument(&two, economical).as_deref(), Some("--use-adapter-luid=0,61234"));
        assert_eq!(argument(&two, None), None);
        assert_eq!(argument(&two, Some("default")), None);
        assert_eq!(argument(&two[..1], economical), None);
        assert_eq!(argument(&[], economical), None);
        assert_eq!(argument(&[adapter("a", -1, 5), adapter("b", 0, 6)], economical).as_deref(), Some("--use-adapter-luid=-1,5"));
    }

    #[cfg(windows)]
    #[test]
    fn this_pc_lists_its_processors() {
        let all = adapters();
        for a in &all {
            println!("{} {:?}", a.name, a.luid);
        }
        assert!(all.iter().all(|a| !a.name.is_empty()));
    }
}
