# Has Windows back up the database every day at 12:30, or as soon as the PC is
# on again. Run it once: npm run backup:schedule. Running it again only renews the task.
# To stop it: Unregister-ScheduledTask -TaskName 'NV Resources database backup'
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node.exe).Source
# conhost --headless: no window opens.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" `
  -Argument "--headless `"$node`" `"$project\scripts\backup.js`" --wait" -WorkingDirectory $project
$trigger = New-ScheduledTaskTrigger -Daily -At '12:30'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3)
Register-ScheduledTask -TaskName 'NV Resources database backup' -Action $action -Trigger $trigger -Settings $settings `
  -Description 'Copies the nvr database to the backup folder (scripts\backup.js).' -Force | Out-Null
Get-ScheduledTaskInfo -TaskName 'NV Resources database backup' | Select-Object TaskName, NextRunTime | Format-List
