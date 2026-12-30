<#
  Builds the reader bundle and the Jellyfin plugin that carries it.
  Uses the portable .NET SDK in the dev folder (nothing is installed on the PC) and compiles
  against Jellyfin's packages from nuget.org. Output: dist\plugin\ReadAlongFin.dll

  powershell -ExecutionPolicy Bypass -File tools\build-plugin.ps1
#>
$ErrorActionPreference = 'Stop'
$Poc = Split-Path $PSScriptRoot
$Tools = Join-Path (Split-Path $Poc) 'tools'
Push-Location $Poc
try {
    & node build.mjs | Select-Object -Last 12 | Where-Object { $_ -match '^dist/' }
    if ($LASTEXITCODE) { throw 'reader build failed' }
    $env:DOTNET_ROOT = Join-Path $Tools 'dotnet'
    $env:DOTNET_CLI_HOME = Join-Path $Tools 'dotnet-home'
    $env:NUGET_PACKAGES = Join-Path $Tools 'nuget'
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'; $env:DOTNET_NOLOGO = '1'
    $log = & (Join-Path $env:DOTNET_ROOT 'dotnet.exe') build plugin\ReadAlongFin.csproj -c Release -o dist\plugin 2>&1
    if ($LASTEXITCODE) { $log | Select-String 'error' | Select-Object -Unique -First 20; throw 'plugin build failed' }
    $dll = Get-Item dist\plugin\ReadAlongFin.dll
    "dist\plugin\ReadAlongFin.dll $([math]::Round($dll.Length/1KB)) KB sha256=$((Get-FileHash $dll).Hash.Substring(0,16).ToLower())"
} finally { Pop-Location }
