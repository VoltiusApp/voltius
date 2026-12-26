param(
  [string]$VoltiusTag = 'latest',
  [switch]$Competitors,
  [int]$IdleSeconds = 90,
  [string]$OutDir = 'perf-out'
)
. (Join-Path $PSScriptRoot 'common.ps1')

$apps = Install-Apps $VoltiusTag $Competitors

$rows = @()
foreach ($a in $apps) {
  Write-Host "== $($a.name): $($a.exe)"
  if (-not $a.exe) { $rows += [pscustomobject]@{ app = $a.name; privateWsMB = 'not installed' }; continue }
  Kill-Name $a.proc; Start-Sleep 3
  $proc = Start-Process $a.exe -PassThru
  $samples = @()
  $step = [math]::Max(10, [math]::Floor($IdleSeconds / 3))
  for ($t = $step; $t -le $IdleSeconds; $t += $step) {
    Start-Sleep $step
    $m = Measure-Tree $proc.Id; $samples += $m
    Write-Host ("  t={0}s procs={1} privateWS={2}MB WS={3}MB" -f $t, $m.procs, $m.privateWsMB, $m.wsMB)
  }
  Shot (Join-Path $OutDir (($a.name -replace '[^\w]', '_') + '.png'))
  $dir = Split-Path $a.exe
  $last = $samples[-1]
  $rows += [pscustomobject]@{
    app = $a.name
    privateWsMB = $last.privateWsMB
    wsMB = $last.wsMB
    peakPrivateWsMB = ($samples | Measure-Object privateWsMB -Maximum).Maximum
    procs = $last.procs
    installMB = [math]::Round(((Get-ChildItem $dir -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB)
  }
  Kill-Tree $proc.Id $a.proc
}

$rows | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
$rows | ConvertTo-Json | Set-Content (Join-Path $OutDir 'results.json')
if ($env:GITHUB_STEP_SUMMARY) {
  $md = @("## Idle memory after ${IdleSeconds}s, cold start", '',
    '| App | Private working set | Working set | Peak private | Processes | Install folder |',
    '| --- | --- | --- | --- | --- | --- |')
  $md += $rows | ForEach-Object { "| $($_.app) | $($_.privateWsMB) MB | $($_.wsMB) MB | $($_.peakPrivateWsMB) MB | $($_.procs) | $($_.installMB) MB |" }
  $md += '', 'Private working set is the Task Manager figure, summed over the app and its child processes (WebView2 included). Install folder excludes the shared WebView2 runtime.'
  $md -join "`n" | Add-Content $env:GITHUB_STEP_SUMMARY
}
