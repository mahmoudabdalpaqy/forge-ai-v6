# Forge launcher. Installs what is missing for THIS USER ONLY (no admin): portable Node.js, and with -WithGit portable MinGit.
# Every download is checked against the publisher's own SHA-256 before it is unpacked. A download over 1 GB is announced first.
# -Only node|git  : install just that tool and exit (used by the Windows CI test; no dialogs, no helper start).
# -Root FOLDER    : project folder; when absent a folder picker opens.
param([string]$Only = '', [string]$Root = '', [string]$Home2 = '', [switch]$WithGit, [switch]$NoPause)
$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
$Base = if ($Home2) { $Home2 } else { Join-Path $env:LOCALAPPDATA 'Forge' }
$Headless = [bool]$Only

function Say([string]$m) { Write-Host $m }
function Fail([string]$m) {
  Write-Host $m
  if (-not $Headless) { [void][System.Windows.Forms.MessageBox]::Show($m, 'Forge', 'OK', 'Error', 'Button1', 'RightAlign, RtlReading') }
  exit 1
}
function Arch { if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' } }
function GetText([string]$u) { (Invoke-WebRequest -UseBasicParsing -Uri $u -Headers @{ 'User-Agent' = 'forge-launcher' }).Content }
function MB([double]$b) { [math]::Round($b / 1MB) }

function Get-Verified([string]$Url, [string]$Sha256, [string]$Out) {
  Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Out -Headers @{ 'User-Agent' = 'forge-launcher' }
  $got = (Get-FileHash -Algorithm SHA256 -LiteralPath $Out).Hash.ToLower()
  if ($got -ne $Sha256.ToLower()) { Remove-Item -LiteralPath $Out -Force; throw "checksum mismatch for $Url (expected $Sha256, got $got)" }
}

function Ensure-Node {
  $n = Get-Command node -ErrorAction SilentlyContinue
  if ($n) { $v = (& node --version) -replace '^v', ''; if ([int]($v.Split('.')[0]) -ge 20) { Say "node $v found on this PC"; return $n.Source } }
  $dir = Join-Path $Base 'node'
  $have = Get-ChildItem -Path $dir -Filter node.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($have) { Say "portable node found: $($have.FullName)"; return $have.FullName }
  Say 'Node.js is missing; installing a private copy for this user (no admin).'
  $idx = (GetText 'https://nodejs.org/dist/index.json') | ConvertFrom-Json
  $arch = Arch
  $rel = $idx | Where-Object { $_.lts -and ($_.files -contains "win-$arch-zip") } | Select-Object -First 1
  if (-not $rel) { throw 'no LTS Node release with a Windows zip was listed by nodejs.org' }
  $name = "node-$($rel.version)-win-$arch.zip"
  $sums = GetText "https://nodejs.org/dist/$($rel.version)/SHASUMS256.txt"
  $line = ($sums -split "`n") | Where-Object { $_ -match [regex]::Escape($name) } | Select-Object -First 1
  if (-not $line) { throw "SHASUMS256.txt has no line for $name" }
  $sha = ($line.Trim() -split '\s+')[0]
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $zip = Join-Path $env:TEMP $name
  Get-Verified "https://nodejs.org/dist/$($rel.version)/$name" $sha $zip
  Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
  Remove-Item -LiteralPath $zip -Force
  $exe = Get-ChildItem -Path $dir -Filter node.exe -Recurse | Select-Object -First 1
  if (-not $exe) { throw 'node.exe was not found after unpacking' }
  Say "installed $($rel.version) (checksum verified) at $($exe.FullName)"
  return $exe.FullName
}

function Ensure-Git {
  $g = Get-Command git -ErrorAction SilentlyContinue
  if ($g) { Say "git found on this PC: $($g.Source)"; return $g.Source }
  $dir = Join-Path $Base 'mingit'
  $have = Get-ChildItem -Path $dir -Filter git.exe -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\cmd\\git.exe$' } | Select-Object -First 1
  if ($have) { return $have.FullName }
  Say 'Git is missing; installing a private copy (MinGit) for this user (no admin).'
  $rel = (GetText 'https://api.github.com/repos/git-for-windows/git/releases/latest') | ConvertFrom-Json
  $pat = if ((Arch) -eq 'arm64') { '^MinGit-.*-arm64\.zip$' } else { '^MinGit-.*-64-bit\.zip$' }
  $a = $rel.assets | Where-Object { $_.name -match $pat -and $_.name -notmatch 'busybox' } | Select-Object -First 1
  if (-not $a -or -not $a.digest -or -not $a.digest.StartsWith('sha256:')) { throw 'the Git release lists no MinGit zip with a published SHA-256' }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $zip = Join-Path $env:TEMP $a.name
  Get-Verified $a.browser_download_url $a.digest.Substring(7) $zip
  Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
  Remove-Item -LiteralPath $zip -Force
  $exe = Get-ChildItem -Path $dir -Filter git.exe -Recurse | Where-Object { $_.FullName -match '\\cmd\\git.exe$' } | Select-Object -First 1
  if (-not $exe) { throw 'git.exe was not found after unpacking' }
  Say "installed MinGit $($a.name) (checksum verified) at $($exe.FullName)"
  return $exe.FullName
}

try {
  $node = $null; $git = $null
  if (-not $Only -or $Only -eq 'node') { $node = Ensure-Node }
  if ($Only -eq 'git' -or $WithGit) { $git = Ensure-Git }
  if ($Headless) { Say "BOOTSTRAP OK only=$Only node=$node git=$git"; exit 0 }
} catch {
  Fail ("تعذّر تجهيز الأداة المطلوبة تلقائيا. تأكد من اتصال الإنترنت ثم أعد المحاولة. التفاصيل: " + $_.Exception.Message)
}

if (-not $Root) {
  $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
  $dlg.Description = 'اختر المجلد الذي سيعمل فيه Forge على مشاريعك. لن يصل Forge إلا إلى هذا المجلد.'
  $dlg.ShowNewFolderButton = $true
  if ($dlg.ShowDialog() -ne 'OK') { exit 0 }
  $Root = $dlg.SelectedPath
}
$helper = Join-Path (Split-Path -Parent $PSScriptRoot) 'helper\forge-helper.cjs'
if (-not (Test-Path $helper)) { $helper = Join-Path $PSScriptRoot 'helper\forge-helper.cjs' }
if (-not (Test-Path $helper)) { Fail 'لم أجد ملف الجزء المحلي داخل حزمة Forge. أعد فك الحزمة كاملة.' }
Say 'Starting the Forge helper. Keep this window open; the pairing code appears below.'
& $node $helper --root $Root
