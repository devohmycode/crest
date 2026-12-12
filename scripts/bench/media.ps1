# The bench's music scenario: plays a tone in a loop through Windows' own media player, which shows Windows a media
# session ("Holmlet bench"), as a music app would. Silent by default (-Volume 0 to 1). Runs until it is stopped.
# Windows PowerShell 5.1: PowerShell 7 cannot load these Windows Runtime types.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/bench/media.ps1 [-Volume 0.1]
param([double]$Volume = 0)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Playback.MediaPlayer, Windows.Media, ContentType = WindowsRuntime]
$null = [Windows.Media.Core.MediaSource, Windows.Media.Core, ContentType = WindowsRuntime]

# Two seconds of a 440 Hz tone, 16-bit mono PCM at 22 050 Hz.
$path = Join-Path $env:TEMP 'holmlet-bench-tone.wav'
if (-not (Test-Path -LiteralPath $path)) {
    $rate = 22050
    $samples = $rate * 2
    $stream = [IO.MemoryStream]::new()
    $w = [IO.BinaryWriter]::new($stream)
    $w.Write([Text.Encoding]::ASCII.GetBytes('RIFF')); $w.Write([int](36 + $samples * 2))
    $w.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt ')); $w.Write([int]16); $w.Write([int16]1); $w.Write([int16]1)
    $w.Write([int]$rate); $w.Write([int]($rate * 2)); $w.Write([int16]2); $w.Write([int16]16)
    $w.Write([Text.Encoding]::ASCII.GetBytes('data')); $w.Write([int]($samples * 2))
    for ($i = 0; $i -lt $samples; $i++) { $w.Write([int16](8000 * [Math]::Sin(2 * [Math]::PI * 440 * $i / $rate))) }
    $w.Flush()
    [IO.File]::WriteAllBytes($path, $stream.ToArray())
}

$null = [Windows.Media.Playback.MediaPlaybackItem, Windows.Media, ContentType = WindowsRuntime]
$player = [Windows.Media.Playback.MediaPlayer]::new()
$player.Volume = $Volume
$player.IsLoopingEnabled = $true
# The title goes with the item: the player shows Windows the item's own display properties.
$item = [Windows.Media.Playback.MediaPlaybackItem]::new([Windows.Media.Core.MediaSource]::CreateFromUri([Uri]::new($path)))
$display = $item.GetDisplayProperties()
$display.Type = [Windows.Media.MediaPlaybackType]::Music
$display.MusicProperties.Title = 'Holmlet bench'
$display.MusicProperties.Artist = 'Holmlet'
$item.ApplyDisplayProperties($display)
$player.Source = $item
$player.Play()
while ($true) { Start-Sleep -Seconds 1 }
