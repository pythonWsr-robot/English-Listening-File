param(
  [Parameter(Mandatory = $true)][int[]]$Repos,
  [string]$Workspace = '',
  [string]$Proxy = ''
)
$ErrorActionPreference = 'Stop'
$env:GIT_TERMINAL_PROMPT = '0'
if (-not $Workspace) { $Workspace = Split-Path -Parent (Split-Path -Parent $PSScriptRoot) }
if (-not $Workspace) { throw 'cannot resolve workspace' }

if (-not $env:GITHUB_TOKEN) { throw 'missing env GITHUB_TOKEN' }
$auth = 'AUTHORIZATION: basic ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("x-access-token:$env:GITHUB_TOKEN"))
$ORG = 'pythonWsr-robot'

function Invoke-Git([string]$Dir, [string[]]$GitArgs) {
  $out = & git -C $Dir @GitArgs 2>&1
  if ($LASTEXITCODE -ne 0) { throw ("git " + ($GitArgs -join ' ') + " failed:`n" + ($out -join "`n")) }
  return $out
}

foreach ($n in $Repos) {
  $name = "English-Listening-File-$n"
  $dir = Join-Path (Join-Path $Workspace 'repos') $name
  if (-not (Test-Path $dir)) { throw "no such dir: $dir" }
  Write-Host "`n=== $name ==="

  if (-not (Test-Path (Join-Path $dir '.git'))) {
    Invoke-Git $dir @('init', '-b', 'main') | Out-Null
    Write-Host '  git init'
  }
  Invoke-Git $dir @('config', 'core.autocrlf', 'false') | Out-Null
  Invoke-Git $dir @('config', 'core.quotepath', 'false') | Out-Null
  Invoke-Git $dir @('config', 'http.postBuffer', '524288000') | Out-Null
  Invoke-Git $dir @('config', 'user.name', 'pythonWsr-robot') | Out-Null
  Invoke-Git $dir @('config', 'user.email', '289222273+pythonWsr-robot@users.noreply.github.com') | Out-Null

  $staged = Invoke-Git $dir @('add', '-A')
  $status = Invoke-Git $dir @('status', '--porcelain')
  if ($status) {
    Invoke-Git $dir @('commit', '-m', "Add English listening files ($name)") | Out-Null
    Write-Host '  committed'
  } else { Write-Host '  nothing to commit' }

  $sw = [Diagnostics.Stopwatch]::StartNew()
  $url = "https://github.com/$ORG/$name.git"
  $proxyArgs = @()
  if ($Proxy) { $proxyArgs = @('-c', "http.proxy=$Proxy") }
  # 音频/视频等不可压缩的大文件：关闭 delta 搜索，显著加快 pack 速度
  $packArgs = @('-c', 'core.bigFileThreshold=1m', '-c', 'pack.window=0', '-c', 'pack.depth=0', '-c', 'pack.threads=4')
  $r = & git -C $dir @packArgs @proxyArgs -c "http.extraHeader=$auth" -c http.postBuffer=524288000 push $url main 2>&1
  if ($LASTEXITCODE -ne 0) { throw ("push failed: " + ($r -join "`n")) }
  Write-Host ("  pushed in {0:N0}s" -f $sw.Elapsed.TotalSeconds)
  $stat = & git -C $dir count-objects -vH 2>&1
  Write-Host ('  ' + (($stat | Where-Object { $_ -match 'size-pack' }) -join ''))
}
Write-Host "`nAll done."
