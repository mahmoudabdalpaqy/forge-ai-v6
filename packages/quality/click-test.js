/* global TextEncoder */
// P6 slice 4: the click-test CheckSpec WRAPS the V5 safe-interaction test (app13 clickErrors/clickTest). V5 is not edited and
// stays in the regression manifest. This maps clickErrors' result shape ({n, tested, skipped, passed, timedOut, errs, log}) to a
// CheckResult of kind click-test, and records the log as an artifact. It does not run a click test itself: the V5 code runs in
// the page sandbox, so a caller hands over what Forge.preview.clickErrors returned.
/** @param {{n:number,tested:number,skipped:number,passed:number,timedOut:boolean,errs:string[],log:string[]}} v5 */
export async function clickTestToResult(id, v5, deps = {}) {
  const base = { id, kind: 'click-test', adapter: 'v5-click-test', source: 'declared', parserEvidence: 'real-output' };
  const ok = v5 && [v5.n, v5.tested, v5.skipped, v5.passed].every((x) => Number.isInteger(x) && x >= 0) && Array.isArray(v5.errs) && Array.isArray(v5.log);
  if (!ok) return { result: { ...base, state: 'inconclusive', reason: 'the V5 click test returned nothing usable', exitCode: 0 }, artifacts: [] };
  const failed = v5.errs.length;
  const counts = { total: v5.tested + v5.skipped, passed: Math.max(0, v5.tested - failed), failed, skipped: v5.skipped, todo: 0, unit: 'control exercised' };
  const findings = [];
  if (v5.timedOut) findings.push({ kind: 'click-timeout', message: 'the V5 click test hit its time limit; later controls were not exercised' });
  if (v5.skipped) findings.push({ kind: 'click-skipped', message: `${v5.skipped} control(s) skipped by the V5 safety rules (not exercised)` });
  const artifacts = [];
  if (deps.sha256) {
    const bytes = new TextEncoder().encode(v5.log.join('\n'));
    artifacts.push({ step: 0, kind: 'click-log', size: bytes.length, sha256: await deps.sha256(bytes), redactions: 0 });
  }
  const failedUnits = failed > 0;
  const result = { ...base, counts, findings, exitCode: failedUnits ? 1 : 0 };
  if (v5.timedOut && !failedUnits) return { result: { ...result, state: 'inconclusive', reason: 'the V5 click test timed out before it finished' }, artifacts };
  if (v5.tested === 0) return { result: { ...result, state: 'inconclusive', reason: `zero controls exercised (${v5.n} eligible, ${v5.skipped} skipped) (Q1)` }, artifacts };
  return { result: { ...result, state: failedUnits ? 'fail' : 'pass', reason: failedUnits ? `${failed} control(s) raised an error after being clicked` : `${v5.passed} control(s) clicked without an error` }, artifacts };
}
