# Keys exist only in this process and its child Aider process, never in this package or a file.
# -GeminiModel lets you change the model name without editing this file (Google announced gemini-3.1-flash-lite shuts down on 2027-05-07).
param([ValidateSet('Gemini','FreeLLMAPI')][string]$Mode = 'Gemini', [string]$GeminiModel = 'gemini/gemini-3.1-flash-lite')
$ErrorActionPreference = 'Stop'
$env:Path = "$env:USERPROFILE\.local\bin;" + $env:Path
if (-not (Get-Command aider -ErrorAction SilentlyContinue)) { throw 'Run SETUP-AIDER.bat first.' }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'Git is required.' }
$project = Join-Path $env:USERPROFILE 'forge-projects\demo'
New-Item -ItemType Directory -Force -Path $project | Out-Null
Write-Host 'Aider can read and change files you add. Use this demo folder first, not private work.'
Write-Host 'Never paste a key into the Aider conversation. Enter it only in the hidden prompt below.'
$names = @('GEMINI_API_KEY','OPENAI_API_KEY','OPENAI_API_BASE')
$previous = @{}
foreach ($n in $names) { $previous[$n] = [Environment]::GetEnvironmentVariable($n, 'Process') }
$secure = $null
$ptr = [IntPtr]::Zero
try {
  if ($Mode -eq 'Gemini') {
    Write-Host 'Use a Gemini project WITHOUT billing enabled. Do not attach a card or enable billing.'
    Write-Host 'Free quotas can change. This launcher does not enable billing or buy anything.'
    if ((Read-Host 'Type FREE to confirm this project has no billing') -cne 'FREE') { Write-Host 'Cancelled. Nothing was started.'; return }
    $secure = Read-Host 'Gemini key (hidden, this session only)' -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $env:GEMINI_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim()
    if ([string]::IsNullOrWhiteSpace($env:GEMINI_API_KEY)) { throw 'No key entered.' }
    if ($GeminiModel -notmatch '^gemini/[A-Za-z0-9._-]{3,60}$') { throw 'GeminiModel must look like gemini/<model-name>, for example gemini/gemini-3.1-flash-lite.' }
    $model = $GeminiModel
    Write-Host ('Model: ' + $model + '. Not the shortcut names gemini or gemini-exp.')
  } else {
    Write-Host 'Optional: start your own FreeLLMAPI on this PC first. Personal experiments only.'
    Write-Host 'Use only your existing free-tier keys. No extra accounts to evade limits.'
    $env:OPENAI_API_BASE = 'http://127.0.0.1:3001/v1'
    $secure = Read-Host 'Local FreeLLMAPI unified key (hidden, this session only)' -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $env:OPENAI_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim()
    if ([string]::IsNullOrWhiteSpace($env:OPENAI_API_KEY)) { throw 'No key entered.' }
    try { $catalog = Invoke-RestMethod -Uri ($env:OPENAI_API_BASE + '/models?execution_status=ready') -Headers @{ Authorization = ('Bearer ' + $env:OPENAI_API_KEY) } -TimeoutSec 15 }
    catch { throw 'Could not read the model list from FreeLLMAPI at 127.0.0.1:3001. Start your local FreeLLMAPI first, check the unified key, then run this again.' }
    $ids = @($catalog.data | ForEach-Object { $_.id } | Where-Object { $_ -and $_ -notmatch '^(auto|fusion)(:|$)' })
    if (-not $ids.Count) { throw 'No ready fixed model. Configure an existing free provider key in your local dashboard first.' }
    Write-Host 'Ready fixed models:'
    for ($i=0; $i -lt $ids.Count; $i++) { Write-Host (($i+1).ToString() + ': ' + $ids[$i]) }
    $choice = 0
    if (-not [int]::TryParse((Read-Host 'Choose one number'), [ref]$choice) -or $choice -lt 1 -or $choice -gt $ids.Count) { throw 'Invalid choice.' }
    $model = 'openai/' + $ids[$choice-1]
    Write-Host 'No auto routing selected by this launcher. Verify the selected provider has no billing enabled.'
    if ((Read-Host 'Type FREE to confirm') -cne 'FREE') { Write-Host 'Cancelled. Nothing was started.'; return }
  }
  # Ignore project-level .env and config; avoid persisting keys, telemetry and extra model calls.
  $emptyEnv = Join-Path ([IO.Path]::GetTempPath()) ('forge-aider-' + [guid]::NewGuid().ToString() + '.env')
  $emptyCfg = $emptyEnv + '.yml'
  [IO.File]::WriteAllText($emptyEnv, '')
  [IO.File]::WriteAllText($emptyCfg, '{}')
  Push-Location $project
  try {
    if (-not (Test-Path '.git')) { git init -q; if ($LASTEXITCODE -ne 0) { throw 'git init failed.' } }
    aider --model $model --weak-model $model --editor-model $model --edit-format whole --env-file $emptyEnv --config $emptyCfg --analytics-disable --no-check-update --no-show-release-notes --no-auto-commits --no-suggest-shell-commands
    if ($LASTEXITCODE -ne 0) { Write-Host 'Aider stopped with an error. Check free quota, model availability or connection. No paid fallback is configured here.' }
  } finally { Pop-Location }
} finally {
  if ($ptr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  if ($secure) { $secure.Dispose() }
  foreach ($n in $names) { [Environment]::SetEnvironmentVariable($n, $previous[$n], 'Process') }
  if ($emptyEnv) { Remove-Item -LiteralPath $emptyEnv -ErrorAction SilentlyContinue }
  if ($emptyCfg) { Remove-Item -LiteralPath $emptyCfg -ErrorAction SilentlyContinue }
}
