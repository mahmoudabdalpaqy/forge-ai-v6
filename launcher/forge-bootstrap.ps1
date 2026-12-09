# Forge launcher. Installs what is missing for THIS USER ONLY (no admin): portable Node.js, and with -WithGit portable MinGit.
# Every tool is PINNED to one known version and one SHA-256 written below, so nothing changes at a user's PC unless we change this
# file on purpose. Updating a pin is a decision: new version, new checksum from the publisher, a green bootstrap-windows run.
# A download over 1 GB is announced (size, place, free space) before it starts and can be declined.
# -Only node|git|ollama|model : install just that and exit (used by the Windows CI test; no dialogs, no helper start).
# -Model small|large          : with -Only model, which model to pull.
# -Root FOLDER    : project folder; when absent a folder picker opens.
param([string]$Only = '', [string]$Root = '', [string]$Home2 = '', [string]$Model = 'small', [switch]$WithGit, [switch]$NoPause)

# ---- pins (publisher checksums, read on 2026-12-05) ----
$NodeVersion = 'v26.14.0'   # Node.js LTS "Lithium", released 2026-11-30
$NodeSha = @{ x64 = '3a86e25cddbf8d669289f91130c59ba6b0d4a0f4726a5a1d85f26ea50806920c'; arm64 = '0ac064b041fe012ca8f95ee97f021f1d9538bb01b891d069a26a1874d1a17c20' }
$GitVersion = '2.56.1.2'    # MinGit, git-for-windows release v2.56.1.windows.2
$GitSha = @{ x64 = 'e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28'; arm64 = '84ae1d8b39131a6ad363004a3681cc9fa7490ce8eb82bc4f956fa047a2701caf' }
$GitTag = 'v2.56.1.windows.2'
$OllamaTag = 'v0.40.21'
$OllamaZip = @{ x64 = @{ name = 'ollama-windows-amd64.zip'; size = 1742541101; sha = 'fa72024c5efea1161a595d09838e045f2a100feb8ab0c01f4d5b3c9d92c64130' }
                arm64 = @{ name = 'ollama-windows-arm64.zip'; size = 463099856; sha = '6cd6e85c7a18a6d18bd16e0396bb920c8edadbdeda35b8cb021b8c4eb05a5d66' } }
$Models = @{ small = @{ tag = 'qwen2.5-coder:3b'; size = 1929912139 }; large = @{ tag = 'qwen2.5-coder:7b'; size = 4683087074 } }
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
  Say "Node.js is missing; installing a private copy $NodeVersion for this user (no admin)."
  $arch = Arch
  $name = "node-$NodeVersion-win-$arch.zip"
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $zip = Join-Path $env:TEMP $name
  Get-Verified "https://nodejs.org/dist/$NodeVersion/$name" $NodeSha[$arch] $zip
  Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
  Remove-Item -LiteralPath $zip -Force
  $exe = Get-ChildItem -Path $dir -Filter node.exe -Recurse | Select-Object -First 1
  if (-not $exe) { throw 'node.exe was not found after unpacking' }
  Say "installed $NodeVersion (checksum verified) at $($exe.FullName)"
  return $exe.FullName
}

function Ensure-Git {
  $g = Get-Command git -ErrorAction SilentlyContinue
  if ($g) { Say "git found on this PC: $($g.Source)"; return $g.Source }
  $dir = Join-Path $Base 'mingit'
  $have = Get-ChildItem -Path $dir -Filter git.exe -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.FullName -match '\\cmd\\git.exe$' } | Select-Object -First 1
  if ($have) { return $have.FullName }
  Say 'Git is missing; installing a private copy (MinGit) for this user (no admin).'
  $arch = Arch
  $name = if ($arch -eq 'arm64') { "MinGit-$GitVersion-arm64.zip" } else { "MinGit-$GitVersion-64-bit.zip" }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $zip = Join-Path $env:TEMP $name
  Get-Verified "https://github.com/git-for-windows/git/releases/download/$GitTag/$name" $GitSha[$arch] $zip
  Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
  Remove-Item -LiteralPath $zip -Force
  $exe = Get-ChildItem -Path $dir -Filter git.exe -Recurse | Where-Object { $_.FullName -match '\\cmd\\git.exe$' } | Select-Object -First 1
  if (-not $exe) { throw 'git.exe was not found after unpacking' }
  Say "installed MinGit $GitVersion (checksum verified) at $($exe.FullName)"
  return $exe.FullName
}

# Download sizes are decimal GB (what the publishers list); free space is binary GB (what Explorer shows).
function GB([double]$b) { ([math]::Round($b / 1e9, 1)).ToString([Globalization.CultureInfo]::InvariantCulture) }
function FreeGB([string]$path) { $di = New-Object IO.DriveInfo ([IO.Path]::GetPathRoot($path)); [math]::Round($di.AvailableFreeSpace / 1GB, 1) }
function Ask([string]$text, [string]$buttons) { [System.Windows.Forms.MessageBox]::Show($text, 'Forge', $buttons, 'Question', 'Button1', 'RightAlign, RtlReading') }

function Test-OllamaApi {
  try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:11434/api/version' -TimeoutSec 2 | Out-Null; return $true } catch { return $false }
}
# Where an Ollama really is, in the order that avoids installing a second copy: Forge's own folder, then PATH, then the two
# places the Windows installer puts it (per-user first, then machine-wide). A user who already runs Ollama must never be
# offered the 1.7 GB download for a duplicate - it happened on a real laptop with the Ollama app open in front of the user.
function Find-Ollama {
  $d = Join-Path $Base 'ollama'
  $e = Get-ChildItem -Path $d -Filter ollama.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($e) { return $e.FullName }
  $c = Get-Command ollama.exe -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($p in @((Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'), (Join-Path $env:ProgramFiles 'Ollama\ollama.exe'))) {
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  }
  return $null
}

function Ensure-Ollama([bool]$Ask) {
  $have = Find-Ollama
  if ($have) { Say "ollama found: $have"; return $have }
  # A server already answering is proof enough: use it instead of downloading a copy that would fight it for 11434.
  if (Test-OllamaApi) { Say 'Ollama is already running on this PC; Forge will use it. Nothing to download.'; return $null }
  $z = $OllamaZip[(Arch)]
  $free = FreeGB $Base
  if ($free -lt ([math]::Ceiling($z.size * 2.2 / 1GB))) { throw "not enough free space on the drive of $Base ($free GB free, about $([math]::Ceiling($z.size * 2.2 / 1GB)) GB needed to download and unpack)" }
  if ($Ask) {
    $msg = "النموذج الذكي المحلي يحتاج برنامج Ollama. حجم التنزيل حوالي $(GB $z.size) جيجابايت، ويُخزَّن في:`n$Base`n(المساحة الفارغة على هذا القرص: $free جيجابايت). لا يحتاج صلاحيات مدير.`n`nهل أنزّله الآن؟ إن اخترت لا، يعمل Forge بدونه، لكن النموذج المحلي سيبقى ناقصا."
    if ((Ask $msg 'YesNo') -ne 'Yes') { return $null }
  }
  Say "Downloading Ollama $OllamaTag ($(GB $z.size) GB) for this user (no admin)."
  $dir = Join-Path $Base 'ollama'
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $zip = Join-Path $Base $z.name
  Get-Verified "https://github.com/ollama/ollama/releases/download/$OllamaTag/$($z.name)" $z.sha $zip
  Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
  Remove-Item -LiteralPath $zip -Force
  $e = Find-Ollama
  if (-not $e) { throw 'ollama.exe was not found after unpacking' }
  Say "installed Ollama $OllamaTag (checksum verified) at $e"
  return $e
}

$script:AppPort = 0
function Pick-AppPort {
  foreach ($cand in 8787..8795) {
    $l = $null
    try { $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $cand); $l.Start(); $l.Stop(); $script:AppPort = $cand; return }
    catch { if ($l) { try { $l.Stop() } catch { } } }
  }
  [void][System.Windows.Forms.MessageBox]::Show('كل المنافذ من 8787 إلى 8795 مشغولة بتطبيقات أخرى على جهازك. أغلق التطبيقات التي لا تحتاجها أو أعد تشغيل الجهاز ثم افتح Forge مرة أخرى. لم يتغير شيء في ملفاتك.', 'Forge', 'OK', 'Warning')
  exit 1
}

function Start-Ollama([string]$exe) {
  $env:OLLAMA_MODELS = Join-Path $Base 'models'
  $env:OLLAMA_HOST = '127.0.0.1:11434'
  # Ollama panics on an origin like 'null', so the app is served from a local address (helper forge-serve.cjs) and only that address is allowed.
  $env:OLLAMA_ORIGINS = "http://127.0.0.1:$script:AppPort,http://localhost:$script:AppPort"
  try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:11434/api/version' -TimeoutSec 2 | Out-Null; Say 'ollama already running'; return } catch { }
  $log = Join-Path $Base 'ollama.log'
  $p = Start-Process -FilePath $exe -ArgumentList 'serve' -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError ($log + '.err')
  for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 1
    try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:11434/api/version' -TimeoutSec 2 | Out-Null; Say 'ollama is up'; return } catch { }
    if ($p.HasExited) { break }
  }
  Say ("ollama exited=" + $p.HasExited + " code=" + $(if ($p.HasExited) { $p.ExitCode } else { 'running' }))
  foreach ($f in @($log, ($log + '.err'))) { if (Test-Path $f) { Say "--- tail of $f"; Get-Content $f -Tail 25 | ForEach-Object { Say $_ } } }
  throw 'ollama did not start'
}

function Have-Model([string]$tag) {
  try { $t = (Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:11434/api/tags' -TimeoutSec 5).Content | ConvertFrom-Json; return [bool]($t.models | Where-Object { $_.name -eq $tag }) } catch { return $false }
}

function Pull-Model([string]$tag) {
  Say "Downloading model $tag (Ollama checks its own digests)."
  $body = @{ name = $tag; stream = $false } | ConvertTo-Json
  $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:11434/api/pull' -Method Post -Body $body -ContentType 'application/json' -TimeoutSec 7200
  $j = $r.Content | ConvertFrom-Json
  if ($j.status -ne 'success') { throw "model pull ended with status '$($j.status)'" }
  if (-not (Have-Model $tag)) { throw "the model $tag is not listed after the pull" }
  Say "model $tag installed"
}

function Choose-Model {
  $s = $Models.small; $l = $Models.large
  $free = FreeGB $Base
  # The RAM this machine really has decides which model is the default. The large one is the default at 8 GB and above:
  # it held 5.07 GB while loaded on an 8 GB two-core Windows runner and answered nine questions with no error, and its Arabic
  # is sound where the light model's is not. Only a machine below 8 GB falls back to the light model.
  $ram = 8
  try { $ram = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB) } catch { }
  $bigDefault = $ram -ge 8
  # "Yes" always means the default for THIS machine, so the buttons and the sentence above them cannot disagree.
  $lightDesc = 'أسرع ويحتاج ذاكرة أقل، لكن عربيته أضعف: قد يضع حروفا أجنبية داخل الجملة أو يكرر كلمة'
  $largeDesc = 'الأدق في العربية، وأول رد بعد فتح البرنامج هياخد دقيقة ونصف تقريبا على جهاز 8 جيجا'
  if ($bigDefault) {
    $defName = 'النموذج الكبير'; $otherName = 'النموذج الخفيف'
    $defSize = GB $l.size; $otherSize = GB $s.size
    $defDesc = $largeDesc; $otherDesc = $lightDesc
  } else {
    $defName = 'النموذج الخفيف'; $otherName = 'النموذج الكبير'
    $defSize = GB $s.size; $otherSize = GB $l.size
    $defDesc = $lightDesc; $otherDesc = $largeDesc
  }
  $msg = "أي نموذج محلي تريد أن أنزّله؟`n`nالجهاز فيه $ram جيجابايت رام، فالافتراضي هنا: $defName`n`nنعم: $defName، حوالي $defSize جيجابايت ($defDesc)`nلا: $otherName، حوالي $otherSize جيجابايت ($otherDesc)`nإلغاء: ليس الآن (يعمل Forge، والنموذج المحلي ناقص حتى يُنزَّل)`n`nيُخزَّن في: $Base`nالمساحة الفارغة: $free جيجابايت"
  switch (Ask $msg 'YesNoCancel') {
    'Yes' { if ($bigDefault) { return 'large' } else { return 'small' } }
    'No'  { if ($bigDefault) { return 'small' } else { return 'large' } }
    default { return '' }
  }
}

try {
  $node = $null; $git = $null
  Pick-AppPort
  if ($Only -eq 'port') { Say "APPPORT=$script:AppPort"; exit 0 }
  if ($Only -eq 'detect') {
    # Write-Output, not Say: a Windows check captures this line, and Write-Host is not on the success stream.
    $found = Find-Ollama
    Write-Output ("OLLAMA_FOUND=" + $(if ($found) { $found } else { 'none' }))
    Write-Output ("OLLAMA_API=" + $(if (Test-OllamaApi) { 'up' } else { 'down' }))
    exit 0
  }
  if ($script:AppPort -ne 8787 -and -not $Headless) {
    [void][System.Windows.Forms.MessageBox]::Show(("المنفذ 8787 مشغول بتطبيق آخر على جهازك، فاخترت منفذا فارغا: " + $script:AppPort + ". سيفتح Forge في المتصفح على هذا الرقم تلقائيا، ولا تحتاج إلى فعل شيء."), 'Forge', 'OK', 'Information', 'Button1', 'RightAlign, RtlReading')
  }
  if (-not $Only -or $Only -eq 'node') { $node = Ensure-Node }
  if ($Only -eq 'git' -or $WithGit) { $git = Ensure-Git }
  $oll = $null
  if ($Only -eq 'ollama' -or $Only -eq 'model') { $oll = Ensure-Ollama $false }
  if ($Only -eq 'model') { Start-Ollama $oll; $m = $Models[$Model]; if (-not $m) { throw "unknown model size '$Model'" }; if (-not (Have-Model $m.tag)) { Pull-Model $m.tag } }
  if ($Headless) { Say "BOOTSTRAP OK only=$Only node=$node git=$git ollama=$oll"; exit 0 }
} catch {
  Fail ("تعذّر تجهيز الأداة المطلوبة تلقائيا. تأكد من اتصال الإنترنت ثم أعد المحاولة. التفاصيل: " + $_.Exception.Message)
}

# Local model: ask once per launch while it is missing; "not now" continues without it.
try {
  $choicesFile = Join-Path $Base 'choices.json'
  $oll = Find-Ollama
  if (-not $oll -and -not (Test-OllamaApi)) { $oll = Ensure-Ollama $true }
  if (Test-OllamaApi) { Say 'an Ollama server is already answering on 127.0.0.1:11434; Forge will use it' }
  elseif ($oll) { Start-Ollama $oll }
  if (Test-OllamaApi) {
    $hasAny = (Have-Model $Models.small.tag) -or (Have-Model $Models.large.tag)
    if (-not $hasAny) {
      $pick = Choose-Model
      if ($pick) { Pull-Model $Models[$pick].tag } else { Say 'Local model skipped for now.' }
    }
  } else { Say 'Ollama skipped for now.' }
} catch {
  Write-Host ("local model setup stopped: " + $_.Exception.Message)
  [void][System.Windows.Forms.MessageBox]::Show("تعذّر تجهيز النموذج المحلي، وسيعمل Forge بدونه حاليا. السبب: " + $_.Exception.Message, 'Forge', 'OK', 'Warning', 'Button1', 'RightAlign, RtlReading')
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
$serve = Join-Path (Split-Path -Parent $helper) 'forge-serve.cjs'
# The built app, not the repository: serving the folder above it exposes a source checkout (.git, .env, the test tree) on the
# same port as the page. The packaged zip keeps index.html at its root, so that layout is still served as it is.
$appRoot = Split-Path -Parent (Split-Path -Parent $helper)
$appDir = if (Test-Path (Join-Path $appRoot 'dist\index.html')) { Join-Path $appRoot 'dist' } else { $appRoot }
Start-Process -FilePath $node -ArgumentList ('"' + $serve + '" "' + $appDir + '" ' + $script:AppPort) -WindowStyle Hidden | Out-Null
Start-Sleep -Seconds 1
if (-not $env:FORGE_NO_BROWSER) { Start-Process ("http://127.0.0.1:$script:AppPort/") }
Say 'Starting the Forge helper. Keep this window open; the pairing code appears below.'
& $node $helper --root $Root --origin ("http://127.0.0.1:$script:AppPort")
