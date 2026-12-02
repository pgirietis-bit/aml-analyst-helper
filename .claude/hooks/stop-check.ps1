# Stop hook: run vitest and tsc; exit 2 (output on stderr) if either fails.
# Any unexpected error in this script also exits 2 (never 1), so it blocks the stop.
# Skips the checks when nothing changed since the last successful run.
try {
  $ErrorActionPreference = 'Continue'

  $root = if ($env:CLAUDE_PROJECT_DIR) { $env:CLAUDE_PROJECT_DIR } else { (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path }
  Set-Location -LiteralPath $root -ErrorAction Stop

  $stamp = Join-Path $PSScriptRoot '.last-pass'
  $sha = [System.Security.Cryptography.SHA256]::Create()
  function Get-TextHash([string]$text) {
    ([BitConverter]::ToString($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($text)))) -replace '-', ''
  }

  # Fingerprint = HEAD + hash of `git diff HEAD` + untracked files (names and contents)
  $head = (git rev-parse HEAD 2>$null | Out-String).Trim()
  $diff = (git diff HEAD 2>$null | Out-String)
  $untracked = @(git -c core.quotepath=off ls-files --others --exclude-standard 2>$null | Where-Object { $_ } | Sort-Object)
  $untrackedParts = foreach ($f in $untracked) {
    $h = if (Test-Path -LiteralPath $f -PathType Leaf) { (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash } else { 'missing' }
    "$f=$h"
  }
  $fingerprint = "$head`n$(Get-TextHash $diff)`n$(Get-TextHash (($untrackedParts) -join "`n"))"

  if ($head -and (Test-Path -LiteralPath $stamp)) {
    $saved = (Get-Content -Raw -LiteralPath $stamp).Trim()
    if ($saved -eq $fingerprint) { exit 0 }
  }

  # Never skip after a failure: drop the stamp before running.
  Remove-Item -LiteralPath $stamp -ErrorAction SilentlyContinue

  $failed = $false
  $report = ''

  $out = & npx.cmd vitest run 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { $failed = $true; $report += "=== npx vitest run FAILED ===`n$out`n" }

  $out = & npx.cmd tsc --noEmit 2>&1 | Out-String
  if ($LASTEXITCODE -ne 0) { $failed = $true; $report += "=== npx tsc --noEmit FAILED ===`n$out`n" }

  if ($failed) {
    [Console]::Error.WriteLine($report)
    exit 2
  }

  if ($head) { Set-Content -LiteralPath $stamp -Value $fingerprint -NoNewline }
  exit 0
}
catch {
  [Console]::Error.WriteLine("stop-check.ps1 crashed: $($_ | Out-String)")
  exit 2
}
