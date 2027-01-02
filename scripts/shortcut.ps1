# Puts a shortcut "NV Resources" on the desktop that starts everything the app needs and opens it.
# Run it once: npm run shortcut. Running it again only renews the shortcut.
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node.exe).Source
$place = Join-Path ([Environment]::GetFolderPath('Desktop')) 'NV Resources.lnk'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($place)
$link.TargetPath = "$env:SystemRoot\System32\cmd.exe"
# The window stays open when something fails, so that the reason can be read.
$link.Arguments = "/c title NV Resources & `"$node`" scripts\start.js --open || pause"
$link.WorkingDirectory = $project
$link.IconLocation = "$env:SystemRoot\System32\imageres.dll,186"
$link.Description = 'Starts the NV Resources app and opens it in the browser'
$link.Save()
Write-Output "Shortcut made: $place"
