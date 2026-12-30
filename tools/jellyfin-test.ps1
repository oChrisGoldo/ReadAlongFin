<#
.SYNOPSIS
  Isolated Jellyfin test instance for Gold Read-Along development.

.DESCRIPTION
  Runs a SECOND Jellyfin process from the installed 12.4 binaries (read-only) with its own
  data, cache, log and web folders under the dev folder, bound to 127.0.0.1:18096 only,
  auto-discovery off. Production (Gold TV, :8096, C:\ProgramData\Jellyfin\Server) is never
  read for writing, restarted or reconfigured.

  setup   copy the stock web client and the File Transformation plugin into the test
          instance, install our plugin, write the network configuration
  update  install a freshly built Gold Read-Along plugin (test server must be stopped)
  plugins add copies of the other PRODUCTION plugins and of their settings, except settings that
          hold keys or passwords, so the reader is tested in the company it will have on Gold TV
  bare    remove those copies again (only File Transformation and our plugin stay)
  start   start the test server (hidden window, below-normal priority), wait until it answers
  restart restart it the way Dashboard > Restart does (the same request)
  stop    stop ONLY the process recorded in jellyfin-test.pid (verified by command line) and
          wait until it has exited and released its files
  status  show whether the test server is running and answering
  reset   stop, then delete the test instance's data (asks first; production untouched)

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\jellyfin-test.ps1 setup
#>
param(
    [ValidateSet('setup', 'update', 'plugins', 'bare', 'start', 'restart', 'stop', 'status', 'reset')] [string]$Action = 'status',
    [int]$Port = 18096
)
$ErrorActionPreference = 'Stop'
. $PSScriptRoot\local.ps1
$Dev      = $Local.dev
$Root     = Join-Path $Dev 'jellyfin-test'
$Exe      = Join-Path $Local.jellyfin 'jellyfin.exe'       # production binaries, executed read-only
$ProdWeb  = Join-Path $Local.jellyfin 'jellyfin-web'        # copied, never modified
$ProdPlugins = Join-Path $Local.jellyfinData 'plugins'          # copied, never modified
$FTName   = 'File Transformation_3.0.3.0'
$OurName  = "Gold Read-Along_$((Get-Content (Join-Path $PSScriptRoot '..\plugin\meta.json') -Raw | ConvertFrom-Json).version)"
# settings that were checked and hold no keys, passwords or webhook secrets
$SafeConfigs = 'Jellyfin.Plugin.FileTransformation.xml', 'Jellyfin.Plugin.JavaScriptInjector.xml', 'Jellyfin.Plugin.HomeScreenSections.xml', 'Jellyfin.Plugin.MediaBar.xml', 'Jellyfin.Plugin.CollectionSections.xml'
$Poc      = Join-Path $Dev 'poc'
$PidFile  = Join-Path $Root 'jellyfin-test.pid'
$Base     = "http://127.0.0.1:$Port"

function Test-Up { try { (Invoke-RestMethod "$Base/System/Info/Public" -TimeoutSec 3) } catch { $null } }

function Get-TestProcess {
    if (-not (Test-Path $PidFile)) { return $null }
    $id = [int](Get-Content $PidFile)
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
    if ($p -and $p.CommandLine -like "*$Root*") { return $p }   # never touch anything that is not ours
    return $null
}

function Install-Ours {
    if (Get-TestProcess) { throw 'stop the test server first' }
    $dll = Join-Path $Poc 'dist\plugin\GoldTV.ReadAlong.dll'
    Get-ChildItem (Join-Path $Root 'data\plugins') -Directory -Filter 'Gold Read-Along_*' -ErrorAction SilentlyContinue | Where-Object Name -ne $OurName | Remove-Item -Recurse
    $to = Join-Path $Root "data\plugins\$OurName"
    New-Item -ItemType Directory -Force $to | Out-Null
    Copy-Item $dll, (Join-Path $Poc 'plugin\meta.json') $to -Force
    # leftovers of the first prototype, which used a file in the web folder and settings entries
    $old = Join-Path $Root 'web\goldreadalong'
    if (Test-Path $old) { Remove-Item -Recurse $old }
    $ft = Join-Path $Root 'data\plugins\configurations\Jellyfin.Plugin.FileTransformation.xml'
    if ((Test-Path $ft) -and (Select-String -Path $ft -Pattern 'gold-readalong' -Quiet)) { Remove-Item $ft }
    "installed $OurName ($((Get-FileHash $dll).Hash.Substring(0,12).ToLower()))"
}

function Copy-Plugin($name) {
    robocopy (Join-Path $ProdPlugins $name) (Join-Path $Root "data\plugins\$name") /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy of $name failed ($LASTEXITCODE)" }
}

switch ($Action) {
    'setup' {
        foreach ($d in 'data\config', 'data\plugins\configurations', 'cache', 'log') { New-Item -ItemType Directory -Force (Join-Path $Root $d) | Out-Null }
        robocopy $ProdWeb (Join-Path $Root 'web') /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "robocopy of the web client failed ($LASTEXITCODE)" }
        Copy-Plugin $FTName
        @"
<?xml version="1.0" encoding="utf-8"?>
<NetworkConfiguration xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <BaseUrl />
  <EnableHttps>false</EnableHttps>
  <RequireHttps>false</RequireHttps>
  <InternalHttpPort>$Port</InternalHttpPort>
  <InternalHttpsPort>$($Port + 1)</InternalHttpsPort>
  <PublicHttpPort>$Port</PublicHttpPort>
  <PublicHttpsPort>$($Port + 1)</PublicHttpsPort>
  <AutoDiscovery>false</AutoDiscovery>
  <EnableRemoteAccess>false</EnableRemoteAccess>
  <LocalNetworkAddresses><string>127.0.0.1</string></LocalNetworkAddresses>
</NetworkConfiguration>
"@ | Set-Content (Join-Path $Root 'data\config\network.xml') -Encoding UTF8
        Install-Ours
        "test instance prepared in $Root"
    }
    'update' { Install-Ours }
    'plugins' {
        if (Get-TestProcess) { throw 'stop the test server first' }
        $names = Get-ChildItem $ProdPlugins -Directory | Where-Object { $_.Name -ne 'configurations' -and $_.Name -notlike 'Gold Read-Along_*' } | ForEach-Object Name
        foreach ($n in $names) { Copy-Plugin $n }
        foreach ($c in $SafeConfigs) { Copy-Item (Join-Path $ProdPlugins "configurations\$c") (Join-Path $Root 'data\plugins\configurations') -Force }
        "copied: $($names -join ', ')"
    }
    'bare' {
        if (Get-TestProcess) { throw 'stop the test server first' }
        Get-ChildItem (Join-Path $Root 'data\plugins') -Directory | Where-Object { $_.Name -notin 'configurations', $FTName, $OurName } | ForEach-Object { Remove-Item -Recurse -Force $_.FullName; "removed copy of $($_.Name)" }
        foreach ($c in $SafeConfigs) { $f = Join-Path $Root "data\plugins\configurations\$c"; if (Test-Path $f) { Remove-Item $f } }
    }
    'start' {
        if (Get-TestProcess) { "already running (pid $(Get-Content $PidFile))"; break }
        $argList = @('--datadir', "$Root\data", '--cachedir', "$Root\cache", '--logdir', "$Root\log", '--webdir', "$Root\web", '--nonetchange')
        $p = Start-Process -FilePath $Exe -ArgumentList $argList -WindowStyle Hidden -PassThru
        $p.PriorityClass = 'BelowNormal'
        Set-Content $PidFile $p.Id
        # Jellyfin answers from a temporary start-up server first and then swaps in the real one,
        # so one good answer is not enough: wait for three in a row
        $streak = 0; $info = $null
        for ($i = 0; $i -lt 180 -and $streak -lt 3; $i++) {
            if ($p.HasExited) { throw "test server exited during start-up (code $($p.ExitCode)); see $Root\log" }
            $info = Test-Up
            if ($info) { $streak++ } else { $streak = 0 }
            Start-Sleep 1
        }
        if ($info) { "test server $($info.Version) up at $Base (pid $($p.Id))" } else { throw "test server did not answer on $Base; see $Root\log" }
    }
    'stop' {
        $p = Get-TestProcess
        if (-not $p) { 'not running'; break }
        # graceful shutdown through the test instance's own API (test admin; nothing is printed)
        $how = 'forced'
        $credFile = Join-Path $Root 'test-credentials.json'
        if ((Test-Path $credFile) -and (Test-Up)) {
            try {
                $c = Get-Content $credFile -Raw | ConvertFrom-Json
                $hdr = 'MediaBrowser Client="GoldReadAlongTest", Device="jellyfin-test.ps1", DeviceId="gra-ps", Version="0.1.0"'
                $a = Invoke-RestMethod "$Base/Users/AuthenticateByName" -Method Post -Headers @{ Authorization = $hdr } -ContentType 'application/json' -Body (@{ Username = $c.admin.name; Pw = $c.admin.password } | ConvertTo-Json)
                Invoke-RestMethod "$Base/System/Shutdown" -Method Post -Headers @{ Authorization = "$hdr, Token=`"$($a.AccessToken)`"" } | Out-Null
                $how = 'graceful'
            } catch { }
        }
        # wait for exit so a following 'start' does not find the data folder still locked
        if ($how -eq 'graceful') { try { Wait-Process -Id $p.ProcessId -Timeout 60 -ErrorAction Stop } catch { } }
        if (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue) {
            $how = 'forced'
            Stop-Process -Id $p.ProcessId
            try { Wait-Process -Id $p.ProcessId -Timeout 60 -ErrorAction Stop } catch { if (Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue) { throw "pid $($p.ProcessId) did not exit within 60 s" } }
        }
        Remove-Item $PidFile
        "stopped pid $($p.ProcessId) ($how)"
    }
    'restart' {
        if (-not (Get-TestProcess)) { throw 'not running' }
        $c = Get-Content (Join-Path $Root 'test-credentials.json') -Raw | ConvertFrom-Json
        $hdr = 'MediaBrowser Client="GoldReadAlongTest", Device="jellyfin-test.ps1", DeviceId="gra-ps", Version="0.1.0"'
        $a = Invoke-RestMethod "$Base/Users/AuthenticateByName" -Method Post -Headers @{ Authorization = $hdr } -ContentType 'application/json' -Body (@{ Username = $c.admin.name; Pw = $c.admin.password } | ConvertTo-Json)
        Invoke-RestMethod "$Base/System/Restart" -Method Post -Headers @{ Authorization = "$hdr, Token=`"$($a.AccessToken)`"" } | Out-Null
        $t = Get-Date; $before = Get-Content $PidFile
        for ($i = 0; $i -lt 60 -and (Test-Up); $i++) { Start-Sleep -Milliseconds 500 }
        for ($i = 0; $i -lt 180 -and $streak -lt 3; $i++) { if (Test-Up) { $streak++ } else { $streak = 0 }; Start-Sleep 1 }
        $now = (Get-CimInstance Win32_Process -Filter "Name='jellyfin.exe'" | Where-Object { $_.CommandLine -like "*$Root*" }).ProcessId
        if ($now) { Set-Content $PidFile $now }
        if ($streak -lt 3) { throw 'did not come back' }
        "restarted in $([int]((Get-Date) - $t).TotalSeconds) s (pid $before -> $now)"
    }
    'status' {
        $p = Get-TestProcess
        $info = Test-Up
        "process: $(if ($p) { "pid $($p.ProcessId)" } else { 'not running' }); http: $(if ($info) { "$($info.ServerName) $($info.Version) at $Base" } else { 'no answer' })"
    }
    'reset' {
        & $PSCommandPath stop
        if ((Read-Host "Delete $Root (test instance only)? [y/N]") -eq 'y') { Remove-Item -Recurse -Force $Root; 'removed' }
    }
}
