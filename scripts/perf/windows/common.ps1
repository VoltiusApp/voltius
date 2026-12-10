$ErrorActionPreference = 'Continue'
$dl = Join-Path $env:RUNNER_TEMP 'perf-dl'
New-Item -ItemType Directory -Force $dl, $OutDir | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$gh = @{ 'User-Agent' = 'voltius-perf'; Authorization = "Bearer $env:GITHUB_TOKEN" }
$roots = @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)})

function Fetch($url, $name) { $p = Join-Path $dl $name; Invoke-WebRequest -Uri $url -OutFile $p -UseBasicParsing; $p }
function Release-Asset($repo, $tag, $pattern) {
  $path = if ($tag -eq 'latest') { "releases/latest" } else { "releases/tags/$tag" }
  $rel = Invoke-RestMethod -Headers $gh "https://api.github.com/repos/$repo/$path"
  $asset = $rel.assets | Where-Object name -match $pattern | Select-Object -First 1
  if (-not $asset) { throw "no asset matching $pattern in $repo $($rel.tag_name)" }
  @{ url = $asset.browser_download_url; name = $asset.name; version = $rel.tag_name }
}
function Find-Exe($name, $roots) {
  Get-ChildItem -Path $roots -Recurse -Filter "$name.exe" -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch 'uninst|Update\.exe|\\resources\\' -and $_.DirectoryName -ne $dl } |
    Select-Object -First 1 -ExpandProperty FullName
}
function Tree-Ids($rootId) {
  $all = Get-CimInstance Win32_Process
  $ids = [System.Collections.Generic.List[int]]::new(); $ids.Add($rootId); $i = 0
  while ($i -lt $ids.Count) {
    foreach ($c in ($all | Where-Object ParentProcessId -eq $ids[$i])) { if (-not $ids.Contains([int]$c.ProcessId)) { $ids.Add([int]$c.ProcessId) } }
    $i++
  }
  $ids
}
function Proc-Role($p) {
  $type = if ($p.CommandLine -match '--type=([\w-]+)') { $Matches[1] } else { 'main' }
  if ($type -eq 'utility' -and $p.CommandLine -match '--utility-sub-type=[\w.]*?(\w+)Service') { $type = $Matches[1].ToLower() }
  "$($p.Name -replace '\.exe$', '')/$type"
}
function Measure-Tree($rootId) {
  $ids = Tree-Ids $rootId
  $info = @{}; Get-CimInstance Win32_Process | Where-Object { $ids -contains [int]$_.ProcessId } | ForEach-Object { $info[[int]$_.ProcessId] = $_ }
  $perf = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains [int]$_.IDProcess })
  $by = @{}
  foreach ($p in $perf) {
    $role = if ($info[[int]$p.IDProcess]) { Proc-Role $info[[int]$p.IDProcess] } else { $p.Name }
    if (-not $by[$role]) { $by[$role] = @{ privateWsMB = 0; commitMB = 0; n = 0 } }
    $by[$role].privateWsMB += $p.WorkingSetPrivate / 1MB; $by[$role].commitMB += $p.PrivateBytes / 1MB; $by[$role].n++
  }
  foreach ($r in @($by.Keys)) { $by[$r].privateWsMB = [math]::Round($by[$r].privateWsMB); $by[$r].commitMB = [math]::Round($by[$r].commitMB) }
  [pscustomobject]@{
    procs = $perf.Count
    privateWsMB = [math]::Round((($perf | Measure-Object WorkingSetPrivate -Sum).Sum) / 1MB)
    commitMB = [math]::Round((($perf | Measure-Object PrivateBytes -Sum).Sum) / 1MB)
    wsMB = [math]::Round((($perf | Measure-Object WorkingSet -Sum).Sum) / 1MB)
    byRole = $by
  }
}
function Shot($file) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save($file); $g.Dispose(); $bmp.Dispose()
}
function Kill-Name($n) { Get-Process -Name $n -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
function Kill-Tree($rootId, $name) {
  foreach ($id in (Tree-Ids $rootId)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  Kill-Name $name; Start-Sleep 5
}
function Install-Nsis($repo, $tag, $pattern, $exeName) {
  if ($exeName -eq 'voltius' -and $env:VOLTIUS_INSTALLERS) {
    $file = Get-ChildItem -LiteralPath $env:VOLTIUS_INSTALLERS -Recurse -File | Where-Object Name -match $pattern | Select-Object -First 1
    $a = @{ version = $env:VOLTIUS_REF_LABEL }
    $path = $file.FullName
  } else {
    $a = Release-Asset $repo $tag $pattern
    $path = Fetch $a.url $a.name
  }
  Start-Process $path '/S' -Wait
  @{ name = "$($repo.Split('/')[1]) $($a.version)"; exe = (Find-Exe $exeName $roots); proc = $exeName; key = $exeName.ToLower() }
}
function Install-App($key, $voltiusTag) {
  switch ($key) {
    'voltius' { Install-Nsis 'VoltiusApp/voltius' $voltiusTag '_x64-setup\.exe$' 'voltius' }
    'reach' { Install-Nsis 'alexandrosnt/Reach' 'latest' '_x64-setup\.exe$' 'reach' }
    'termix' { Install-Nsis 'Termix-SSH/Termix' 'latest' 'windows_x64_nsis\.exe$' 'termix' }
    'tabby' {
      $a = Release-Asset 'Eugeny/tabby' 'latest' 'portable-x64\.zip$'
      Expand-Archive (Fetch $a.url $a.name) (Join-Path $dl 'tabby') -Force
      @{ name = "tabby $($a.version)"; exe = (Find-Exe 'tabby' @(Join-Path $dl 'tabby')); proc = 'tabby'; key = 'tabby' }
    }
    'termius' {
      # Termius only publishes a moving "latest" installer; it launches itself after installing.
      Start-Process (Fetch 'https://download.termius.com/windows/Install%20Termius.exe' 'termius-setup.exe') '/S' -Wait
      Start-Sleep 20; Kill-Name 'Termius'
      $exe = Find-Exe 'Termius' @("$env:LOCALAPPDATA\Programs", $env:ProgramFiles)
      $ver = if ($exe) { (Get-Item $exe).VersionInfo.ProductVersion } else { '?' }
      @{ name = "Termius $ver"; exe = $exe; proc = 'Termius'; key = 'termius' }
    }
  }
}
function Install-Apps($voltiusTag, $competitors, $only = '') {
  $keys = if ($only) { $only.Split(',') } elseif ($competitors) { 'voltius', 'reach', 'termix', 'tabby', 'termius' } else { @('voltius') }
  @($keys | ForEach-Object { Install-App $_ $voltiusTag })
}
