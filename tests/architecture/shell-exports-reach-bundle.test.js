// tests/architecture/shell-exports-reach-bundle.test.js
// The hazard this pins: packages/tool-runtime/browser-entry.js carries a HAND-MAINTAINED list of what it imports from shell.js
// and re-exports on ForgeToolRuntime. A new export in shell.js therefore exists in source, passes tsc, passes lint, and is
// undefined in the page - the same class as "npm run build does not rebuild the core bundle". showStorageTooSmall hit it:
// the surface was written, the strings were keyed, and the boot file called a function that was not on the root.
//
// The check is on source, deliberately: it compares the named exports of shell.js with the names browser-entry.js puts on the
// runtime root, so the failure is reported as "shell.js exports X and the page cannot see it" rather than as a missing node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../../packages/tool-runtime/shell.js', import.meta.url), 'utf8');
const entry = readFileSync(new URL('../../packages/tool-runtime/browser-entry.js', import.meta.url), 'utf8');

function shellExports(src) {
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z0-9_$]+)/gm)) names.add(m[1]);
  return names;
}

function rootNames(src) {
  const line = src.split('\n').find((l) => l.includes('root.ForgeToolRuntime = Object.freeze({'));
  assert.ok(line, 'browser-entry.js no longer assigns root.ForgeToolRuntime = Object.freeze({...}); this test must be updated');
  const body = line.slice(line.indexOf('{') + 1, line.lastIndexOf('}'));
  return new Set(body.split(',').map((x) => x.trim()).filter(Boolean));
}

test('every export of shell.js reaches the runtime root the page uses', () => {
  const exported = shellExports(shell);
  const onRoot = rootNames(entry);
  const missing = [...exported].filter((n) => !onRoot.has(n));
  assert.deepEqual(missing, [], `shell.js exports ${missing.join(', ')} and browser-entry.js does not put it on ForgeToolRuntime, so the page cannot see it`);
  // describeLocalModel and localModelSentence come from local-model-status.js (re-exported by shell.js with 'export ... from', which the regex above does not see).
  // The provider-timing names come from provider-timing.js the same way: the page reads its timing rules off the root.
  // reviewNoChangeLine comes from review-line.js, re-exported by shell.js, for the same reason.
  // refusalKind / refusalNudge / refusalSentence come from packages/quality/refusal.js: the page reads the refusal rule off the root.
  // gateLine comes from packages/quality/gate-line.js (the V5 gate sentence), imported by browser-entry.js directly.
  // pendingLines / mountPendingSurface come from packages/approvals/pending-surface.js: the page reads the approval surface off the
  // root, and its sentences are shell.pending.* keys in shell.js.
  // isCut / cutLine come from packages/tool-runtime/reply-cut.js: the page reads the truncation rule off the root.
  // The other direction: a name on the root that shell.js does not export is a typo that silently becomes undefined.
  const phantom = [...onRoot].filter((n) => !exported.has(n) && !/^(installToolRuntime|renderPanel|panelText|FLAG|LANG_KEY|TOOL_RECORDS|TOOL_LABELS|LATIN_LABEL_IDS|toolLabel|labelIds|describeLocalModel|localModelSentence|gateLine|probePlan|behaviourCheck|behaviourLine|probeError|probeOnly|isLightModel|pickDefaultModel|defaultModelNote|LIGHT_TAG|LARGE_TAG|LOCAL_KINDS|isLocalKind|firstTokenMs|localFirstTokenMs|stallMs|coolSecondsFor|stopAfterLocalFailure|waitNote|reviewNoChangeLine|refusalKind|refusalNudge|refusalSentence|localFailureLine|localFailureReason|localFailureNext|pendingLines|mountPendingSurface|isCut|cutLine)$/.test(n));
  assert.deepEqual(phantom, [], `browser-entry.js puts ${phantom.join(', ')} on ForgeToolRuntime but shell.js does not export it`);
});
