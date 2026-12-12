# The bench's taskbar scenario: opens -Count small windows (30 by default), minimized so they cover nothing, and keeps them
# open until it is stopped.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/bench/windows.ps1 [-Count 30]
param([int]$Count = 30)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$forms = foreach ($i in 1..$Count) {
    $form = [System.Windows.Forms.Form]::new()
    $form.Text = "Holmlet bench $i"
    $form.ShowInTaskbar = $true
    $form.WindowState = [System.Windows.Forms.FormWindowState]::Minimized
    $form.Show()
    $form
}
[System.Windows.Forms.Application]::Run($forms[0])
