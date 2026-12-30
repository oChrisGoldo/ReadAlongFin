<#
  Builds the reader bundle and the Jellyfin plugin that carries it.
  Uses the portable .NET SDK in the dev folder (nothing is installed on the PC) and compiles
  against the DLLs of the installed Jellyfin server. Output: dist\plugin\GoldTV.ReadAlong.dll

  powershell -ExecutionPolicy Bypass -File tools\build-plugin.ps1
#>
param([string]$JellyfinDir = 'C:\Program Files\Jellyfin\Server')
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
    $log = & (Join-Path $env:DOTNET_ROOT 'dotnet.exe') build plugin\GoldReadAlong.csproj -c Release -o dist\plugin "-p:JellyfinDir=$JellyfinDir" 2>&1
    if ($LASTEXITCODE) { $log | Select-String 'error' | Select-Object -Unique -First 20; throw 'plugin build failed' }
    $dll = Get-Item dist\plugin\GoldTV.ReadAlong.dll
    "dist\plugin\GoldTV.ReadAlong.dll $([math]::Round($dll.Length/1KB)) KB sha256=$((Get-FileHash $dll).Hash.Substring(0,16).ToLower())"
} finally { Pop-Location }
