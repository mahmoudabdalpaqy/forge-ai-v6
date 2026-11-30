# Forge P0 Windows validation launcher — fail-fast, preserves exit codes, logs everything.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$log = Join-Path $root 'ci-windows-log.txt'
function Log($m) { $m | Tee-Object -FilePath $log -Append }
Set-Location $root
'' | Out-File $log
Log "Forge P0 Windows validation - $(Get-Date -Format o)"
Log "OS: $([System.Environment]::OSVersion.VersionString)"
Log "PowerShell: $($PSVersionTable.PSVersion)"
try {
  Log "node: $(node --version)"
  Log "npm: $(npm --version)"
  Log '--- npm ci ---'
  npm ci --no-audit --no-fund 2>&1 | Tee-Object -FilePath $log -Append
  if ($LASTEXITCODE -ne 0) { Log "npm ci FAILED (exit $LASTEXITCODE)"; exit $LASTEXITCODE }
  Log '--- node scripts/ci.mjs ---'
  node scripts/ci.mjs 2>&1 | Tee-Object -FilePath $log -Append
  if ($LASTEXITCODE -ne 0) { Log "CI FAILED (exit $LASTEXITCODE)"; exit $LASTEXITCODE }
  Log 'ALL STEPS PASSED'
  exit 0
} catch {
  Log "FATAL: $_"
  exit 1
}
