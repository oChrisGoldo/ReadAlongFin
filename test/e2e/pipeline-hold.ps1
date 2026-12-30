# The workflow end to end on one short public-domain book, and its "do not try again every night" rule.
# Uses its own folder; the audiobook is a hard link, so nothing is duplicated.
$ErrorActionPreference = 'Stop'
$Dev = Split-Path (Split-Path (Split-Path $PSScriptRoot)); $T = "$Dev\pipeline-test\hold"; $Poc = "$Dev\poc"
if (Test-Path -LiteralPath $T) { Remove-Item -LiteralPath $T -Recurse -Force }
$book = "$T\audiobooks\Oscar Wilde\The Happy Prince M4B"
New-Item -ItemType Directory -Force $book | Out-Null
$from = "$Dev\pipeline-test\audiobooks\Oscar Wilde\The Happy Prince M4B [TEST01]"
New-Item -ItemType HardLink -Path "$book\The Happy Prince.m4b" -Target ([Management.Automation.WildcardPattern]::Escape("$from\The Happy Prince.m4b")) | Out-Null
Copy-Item -LiteralPath "$from\The Happy Prince and Other Tales.epub" $book
$c = Get-Content "$Poc\pipeline\config.test.json" -Raw | ConvertFrom-Json
$c.audiobooks = @("$T\audiobooks"); $c.library = "$T\library"; $c.work = "$T\work"
[IO.File]::WriteAllText("$T\config.json", ($c | ConvertTo-Json -Depth 5))
function Flow { & node "$Poc\pipeline\readalong.mjs" @args --config "$T\config.json" }
'1. make'; Flow make --all
'2. again: done, nothing to do'; Flow make --all
$out = Get-ChildItem "$T\library" -Recurse -Filter *.epub | Select-Object -First 1 -ExpandProperty FullName
$rep = Get-ChildItem "$T\work\reports" -Filter *.json | Select-Object -First 1 -ExpandProperty FullName
"   published: $(Test-Path -LiteralPath $out); report has a stamp: $([bool](Get-Content -LiteralPath $rep -Raw | ConvertFrom-Json).stamp)"
# pretend that the check had held it back
Remove-Item -LiteralPath $out
$j = Get-Content -LiteralPath $rep -Raw | ConvertFrom-Json; $j.verdict = 'review'; $j.problems = @('test: held on purpose')
[IO.File]::WriteAllText($rep, ($j | ConvertTo-Json -Depth 6))
'3. held: --all leaves it alone'; Flow scan; Flow make --all
(Get-Item -LiteralPath "$book\The Happy Prince and Other Tales.epub").LastWriteTime = Get-Date
'4. a changed ebook makes it ready again'; Flow scan
