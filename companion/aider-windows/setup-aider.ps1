# Forge companion: install Aider from its official installer. No API key is stored.
$ErrorActionPreference = 'Stop'
# Older Windows PowerShell 5.1 builds may default to TLS 1.0/1.1, which aider.chat rejects.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host 'Install Git from https://git-scm.com/download/win then run this again.'
  exit 1
}
$env:Path = "$env:USERPROFILE\.local\bin;" + $env:Path
if (-not (Get-Command aider -ErrorAction SilentlyContinue)) {
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('aider-install-' + [guid]::NewGuid().ToString() + '.ps1')
  try {
    Invoke-WebRequest -UseBasicParsing -Uri 'https://aider.chat/install.ps1' -OutFile $tmp
    $global:LASTEXITCODE = 0
    & $tmp
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw 'Aider installer did not finish.' }
  } finally { Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue }
}
if (-not (Get-Command aider -ErrorAction SilentlyContinue)) { throw 'Aider is not on PATH. Close this window and run setup again.' }
& (Join-Path $PSScriptRoot 'start-aider.ps1') -Mode Gemini
