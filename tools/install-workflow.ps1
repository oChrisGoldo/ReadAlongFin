<#
.SYNOPSIS
  Installs the read-along workflow in its permanent place, beside the other GoldenArchives tools, and
  (with -Task) lets Windows run it by itself.

.DESCRIPTION
  files    build one self-contained readalong.mjs, copy it and Storyteller to
           %LOCALAPPDATA%\GoldenArchives\ReadAlong, create the book folders, write config.json if there is none
  hear     install speech recognition for it (Python with faster-whisper, about 450 MB), which checks where a book and its
           chapters begin; without it books are made as before, only their chapter starts are not checked
  task     create or update the scheduled task "Golden Archives - Read-Along": every 10 minutes it looks for
           new books and makes what is ready; it waits while the graphics card is busy
  untask   remove that scheduled task; files and books stay
  status   show the task, its last result and what the workflow knows

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\install-workflow.ps1 files
#>
param([ValidateSet('files', 'hear', 'task', 'untask', 'status')] [string]$Action = 'status', [int]$Minutes = 10)
$ErrorActionPreference = 'Stop'
. $PSScriptRoot\local.ps1
$Poc = Split-Path $PSScriptRoot; $Dev = $Local.dev
$Ours = Join-Path $env:LOCALAPPDATA 'GoldenArchives\ReadAlong'
$Books = $Local.books
$Name = 'Golden Archives - Read-Along'
$Node = (Get-Command node.exe).Source
$Silent = Join-Path $env:LOCALAPPDATA 'GoldenArchives\SilentTasks\silent-run.pyw'   # the runner the other tasks use

switch ($Action) {
    'files' {
        New-Item -ItemType Directory -Force $Ours, "$Ours\work" | Out-Null
        foreach ($f in 'Audiobooks', 'Ebooks', 'Read-Along') { New-Item -ItemType Directory -Force (Join-Path $Books $f) | Out-Null }
        Push-Location $Poc
        try {
            & $Node node_modules\esbuild\bin\esbuild pipeline\readalong.mjs --bundle --platform=node --format=esm --target=node22 --log-level=warning "--outfile=$Ours\readalong.mjs.new" --banner:js="/* Gold Read-Along workflow. Source: $($Poc -replace '\\','/')/pipeline */"
            if ($LASTEXITCODE) { throw 'build failed' }
        } finally { Pop-Location }
        Move-Item "$Ours\readalong.mjs.new" "$Ours\readalong.mjs" -Force
        Copy-Item (Join-Path $Poc 'pipeline\hear.py') "$Ours\hear.py" -Force
        robocopy (Join-Path $Dev 'tools\storyteller') "$Ours\storyteller" /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "copying Storyteller failed ($LASTEXITCODE)" }
        if (-not (Test-Path "$Ours\config.json")) {
            $c = [ordered]@{
                audiobooks = @("$Books\Audiobooks"); ebooks = @("$Books\Ebooks"); skip = @(); library = "$Books\Read-Along"; work = "$Ours\work"
                ffprobe = (Join-Path $Local.jellyfin 'ffprobe.exe')
                stalign = "$Ours\storyteller\node_modules\@storyteller-platform\align\dist\cli\bin.js"; freeCardMB = 4200
            }
            [IO.File]::WriteAllText("$Ours\config.json", ($c | ConvertTo-Json))
        }
        $hear = "$Ours\asr\Scripts\python.exe"; $c = Get-Content "$Ours\config.json" -Raw -Encoding UTF8 | ConvertFrom-Json
        if ((Test-Path $hear) -and $c.hear -ne $hear) { $c | Add-Member hear $hear -Force; [IO.File]::WriteAllText("$Ours\config.json", ($c | ConvertTo-Json)) }
        "installed in $Ours ($((Get-FileHash "$Ours\readalong.mjs").Hash.Substring(0,12).ToLower()))"
    }
    'hear' {
        $python = @('C:\Program Files\Python312\python.exe', (Get-Command python -ErrorAction SilentlyContinue).Source) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
        if (-not $python) { throw 'Python 3.10 or later is needed' }
        & $python -m venv "$Ours\asr"; & "$Ours\asr\Scripts\python.exe" -m pip install --disable-pip-version-check -q faster-whisper
        if ($LASTEXITCODE) { throw 'installing faster-whisper failed' }
        'speech recognition is installed; now run: files'
    }
    'task' {
        if (-not (Test-Path "$Ours\readalong.mjs")) { throw 'run "files" first' }
        $py = 'C:\Program Files\Python312\pythonw.exe'
        $a = New-ScheduledTaskAction -Execute $py -Argument "`"$Silent`" read-along `"$Node`" `"$Ours\readalong.mjs`" auto" -WorkingDirectory $Ours
        $t = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes $Minutes)
        $l = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"; $l.Delay = 'PT5M'; $l.Repetition = $t.Repetition
        $s = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 24)
        $p = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
        Register-ScheduledTask -TaskName $Name -Action $a -Trigger $t, $l -Settings $s -Principal $p -Force -Description "Makes read-along books from new EPUB and audiobook pairs in $Books. Remove with tools\install-workflow.ps1 untask." | Out-Null
        "task `"$Name`" runs every $Minutes minutes"
    }
    'untask' { Unregister-ScheduledTask -TaskName $Name -Confirm:$false; 'task removed' }
    'status' {
        $t = Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue
        if ($t) { $i = $t | Get-ScheduledTaskInfo; "task: $($t.State), last run $($i.LastRunTime), result $($i.LastTaskResult), next $($i.NextRunTime)" } else { 'task: not installed' }
        $f = "$Ours\work\status.json"
        if (Test-Path $f) { $s = Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json; "books checked $([datetime]$s.at)$(if ($s.making) { "; making $($s.making.title)" })$(if ($s.waiting) { "; waiting: $($s.waiting)" })"; $s.books | Group-Object { ($_.state -split '[:(]')[0].Trim() } | ForEach-Object { '  {0,4}  {1}' -f $_.Count, $_.Name } }
    }
}
