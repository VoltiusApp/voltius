param(
  [string]$VoltiusTag = 'latest',
  [switch]$Competitors,
  [ValidateSet('explore', 'ssh')][string]$Mode = 'ssh',
  [string]$Only = '',
  [int]$IdleSeconds = 90,
  [int]$SettleSeconds = 300,
  [string]$OutDir = 'perf-out'
)
. (Join-Path $PSScriptRoot 'common.ps1')
$OutDir = (Resolve-Path $OutDir).Path
$sshUser = 'benchuser'; $sshPass = 'Vq7-Lm2x-Zt9k'

function Start-Sshd {
  Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 | Out-Null
  New-Item -Force HKLM:\SOFTWARE\OpenSSH | Out-Null
  New-ItemProperty -Force -Path HKLM:\SOFTWARE\OpenSSH -Name DefaultShell -PropertyType String -Value "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" | Out-Null
  $cfg = "$env:ProgramData\ssh\sshd_config"
  if (-not (Test-Path $cfg)) { Start-Service sshd; Stop-Service sshd }
  (Get-Content $cfg) -notmatch '^\s*AllowGroups' | Set-Content $cfg
  Start-Service sshd
  New-LocalUser -Name $sshUser -Password (ConvertTo-SecureString $sshPass -AsPlainText -Force) -PasswordNeverExpires -AccountNeverExpires | Out-Null
  Add-LocalGroupMember -Group Administrators -Member $sshUser
  $askpass = Join-Path $dl 'askpass.cmd'; "@echo $sshPass" | Set-Content $askpass
  $env:SSH_ASKPASS = $askpass; $env:SSH_ASKPASS_REQUIRE = 'force'
  $r = ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=NUL "$sshUser@127.0.0.1" 'echo sshd-ok' 2>&1
  Write-Host "sshd check: $r"
  Remove-Item Env:SSH_ASKPASS, Env:SSH_ASKPASS_REQUIRE
}
function Enable-WebView2Debug($exeNames) {
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
  foreach ($hive in 'HKCU:\Software', 'HKLM:\SOFTWARE') {
    $key = "$hive\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
    New-Item -Force $key | Out-Null
    foreach ($n in $exeNames) { New-ItemProperty -Force -Path $key -Name $n -Value '--remote-debugging-port=9222' | Out-Null }
  }
}
Add-Type -Namespace Perf -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);'
function Launch($a) {
  $p = if ($a.key -in 'voltius', 'reach') { Start-Process $a.exe -PassThru }
  else { Start-Process $a.exe -ArgumentList '--remote-debugging-port=9222' -PassThru }
  Start-Sleep 15
  Get-Process -Id (Tree-Ids $p.Id) -ErrorAction SilentlyContinue | Where-Object MainWindowHandle -ne 0 |
    ForEach-Object { [Perf.Win]::ShowWindow($_.MainWindowHandle, 3) | Out-Null }
  $p
}
function Remote-Shells {
  @(Get-CimInstance Win32_Process -Filter "name='powershell.exe'" | Where-Object { (Invoke-CimMethod -InputObject $_ -MethodName GetOwner).User -eq $sshUser })
}
function Sample($rootId, $label) {
  $m = Measure-Tree $rootId
  Write-Host ("  {0} procs={1} privateWS={2}MB commit={3}MB WS={4}MB" -f $label, $m.procs, $m.privateWsMB, $m.commitMB, $m.wsMB)
  foreach ($r in ($m.byRole.Keys | Sort-Object)) { Write-Host ("    {0,-32} x{1} privateWS={2}MB commit={3}MB" -f $r, $m.byRole[$r].n, $m.byRole[$r].privateWsMB, $m.byRole[$r].commitMB) }
  $m | Add-Member -NotePropertyName label -NotePropertyValue $label -PassThru
}

Enable-WebView2Debug @('voltius.exe', 'reach.exe')
Start-Sshd
$apps = Install-Apps $VoltiusTag $Competitors $Only

$rows = @()
foreach ($a in $apps) {
  Write-Host "== $($a.name): $($a.exe)"
  if (-not $a.exe) { $rows += [pscustomobject]@{ app = $a.name; error = 'not installed' }; continue }
  Kill-Name $a.proc; Start-Sleep 3
  $proc = Launch $a
  Start-Sleep ([math]::Max(0, $IdleSeconds - 15))
  $idle = Sample $proc.Id "idle ${IdleSeconds}s"
  Shot (Join-Path $OutDir "$($a.key)-idle.png")
  $samples = @()
  if ($Mode -eq 'explore') {
    node (Join-Path $PSScriptRoot 'explore.mjs') $a.key $OutDir
  } else {
    node (Join-Path $PSScriptRoot 'drive.mjs') $a.key $OutDir '127.0.0.1' $sshUser $sshPass $a.exe
    $driven = "exit $LASTEXITCODE, $((Remote-Shells).Count) remote shells"
    Write-Host "  driven: $driven"
    for ($t = 30; $t -le $SettleSeconds; $t += 30) { Start-Sleep 30; $samples += Sample $proc.Id "3 tabs +${t}s" }
  }
  Shot (Join-Path $OutDir "$($a.key)-end.png")
  Get-CimInstance Win32_Process | Where-Object { (Tree-Ids $proc.Id) -contains [int]$_.ProcessId } |
    ForEach-Object { "$($_.ProcessId) $(Proc-Role $_) $($_.CommandLine)" } | Set-Content (Join-Path $OutDir "$($a.key)-procs.txt")
  $last = if ($samples) { $samples[-1] } else { $idle }
  $rows += [pscustomobject]@{
    app = $a.name; driven = $driven
    idlePrivateWsMB = $idle.privateWsMB; idleCommitMB = $idle.commitMB
    tabsPrivateWsMB = $last.privateWsMB; tabsCommitMB = $last.commitMB
    peakTabsPrivateWsMB = ($samples | Measure-Object privateWsMB -Maximum).Maximum
    byRole = $last.byRole; samples = $samples
  }
  Kill-Tree $proc.Id $a.proc
  Remote-Shells | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

$rows | Format-Table app, driven, idlePrivateWsMB, idleCommitMB, tabsPrivateWsMB, tabsCommitMB, peakTabsPrivateWsMB -AutoSize | Out-String -Width 200 | Write-Host
$rows | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $OutDir 'scenario.json')
if ($env:GITHUB_STEP_SUMMARY) {
  $md = @("## Idle ${IdleSeconds}s, then 3 SSH tabs printing 20,000 lines, ${SettleSeconds}s settle", '',
    '| App | Driven | Idle private WS | Idle commit | 3 tabs private WS | 3 tabs commit | Peak private WS |',
    '| --- | --- | --- | --- | --- | --- | --- |')
  $md += $rows | ForEach-Object { "| $($_.app) | $($_.driven) | $($_.idlePrivateWsMB) | $($_.idleCommitMB) | $($_.tabsPrivateWsMB) | $($_.tabsCommitMB) | $($_.peakTabsPrivateWsMB) |" }
  $md -join "`n" | Add-Content $env:GITHUB_STEP_SUMMARY
}
exit 0
