<#
.SYNOPSIS
  Installs, checks and removes the Gold Read-Along plugin on a Jellyfin server on this PC.

.DESCRIPTION
  plan      (default) show what would happen; changes nothing
  install   back up plugins, plugin settings and the database, then add ONE plugin folder and ONE settings file.
            Nothing existing is changed. It takes effect at the next Jellyfin restart (Dashboard > Restart).
  verify    after the restart: the reader is offered, every other plugin's additions are still in the page,
            the libraries still hold the same number of items
  rollback  take the plugin folder out again; while Jellyfin runs it is marked "Disabled" instead, which counts
            from the next restart, and a second rollback then removes the files

  Without any restart at all: Dashboard > Plugins > Gold Read-Along > untick "Open EPUBs in the read-along
  reader" gives everyone Jellyfin's standard reader back the moment they reload the page.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\deploy.ps1 plan -Target production
#>
param(
    [ValidateSet('plan', 'install', 'verify', 'rollback')] [string]$Action = 'plan',
    [ValidateSet('test', 'production')] [string]$Target = 'test',
    [string[]]$AudioRoots,
    [string]$Backup
)
$ErrorActionPreference = 'Stop'
. $PSScriptRoot\local.ps1
$Poc = Split-Path $PSScriptRoot; $Dev = $Local.dev
$Version = (Get-Content (Join-Path $Poc 'plugin\meta.json') -Raw | ConvertFrom-Json).version
$Name = "Gold Read-Along_$Version"
if ($Target -eq 'production') {
    $Data = $Local.jellyfinData; $Base = 'http://127.0.0.1:8096'
    $Backups = $Local.backups
    if (-not $AudioRoots) { $AudioRoots = Join-Path $Local.books 'Audiobooks' }
} else {
    $Data = Join-Path $Dev 'jellyfin-test\data'; $Base = 'http://127.0.0.1:18096'
    $Backups = Join-Path $Dev 'backups'
    if (-not $AudioRoots) { $AudioRoots = Join-Path $Dev 'pipeline-test\audiobooks' }
}
$Plugins = Join-Path $Data 'plugins'; $To = Join-Path $Plugins $Name
$Settings = Join-Path $Plugins 'configurations\GoldTV.ReadAlong.xml'
$Dll = Join-Path $Poc 'dist\plugin\GoldTV.ReadAlong.dll'; $Meta = Join-Path $Poc 'plugin\meta.json'

function Served($file) { (Invoke-WebRequest "$Base/web/$file" -UseBasicParsing -TimeoutSec 20).Content }
function Scripts($html) { [regex]::Matches($html, '<script[^>]*?(?:id|src)="([^"?]+)') | ForEach-Object { $_.Groups[1].Value } | Where-Object { $_ -notlike 'gold-readalong*' } | Sort-Object -Unique }
# item counts and watch history, read straight from the database, so that no sign-in is needed
$Db = Join-Path $Data 'data\jellyfin.db'; $DbTool = Join-Path $PSScriptRoot 'jellyfin-db.py'
function Counts { $o = & python $DbTool counts $Db; if ($LASTEXITCODE) { throw 'could not read the database' }; $o }
function Older { Get-ChildItem $Plugins -Directory -Filter 'Gold Read-Along_*' | Where-Object Name -ne $Name }
function Checks {
    $v = (Invoke-RestMethod "$Base/System/Info/Public" -TimeoutSec 10)
    $built = [Reflection.AssemblyName]::GetAssemblyName($Dll).Version
    [ordered]@{
        "server $($v.ServerName) answers, version $($v.Version)" = ($v.Version -eq '12.4.0')
        'File Transformation 3.0.3.0 is installed' = (Test-Path (Join-Path $Plugins 'File Transformation_3.0.3.0'))
        "plugin is built ($built, $((Get-FileHash $Dll).Hash.Substring(0,12).ToLower()))" = ("$built" -eq $Version)
        "version $Version is not installed yet" = (-not (Test-Path $To))
        "audiobook folder exists: $($AudioRoots -join '; ')" = (-not ($AudioRoots | Where-Object { -not (Test-Path -LiteralPath $_) }))
    }
}

switch ($Action) {
    'plan' {
        "Target: $Target ($Data)"
        $ok = $true
        foreach ($c in (Checks).GetEnumerator()) { "  [$(if ($c.Value) { 'ok' } else { $ok = $false; 'NO' })] $($c.Key)" }
        "Would back up to  $Backups\GoldReadAlong-<time>\  (plugins, settings, database)"
        "Would add folder  $To"
        foreach ($o in (Older)) { "Would move out    $($o.FullName) (kept in the backup)" }
        if (-not (Test-Path $Settings)) { "Would add file    $Settings" }
        'Would change nothing else. Takes effect at the next Jellyfin restart.'
        if (-not $ok) { 'Not ready: see the lines marked NO.' }
    }
    'install' {
        foreach ($c in (Checks).GetEnumerator()) { if (-not $c.Value) { throw "nothing was changed, because this check failed: $($c.Key)" } }
        $b = Join-Path $Backups "GoldReadAlong-$(Get-Date -Format yyyyMMdd-HHmmss)"
        New-Item -ItemType Directory -Force $b | Out-Null
        robocopy $Plugins (Join-Path $b 'plugins') /E /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "backup of the plugins failed ($LASTEXITCODE)" }
        # SQLite's own online backup: a consistent copy even while Jellyfin is running
        & python $DbTool backup $Db (Join-Path $b 'jellyfin.db')
        if ($LASTEXITCODE) { throw 'backup of the database failed' }
        Served 'index.html' | Set-Content (Join-Path $b 'served-index.html') -Encoding UTF8
        Served 'config.json' | Set-Content (Join-Path $b 'served-config.json') -Encoding UTF8
        Counts | Set-Content (Join-Path $b 'item-counts.json')
        "backup: $b"
        New-Item -ItemType Directory $To | Out-Null
        Copy-Item $Dll, $Meta $To
        Copy-Item (Join-Path $Poc 'plugin\*.NOTICE.txt') $To   # the licenses of what is inside ask for these
        foreach ($o in (Older)) { New-Item -ItemType Directory -Force "$b\previous-version" | Out-Null; Move-Item $o.FullName "$b\previous-version"; "moved out: $($o.Name)" }
        if (-not (Test-Path $Settings)) {
            $rows = ($AudioRoots | ForEach-Object { "    <string>$([Security.SecurityElement]::Escape($_))</string>" }) -join "`r`n"
            "<?xml version=`"1.0`" encoding=`"utf-8`"?>`r`n<PluginConfiguration xmlns:xsi=`"http://www.w3.org/2001/XMLSchema-instance`" xmlns:xsd=`"http://www.w3.org/2001/XMLSchema`">`r`n  <Enabled>true</Enabled>`r`n  <AudioRoots>`r`n$rows`r`n  </AudioRoots>`r`n</PluginConfiguration>" | Set-Content $Settings -Encoding UTF8
        }
        "installed: $To"
        'Restart Jellyfin (Dashboard > Restart), then run: deploy.ps1 verify'
    }
    'verify' {
        if (-not $Backup) { $Backup = (Get-ChildItem $Backups -Directory -Filter 'GoldReadAlong-2*' | Sort-Object Name -Descending | Select-Object -First 1).FullName }
        $html = Served 'index.html'; $cfg = Served 'config.json' | ConvertFrom-Json
        $was = Scripts (Get-Content (Join-Path $Backup 'served-index.html') -Raw); $now = Scripts $html
        $lost = @($was | Where-Object { $_ -notin $now })
        # some plugins add their script only 30 seconds or so after a start: give them up to two minutes
        for ($i = 0; $i -lt 40 -and $lost; $i++) { Start-Sleep 3; $html = Served 'index.html'; $now = Scripts $html; $lost = @($was | Where-Object { $_ -notin $now }) }
        $oldPlugins = (Get-Content (Join-Path $Backup 'served-config.json') -Raw | ConvertFrom-Json).plugins | Where-Object { $_ -ne 'GoldReadAlongPlayer' }   # there already before an update
        $r = [ordered]@{
            'the read-along player is in the page' = $html.Contains('id="gold-readalong-player"')
            'it is asked before the standard book reader' = ($cfg.plugins.IndexOf('GoldReadAlongPlayer') -ge 0 -and $cfg.plugins.IndexOf('GoldReadAlongPlayer') -lt $cfg.plugins.IndexOf('bookPlayer/plugin'))
            'the reader itself is served' = ((Invoke-WebRequest "$Base/GoldReadAlong/Client/gold-readalong.js" -UseBasicParsing).StatusCode -eq 200)
            "all $($was.Count) scripts of the other plugins are still there$(if ($lost) { ': LOST ' + ($lost -join ', ') })" = ($lost.Count -eq 0)
            'the other players are unchanged' = (-not (Compare-Object $oldPlugins ($cfg.plugins | Where-Object { $_ -ne 'GoldReadAlongPlayer' })))
        }
        $bad = 0
        foreach ($c in $r.GetEnumerator()) { "  [$(if ($c.Value) { 'ok' } else { $bad++; 'NO' })] $($c.Key)" }
        $a = Get-Content (Join-Path $Backup 'item-counts.json') -Raw | ConvertFrom-Json; $n = Counts | ConvertFrom-Json
        foreach ($t in 'Movie', 'Series', 'Episode', 'Video', 'CollectionFolder', 'watchHistoryRows', 'watchHistoryPlayed') { if ($null -ne $a.$t) { '  {0}: {1} before, {2} now{3}' -f $t, $a.$t, $n.$t, $(if ($n.$t -lt $a.$t) { '   <-- FEWER' }) } }
        "  ids of films and episodes: $(if ($a.videoIdsHash -eq $n.videoIdsHash) { 'identical' } else { 'changed (normal if something was added or removed meanwhile)' })"
        "  watch history: $(if ($a.watchHistoryHash -eq $n.watchHistoryHash) { 'identical' } else { 'changed (normal if someone watched something meanwhile)' })"
        if ($bad) { throw "$bad check(s) failed; roll back with: deploy.ps1 rollback -Target $Target" }
        'all checks passed'
    }
    'rollback' {
        if (-not (Test-Path $To)) { 'the plugin is not installed'; break }
        $keep = Join-Path $Backups "GoldReadAlong-removed-$(Get-Date -Format yyyyMMdd-HHmmss)"
        New-Item -ItemType Directory -Force $keep | Out-Null
        if (Test-Path $Settings) { Copy-Item $Settings $keep }
        try {
            Move-Item $To $keep
            # after an update, the version before it comes back; after a first install, nothing stays
            $last = Get-ChildItem $Backups -Directory -Filter 'GoldReadAlong-2*' | Sort-Object Name -Descending | Select-Object -First 1
            $old = if ($last) { Get-ChildItem "$($last.FullName)\previous-version" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1 }
            if ($old) { Copy-Item $old.FullName $Plugins -Recurse; "back to $($old.Name)" } elseif (Test-Path $Settings) { Remove-Item $Settings }
            "removed $Name (kept in $keep). If Jellyfin is running, restart it."
        } catch {
            # the DLL is in use while Jellyfin runs: mark it, Jellyfin then skips it at the next start
            $m = Get-Content (Join-Path $To 'meta.json') -Raw | ConvertFrom-Json
            $m.status = 'Disabled'
            [IO.File]::WriteAllText((Join-Path $To 'meta.json'), ($m | ConvertTo-Json -Depth 5))   # no byte-order mark
            'Jellyfin is running, so the plugin was switched off instead: restart Jellyfin and it stays off. Run rollback again after that to remove the files.'
        }
    }
}
