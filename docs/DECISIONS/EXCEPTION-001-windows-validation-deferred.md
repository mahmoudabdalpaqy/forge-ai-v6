# EXCEPTION-001 - Windows validation deferred to final qualification

Type: recorded phase-gate exception (spec section 14, "أو تسجيل استثناء مع سبب وموافقة صريحة")
Status: ACTIVE until final qualification
Date recorded: 2026-12-01

## What is deferred
The P0 exit gate requires a real run on the target OS (Windows). That run has not happened and
cannot happen from the build environment (no Windows host, no PowerShell, no emulator that
counts as Windows proof).

## User decision (original message, not a paraphrase)
- Channel: WhatsApp, 2026-12-01 07:49:27 (Africa/Cairo)
- Message id: wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUM0N0ZFNEQyQzQ4QzU0MEMzNDkxRUZFRDRERkI4ODcA
- User's words: "نا هختبر فى الاخر لما تخلص المراحل كلها"
  (He will run the Windows test at the end, after all phases are done.)

## Scope of this exception
- It defers ONLY the user-machine Windows execution of the bounded diagnostic
  (scripts/ci-windows.ps1 + the shipped package).
- It does NOT mark Windows as passed, and does NOT waive any other gate: lint, syntax, unit
  tests, build, check:dist and every later phase's own gates still apply and must pass.
- It does NOT authorize cloud inference/fallback, project uploads, spending, or resuming other
  projects.

## Conditions while the exception is active
- Windows stays DEFERRED BY USER in IMPLEMENTATION_STATUS.md and in every phase report until the
  final qualification run.
- No mid-build request for the user's device; the run happens once, at the end, with the same
  one-command launcher.
- The build environment remains Linux; every claim about Windows stays "unproven".

## What closes it
The user runs `powershell -ExecutionPolicy Bypass -File scripts\ci-windows.ps1` on a Windows host
and the resulting ci-windows-log.txt is reviewed (expected: 6 CI steps PASS, "CI: all steps
passed"). Then the Windows gate flips from DEFERRED to PASSED and this exception is closed.
