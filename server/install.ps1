# WVP2 Companion Server - Windows Scheduled Task installer
# Run as: .\install.ps1 (or .\install.ps1 -Uninstall to remove)

param(
    [switch]$Uninstall
)

$TaskName = "WVP2-Server"
$ServerDir = $PSScriptRoot
$ServerScript = Join-Path $ServerDir "server.js"
$NodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source

if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Task '$TaskName' removed." -ForegroundColor Yellow
    exit 0
}

if (-not $NodeExe) {
    Write-Host "ERROR: node.exe not found in PATH." -ForegroundColor Red
    exit 1
}

if (-not (Test-Path $ServerScript)) {
    Write-Host "ERROR: server.js not found at $ServerScript" -ForegroundColor Red
    exit 1
}

# Remove existing task if present
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue

$Action = New-ScheduledTaskAction `
    -Execute "conhost.exe" `
    -Argument "--headless `"$NodeExe`" `"$ServerScript`"" `
    -WorkingDirectory $ServerDir

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME

# Task Scheduler rejects restart intervals below 1 minute
$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit (New-TimeSpan -Days 365)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Trigger $Trigger `
    -Settings $Settings `
    -Description "WVP2 companion download server (port 51983)" `
    -Force | Out-Null

# Start it now
Start-ScheduledTask -TaskName $TaskName

Write-Host ""
Write-Host "WVP2 Server installed and started!" -ForegroundColor Green
Write-Host "  Task name  : $TaskName"
Write-Host "  Node       : $NodeExe"
Write-Host "  Script     : $ServerScript"
Write-Host "  Port       : 51983"
Write-Host "  Auto-start : At logon"
Write-Host "  Restart    : 3 retries, 1 min interval"
Write-Host ""
Write-Host "To uninstall: .\install.ps1 -Uninstall" -ForegroundColor Cyan
