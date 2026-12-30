# Where things are on this PC, for the scripts beside this one (". $PSScriptRoot\local.ps1"). What differs goes into
# ..\local.json, which is not published. ..\paths.mjs is the same for the Node scripts.
$Local = @{
    dev          = Split-Path (Split-Path $PSScriptRoot)
    jellyfin     = 'C:\Program Files\Jellyfin\Server'
    jellyfinData = 'C:\ProgramData\Jellyfin\Server'
    books        = Join-Path (Split-Path (Split-Path $PSScriptRoot)) 'books'
    backups      = Join-Path $env:USERPROFILE 'ReadAlong-Backups'
}
$LocalFile = Join-Path (Split-Path $PSScriptRoot) 'local.json'
if (Test-Path $LocalFile) { (Get-Content $LocalFile -Raw -Encoding UTF8 | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $Local[$_.Name] = $_.Value } }
