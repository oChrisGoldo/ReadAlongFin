# The automatic mode, as the scheduled task runs it, on one short public-domain book in its own folder:
# waits for files that are still arriving, waits for the graphics card, makes the book, notices a changed
# audiobook or ebook, does nothing when nothing is new, never runs twice at once.
$ErrorActionPreference = 'Stop'
$Dev = Split-Path (Split-Path (Split-Path $PSScriptRoot)); $T = "$Dev\pipeline-test\auto"; $Poc = "$Dev\poc"
if (Test-Path -LiteralPath $T) { Remove-Item -LiteralPath $T -Recurse -Force }
$book = "$T\audiobooks\Oscar Wilde\The Happy Prince M4B"; New-Item -ItemType Directory -Force $book, "$T\ebooks" | Out-Null
$from = "$Dev\pipeline-test\audiobooks\Oscar Wilde\The Happy Prince M4B [TEST01]"
New-Item -ItemType HardLink -Path "$book\The Happy Prince.m4b" -Target ([Management.Automation.WildcardPattern]::Escape("$from\The Happy Prince.m4b")) | Out-Null
$c = Get-Content "$Poc\pipeline\config.test.json" -Raw | ConvertFrom-Json
$c.audiobooks = @("$T\audiobooks"); $c.ebooks = @("$T\ebooks"); $c.library = "$T\library"; $c.work = "$T\work"
function Config($settle, $free, $streams) {
    foreach ($p in @{ settleSeconds = $settle; freeCardMB = $free; waitForStreams = $streams }.GetEnumerator()) { $c | Add-Member -NotePropertyName $p.Key -NotePropertyValue $p.Value -Force }
    [IO.File]::WriteAllText("$T\config.json", ($c | ConvertTo-Json -Depth 5))
}
function Auto { & node "$Poc\pipeline\readalong.mjs" auto --config "$T\config.json" | Out-Host }
function Now { $s = Get-Content "$T\work\status.json" -Raw -Encoding UTF8 | ConvertFrom-Json; "$(@($s.books)[0].state)$(if ($s.waiting) { " / waiting: $($s.waiting)" })" }
$script:bad = 0
function Expect($what, $pattern) { $n = Now; if ($n -match $pattern) { "ok   - $what  ($n)" } else { $script:bad++; "FAIL - $what  ($n)" } }
$pub = "$T\library\Oscar Wilde\The Happy Prince M4B\The Happy Prince M4B.epub"; if (-not (Test-Path "$T\work")) { New-Item -ItemType Directory "$T\work" | Out-Null }
Config 3600 100 $false; Auto; Expect 'no ebook yet' '^needs ebook$'
Copy-Item -LiteralPath "$from\The Happy Prince and Other Tales.epub" "$T\ebooks\dropped in.epub"
Auto; Expect 'ebook dropped into the Ebooks folder is matched, but may still be arriving' '^ready$'
Config 1 999999 $false; Start-Sleep 2; Auto; Expect 'graphics card too full: waits' 'ready / waiting: only \d+ MB'
Config 1 100 $false
$one = Start-Process node -ArgumentList "`"$Poc\pipeline\readalong.mjs`" auto --config `"$T\config.json`"" -WindowStyle Hidden -PassThru; Start-Sleep 6
$m = (Get-Content "$T\work\status.json" -Raw | ConvertFrom-Json).making; if ($m.title -eq 'The Happy Prince M4B') { "ok   - status says what is being made  ($($m.title))" } else { $script:bad++; 'FAIL - status does not say what is being made' }
$t0 = Get-Date; Auto; if (((Get-Date) - $t0).TotalSeconds -lt 5 -and -not $one.HasExited) { 'ok   - a second run steps back while the first one works' } else { $script:bad++; 'FAIL - second run' }
$one.WaitForExit(); Expect 'made and published' '^done$'
$h = (Get-FileHash -LiteralPath $pub).Hash; $t0 = Get-Date; Auto; if ((Get-FileHash -LiteralPath $pub).Hash -eq $h) { "ok   - nothing new: nothing is made  ($([int]((Get-Date) - $t0).TotalMilliseconds) ms)" } else { $script:bad++; 'FAIL - made again without a reason' }
Move-Item "$book\The Happy Prince.m4b" "$T\away.m4b"; [IO.File]::WriteAllBytes("$book\The Happy Prince.m4b", (New-Object byte[] 1000)); Config 3600 100 $false; Auto; $n = Now; Remove-Item "$book\The Happy Prince.m4b"; Move-Item "$T\away.m4b" "$book\The Happy Prince.m4b"
if ($n -notmatch '^done') { "ok   - another audiobook file: no longer called done  ($n)" } else { $script:bad++; "FAIL - changed audiobook not noticed ($n)" }
Auto; Expect 'the original file is back: done again, not made again' '^done$'
Add-Content -LiteralPath "$T\ebooks\dropped in.epub" -Value ' '; Auto; Expect 'a different ebook file: in line to be made again' '^ready$'
$opf = & python -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print(z.read([n for n in z.namelist() if n.endswith('.opf')][0]).decode())" $pub
if ("$opf" -match '<dc:title[^>]*>The Happy Prince M4B<') { 'ok   - title comes from the audiobook folder' } else { $script:bad++; 'FAIL - title' }
if ($script:bad) { "$($script:bad) failed"; exit 1 } else { 'all passed' }
