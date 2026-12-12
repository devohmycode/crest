# Translated from BrimDeck (Apache-2.0, github.com/MoFeng2223/BrimDeck), scripts/PortablePackage.ps1.
# Builds the portable zip from the release executables: one folder with Holmlet.exe, both console tools, the Holmlet.portable marker
# (with it the app keeps its data in a data folder next to the exe and updates itself in place, see
# src-tauri/src/portable.rs) and a short note about the WebView2 runtime.
#   pwsh scripts/portable-package.ps1 -Exe src-tauri/target/release/Holmlet.exe -Destination Holmlet-0.3.0-Portable-x64.zip
# Both tools come from the same folder as -Exe unless -Notify or -Display names them.
param(
    [Parameter(Mandatory)][string]$Exe,
    [Parameter(Mandatory)][string]$Destination,
    [string]$Notify = (Join-Path (Split-Path -Parent $Exe) 'holmlet-notify.exe'),
    [string]$Display = (Join-Path (Split-Path -Parent $Exe) 'holmlet-display.exe'),
    [string]$Folder = 'Holmlet'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

$marker = "Portable copy of Holmlet: settings, notes and the vault are kept in the data folder next to Holmlet.exe.`r`nDelete this file to use the data of an installed Holmlet instead.`r`n"
$readme = @"
Holmlet portable

Unzip the folder anywhere you can write to and run Holmlet.exe. Nothing is installed.
Settings, notes and caches stay in the data folder next to Holmlet.exe and travel with the
folder to another PC or a USB drive. The vault file travels too, but it is locked to the
Windows user and PC that created it (DPAPI): elsewhere it does not open. API keys stay in
Windows Credential Manager of each PC and have to be entered again there.

In a folder Holmlet cannot write to (a locked share, Program Files) it still starts, keeps its
data in your user profile like an installed copy, and updates open the download page.

holmlet-notify.exe sends your own notices to Holmlet from scripts and builds; add this folder to
your PATH to call it by name. Run holmlet-display.exe --help for monitor controls.

Updates: Settings, General, Updates downloads the new portable package, checks its
signature and replaces Holmlet.exe and its two console tools on restart.

An installed and a portable Holmlet on the same PC share one single-instance lock (only one
runs at a time) and one "Start with Windows" entry: switching it on in one points it at
that copy. Start with Windows is off for a new portable copy; switch it on in the tray
menu if wanted.

Holmlet needs the Microsoft Edge WebView2 Runtime. Windows 10 and 11 normally include it.
If Holmlet does not start, install the Evergreen runtime from
https://developer.microsoft.com/microsoft-edge/webview2/
"@

if (Test-Path -LiteralPath $Destination) { Remove-Item -LiteralPath $Destination }
$zip = [IO.Compression.ZipFile]::Open([IO.Path]::GetFullPath($Destination), [IO.Compression.ZipArchiveMode]::Create)
try {
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Resolve-Path -LiteralPath $Exe).Path, "$Folder/Holmlet.exe", [IO.Compression.CompressionLevel]::Optimal)
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Resolve-Path -LiteralPath $Notify).Path, "$Folder/holmlet-notify.exe", [IO.Compression.CompressionLevel]::Optimal)
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Resolve-Path -LiteralPath $Display).Path, "$Folder/holmlet-display.exe", [IO.Compression.CompressionLevel]::Optimal)
    # The licence texts the GPL and the bundled fonts and libraries ask to travel with a copy.
    $root = Split-Path -Parent $PSScriptRoot
    foreach ($file in @(Get-Item -LiteralPath (Join-Path $root 'LICENSE')) + @(Get-ChildItem -LiteralPath (Join-Path $root 'licenses') -File)) {
        $name = if ($file.Name -eq 'LICENSE') { 'LICENSE' } else { "licenses/$($file.Name)" }
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, "$Folder/$name", [IO.Compression.CompressionLevel]::Optimal)
    }
    foreach ($entry in @(@{ Name = 'Holmlet.portable'; Text = $marker }, @{ Name = 'README-portable.txt'; Text = $readme -replace "`r?`n", "`r`n" })) {
        $writer = [IO.StreamWriter]::new($zip.CreateEntry("$Folder/$($entry.Name)").Open(), [Text.UTF8Encoding]::new($false))
        try { $writer.Write($entry.Text) } finally { $writer.Dispose() }
    }
}
finally { $zip.Dispose() }
Get-Item -LiteralPath $Destination
