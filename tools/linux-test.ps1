<#
  Tries the plugin on Linux: the official Jellyfin image in Docker, with File Transformation and our plugin, on
  127.0.0.1:18097 only. Everything lives in one container and one volume, both named gra-linux-test; books are mounted
  read-only. Nothing of Gold TV or of the Windows test server is used or changed.

  powershell -ExecutionPolicy Bypass -File tools\linux-test.ps1 up      # start fresh, install, first-time setup
  powershell -ExecutionPolicy Bypass -File tools\linux-test.ps1 test    # test\e2e\linux.mjs
  powershell -ExecutionPolicy Bypass -File tools\linux-test.ps1 down    # remove container and volume
#>
param([ValidateSet('up', 'test', 'down', 'log')] [string]$Action = 'up', [string]$Image = 'jellyfin/jellyfin:12.4')
$ErrorActionPreference = 'Stop'
$Poc = Split-Path $PSScriptRoot; $Dev = Split-Path $Poc; $Name = 'gra-linux-test'; $Base = 'http://127.0.0.1:18097'
$Creds = Join-Path $Dev 'jellyfin-test\linux-credentials.json'
function Docker { $e = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; $o = & docker.exe @args 2>&1 | ForEach-Object { "$_" }; $ErrorActionPreference = $e; if ($LASTEXITCODE) { throw "docker $($args -join ' '): $o" }; $o }
function Wait-Up { $ok = 0; for ($i = 0; $i -lt 120 -and $ok -lt 3; $i++) { try { $v = Invoke-RestMethod "$Base/System/Info/Public" -TimeoutSec 3; $ok++ } catch { $ok = 0 }; Start-Sleep 1 }; if ($ok -lt 3) { throw 'the container does not answer; see: tools\linux-test.ps1 log' }; "Jellyfin $($v.Version) answers at $Base" }
function Remove-All { $e = $ErrorActionPreference; $ErrorActionPreference = 'Continue'; & docker.exe rm -f $Name 2>&1 | Out-Null; & docker.exe volume rm $Name 2>&1 | Out-Null; $ErrorActionPreference = $e }
switch ($Action) {
    'up' {
        Remove-All
        if (Test-Path $Creds) { Remove-Item $Creds }
        $version = (Get-Content (Join-Path $Poc 'plugin\meta.json') -Raw | ConvertFrom-Json).version
        Docker create --name $Name -p '127.0.0.1:18097:8096' -v "${Name}:/config" -v "$Dev\books:/books:ro" -v "$Dev\pipeline-test\listen:/listen:ro" --memory 3g --cpus 4 $Image | Out-Null
        # plugins go in before the first start
        $stage = Join-Path $env:TEMP $Name; if (Test-Path $stage) { Remove-Item $stage -Recurse }
        $ours = New-Item -ItemType Directory (Join-Path $stage "plugins\Gold Read-Along_$version")
        Copy-Item (Join-Path $Poc 'dist\plugin\GoldTV.ReadAlong.dll'), (Join-Path $Poc 'plugin\meta.json') $ours
        Copy-Item (Join-Path $Dev 'jellyfin-test\data\plugins\File Transformation_3.0.3.0') (Join-Path $stage 'plugins') -Recurse
        Docker cp "$stage\plugins" "${Name}:/config/" | Out-Null
        Remove-Item $stage -Recurse
        Docker start $Name | Out-Null
        Wait-Up
        & node (Join-Path $PSScriptRoot 'jellyfin-test-init.mjs') --base $Base --books /books --creds $Creds
    }
    'test' { Push-Location $Poc; try { & node test\e2e\linux.mjs --base $Base --creds $Creds } finally { Pop-Location } }
    'log' { Docker logs --tail 60 $Name }
    'down' { Remove-All; if (Test-Path $Creds) { Remove-Item $Creds }; 'removed' }
}
