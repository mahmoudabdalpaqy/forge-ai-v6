# Forge P0 Windows validation launcher - fail-fast, preserves exit codes, logs everything.
# PS 5.1 safe: EAP=Stop is relaxed to Continue around NATIVE commands (npm/node),
# because native stderr merged with 2>&1 becomes error records that EAP=Stop would
# abort on (a warning is not a failure). Exit codes are checked explicitly after each step.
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
  $ErrorActionPreference = 'Continue'
  Log "node: $(node --version)"
  Log "npm: $(npm --version)"
  # One install only: ci.mjs does the clean-install (npm ci) step itself and fails fast on it.
  Log '--- node scripts/ci.mjs (includes npm ci clean-install) ---'
  node scripts/ci.mjs 2>&1 | Tee-Object -FilePath $log -Append
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($code -ne 0) { Log "CI FAILED (exit $code)"; exit $code }
  Log 'ALL STEPS PASSED'
  exit 0
} catch {
  Log "FATAL: $_"
  exit 1
}
