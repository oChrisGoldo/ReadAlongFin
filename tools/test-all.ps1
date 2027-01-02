# Builds everything, puts it on the isolated test server and runs every suite, one after the other (about 35 minutes).
#   powershell -ExecutionPolicy Bypass -File tools\test-all.ps1                     everything
#   powershell -ExecutionPolicy Bypass -File tools\test-all.ps1 -Only unit,history  only these
#   powershell -ExecutionPolicy Bypass -File tools\test-all.ps1 -NoBuild            with what is built already
# What each suite said is in ..\logs\test-all\<suite>.txt, one line for each in summary.txt. Ends with the number of failed suites.
param([string]$Only = '', [switch]$NoBuild)
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$root = Split-Path $PSScriptRoot; $dev = Split-Path $root
Set-Location $root
$out = "$dev\logs\test-all"; New-Item -ItemType Directory $out -Force | Out-Null
$sum = "$out\summary.txt"
function Say($s) { $s; $s | Add-Content $sum -Encoding UTF8 }
"start $(Get-Date -Format HH:mm:ss)" | Set-Content $sum -Encoding UTF8

if (-not $NoBuild) {
  $ps = 'powershell -NoProfile -ExecutionPolicy Bypass -File'
  foreach ($c in 'node build.mjs', "$ps tools\build-plugin.ps1", "$ps tools\jellyfin-test.ps1 stop", "$ps tools\jellyfin-test.ps1 update", "$ps tools\jellyfin-test.ps1 start") {
    cmd /c "$c >> `"$out\build.txt`" 2>&1"
    if ($LASTEXITCODE -ne 0) { Say "STOPPED: $c (see build.txt)"; exit 1 }
  }
  Say 'built'
}

$real = "$dev\work\realbooks"
$suites = [ordered]@{
  unit        = 'node --test test/unit/*.test.mjs'
  history     = 'node test\e2e\history.mjs'
  marks       = 'node test\e2e\marks.mjs'
  plugin      = 'node test\e2e\plugin.mjs'
  decide      = 'node test\e2e\decide.mjs'
  pdf         = 'node test\e2e\pipeline-pdf.mjs'
  shelf       = 'node test\e2e\shelf.mjs'
  authors     = 'node test\e2e\authors.mjs'
  audiobooks  = 'node test\e2e\audiobooks.mjs'
  notes       = 'node test\e2e\notes.mjs'
  comfort     = 'node test\e2e\comfort.mjs'
  words       = 'node test\e2e\words.mjs'
  chapters    = 'node test\e2e\chapters.mjs'
  run         = 'node test\e2e\run.mjs'
  jellyfin    = 'node test\e2e\jellyfin.mjs'
  phone       = 'node test\e2e\phone.mjs'
  plainhttp   = 'node test\e2e\phone.mjs --plain --only "headphones" && node test\e2e\phone.mjs --plain --only "media keys"'
  neighbours  = 'node test\e2e\neighbours.mjs'
  waysin      = 'node test\e2e\ways-in.mjs'
  returning   = 'node test\e2e\returning-browser.mjs'
  leftovers   = 'node test\e2e\leftovers.mjs'
  openoften   = 'node test\diagnostics\open-often.mjs 20 admin'
  lifecycle   = 'node test\e2e\lifecycle.mjs'
  former      = 'node test\e2e\former.mjs'
  soak        = "node test\e2e\soak.mjs --books `"$real`" --rounds 40"
}
$wanted = @($Only -split ',' | Where-Object { $_ }); $failed = 0
foreach ($w in $wanted) { if ($w -notin $suites.Keys) { Say "there is no suite named $w"; exit 1 } }
foreach ($k in $suites.Keys) {
  if ($wanted -and $k -notin $wanted) { continue }
  $t = Get-Date
  cmd /c "$($suites[$k]) > `"$out\$k.txt`" 2>&1"
  $code = $LASTEXITCODE; if ($code) { $failed++ }
  $last = Get-Content "$out\$k.txt" -Encoding UTF8 | Select-String 'passed|^. (pass|fail)|rounds|opened;|^ok|FAIL' | Select-Object -Last 2 | ForEach-Object { $_.Line }
  Say "$(if ($code) { 'FAIL' } else { 'ok  ' }) $k, $([int]((Get-Date) - $t).TotalSeconds) s: $($last -join ' / ')"
}
Say "end $(Get-Date -Format HH:mm:ss), $failed failed"
exit $failed
