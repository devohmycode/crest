# Screens on Windows

Open **Overview** and select the monitor next to the brightness slider. **Settings → Screens** controls which monitors and options appear. PowerToys is optional. Holmlet uses Windows brightness controls for the laptop panel and DDC/CI for supported external monitors.

## Getting started

1. On an external monitor, enable **DDC/CI** in its physical menu. If brightness is unavailable, try a direct HDMI or DisplayPort connection. Some docks, adapters and displays do not pass through every command.
2. Select **Identify** to put a number on each desktop. Rename the monitors in Settings. If two devices cannot be distinguished, confirm the association before restoring values. A cloned desktop with several physical targets is withheld from control. Switch Windows to Extend to address the monitors separately.
3. Move a slider to set a single screen. Turn on linking for a shared slider. Equal levels send the same percentage. Keeping the gaps preserves relative brightness, even after a screen hits 0 or 100. Exclude a screen from the group to keep its own slider independent.
4. Save the settings you want as a profile. A profile can include brightness, contrast, the monitor's speaker volume and an allowed colour preset. Disconnected screens retain their saved values. Review each result before retrying a failed change.

Hiding a card affects the panel. Excluding a monitor or model from communication stops hardware requests, including those from Overview. Disabling Screens keeps the original brightness controls available on non-excluded screens.

## Rules and quick access

A manual adjustment can temporarily override automatic changes. Next in priority are the foreground application, the schedule, the Windows colour theme and the startup profile. Rules apply independently to each setting on each monitor. Sunrise and sunset are calculated locally from the selected location. Pause automation to keep the current values.

Set keyboard shortcuts for the panel, profiles, brightness or a confirmed input change. The tray icon can optionally change brightness by the configured wheel increment. Add the brightness widget to Holmlet's taskbar to see the level on that bar's screen and open the panel.

## Advanced controls and recovery

Ordinary discovery uses Windows display metadata. Request a capability scan only on a monitor you intend to control. [Microsoft documents a rare crash during DDC/CI discovery](https://learn.microsoft.com/en-us/windows/powertoys/power-display#before-you-enable-power-display). Holmlet saves a marker before that request. After an interrupted scan, the affected monitor stays blocked until you explicitly clear the block. The cache and exclusion list are stored in `screen-controls.json` in the app's local data folder.

- Colour, input and power require separate permission on the target monitor. The available values come from the monitor. Custom names only change the labels. If colours look wrong, restore the previous preset or select it on the monitor.
- Switching input can interrupt control or leave a blank screen. Use the physical source selector to return to the original input. Waking a sleeping display may require its physical power button.
- A rotation preview reverts after 15 seconds unless confirmed. If the set of connected displays changes, Holmlet avoids applying an obsolete layout. Use Windows Display settings to correct the orientation in that case.
- A timeout does not guarantee that the hardware ignored the request. Check the physical state before retrying, especially for power or input.

## Command line

Start Holmlet with Screens enabled. Run `holmlet-display.exe` from the directory containing the application or add that directory to your PATH. In the Store package use the executable's full path under the package install location. Run it in the same Windows session and at the same elevation as Holmlet.

```powershell
$display = Join-Path (Get-Location) 'holmlet-display.exe'
$monitors = & $display list --json | ConvertFrom-Json
$monitors | Format-Table id, model, primary, internal, blocked
$id = ($monitors | Where-Object primary | Select-Object -First 1).id
& $display get $id brightness
& $display capabilities $id
& $display profiles
```

Use the stable ID from `list`. A monitor without a usable serial number may get a different ID after moving to another port. The `capabilities` command reads the cache without initiating a hardware scan.

| Command | Effect |
| --- | --- |
| `set ID brightness 65` | Set a percentage. Also accepts `contrast` and `volume`. |
| `up ID brightness 5` or `down ID volume 3` | Change a continuous level. The default step is five points. |
| `get ID SETTING` | Read a level, a discrete code or the rotation in degrees. |
| `set ID SETTING VALUE --confirm` | For `color`, `input` and `power`, use a supported decimal or hexadecimal code. For `rotation`, use 0, 90, 180 or 270 and confirm the preview in Holmlet. |
| `apply-profile PROFILE_ID` | Apply a saved profile by its ID from `profiles`. Check the per-setting results. |

Use `--json` for compact JSON. The client writes successful results to standard output and failures to standard error. A partially applied profile includes its results on standard output and exits with code 7.

| Exit code | Meaning |
| --- | --- |
| 0 | Completed |
| 1 | Operation failed |
| 2 | Invalid argument or value |
| 3 | Holmlet unavailable or Screens disabled |
| 4 | Permission denied or identity ambiguous |
| 5 | Unsupported control or disconnected monitor |
| 6 | Busy or timeout |
| 7 | Partial result or hardware state unverified |
