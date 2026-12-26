# Has Windows look every day at 13:30, or as soon as the PC is on again, whether a sync is
# due, and run it when it is, also when the app is not open. Most days it ends at once.
# Run it once: npm run sync:schedule. Running it again only renews the task.
# To stop it: Unregister-ScheduledTask -TaskName 'NV Resources weekly sync'
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node.exe).Source
# conhost --headless: no window opens.
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\conhost.exe" `
  -Argument "--headless `"$node`" `"$project\scripts\sync.js`" --due" -WorkingDirectory $project
$trigger = New-ScheduledTaskTrigger -Daily -At '13:30'
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 4)
Register-ScheduledTask -TaskName 'NV Resources weekly sync' -Action $action -Trigger $trigger -Settings $settings `
  -Description 'Copies the public sources into the nvr database when a sync is due (scripts\sync.js --due).' -Force | Out-Null
Get-ScheduledTaskInfo -TaskName 'NV Resources weekly sync' | Select-Object TaskName, NextRunTime | Format-List
