// The page's entry to the tool runtime: one bundle, three globals.
//   window.ForgeToolStrings - the string table (t, readLang, keys, direction, MESSAGES), so the model port can translate its
//   notice and badge without importing ESM from a classic script.
//   window.ForgeToolRuntime - installToolRuntime and renderPanel, for the mount script.
//   window.ForgeFixLoop - the fix loop's own lines (attempt n of max, why it stopped, what still fails, whether the last
//   attempt's changes are still in place), so the panel and chat draw them from the table rather than building sentences.
// Nothing here draws, reads the network, or runs a tool.
import { installToolRuntime, FLAG } from './page-wiring.js';
import { pendingLines, mountPendingSurface } from '../approvals/pending-surface.js';
import { isCut, cutLine } from './reply-cut.js';
import { renderPanel, panelText } from './panel.js';
import { t, readLang, keys, direction, MESSAGES, LANGS, DEFAULT_LANG, LANG_KEY } from './strings.js';
import { TOOL_RECORDS } from './records.generated.js';
import { TOOL_LABELS, LATIN_LABEL_IDS, toolLabel, labelIds } from './labels.js';
import { gateLine } from '../quality/gate-line.js';
// The caller the gate never had: pageGate runs the probe decision over the live files and says what the gate established.
// Without this export nothing in the page can call the gate at all, which is why it has never had a result to show.
import { pageGate } from '../quality/page-gate.js';
// The page probe: the check a website needs. The gate's only behavioural probe was the SOCKS5 one, so a plain site had
// nothing to run and the card said so; this loads the written page in a browser and reports what it did.
import { pageProbe, loadPageInFrame, referencesOf, gateCheckResult, withErrorCollector } from '../quality/page-probe.js';
import { refusalKind, refusalNudge, refusalSentence } from '../quality/refusal.js';
import { probePlan } from '../quality/probe.js';
import { behaviourCheck, behaviourLine, probeError, probeOnly } from '../quality/behaviour.js';
import { SHELL_STRINGS, shellT, shellKeys, applyShell, showSecondInstance, showStorageTooSmall, showFlushFailed, showImportBlocked, shellLang, describeLocalModel, localModelSentence, isLightModel, pickDefaultModel, defaultModelNote, defaultEndpoints, localIsOptional, CLOUD_FIRST, LOCAL_KIND, reviewNoChangeLine, localFailureLine, localFailureReason, localFailureNext } from './shell.js';
// A model on the user's own PC needs minutes for its first token; a hosted API needs seconds, and is the only kind that
// is fair to bench for a while. The page reads both rules from here so they can be tested (provider-timing.js).
import { LOCAL_KINDS, isLocalKind, firstTokenMs, localFirstTokenMs, stallMs, coolSecondsFor, stopAfterLocalFailure, waitNote } from './provider-timing.js';
import { fixLoopLines, fixLoopText, attemptLabel, stopLabel, fixLoopProgressLine, fixLoopElapsedLine, fixLoopAttemptLines } from '../fixloop/counter.js';
import { createPageFixLoop, FIX_ATTEMPT_MS, FIX_TOTAL_MS } from '../fixloop/page.js';
import { createProposer, MAX_CHARS, MAX_FILE_CHARS, NO_MODEL_CODES } from '../fixloop/propose.js';
import { checkResultFromV5 } from '../fixloop/check-result.js';
import { runFixLoop, GUARDED_APPLY, NO_PROPOSER } from '../fixloop/loop.js';
import { createFixApplier } from '../fixloop/apply.js';
import { buildZipStore, crc32 } from '../handoff/zip-store.js';
import { openSnapshotDb, STORE_NAMES, DB_NAME, DB_VERSION } from '../snapshots/idb.js';
import { idbFoldSource } from '../snapshots/idb-fold-source.js';
import { keyStoreStepAdapter } from '../snapshots/kv-adapter.js';
import { createSnapshotStore, LIMITS as SNAP_LIMITS, REFUSED as SNAP_REFUSED } from '../snapshots/store.js';
import { createPageSnapshots, snapshotLines, ensureIds, messageId, reasonKey } from '../snapshots/page.js';
import { createPresetEngine, decide, readPreset, PRESETS, DEFAULT_PRESET, PRESET_KEY, PAID_HOSTS } from '../approvals/preset.js';
import { describeVerdict, REASONS } from '../approvals/words.js';
import { createSettingsSurface } from '../approvals/settings.js';
import { protectionState, protectionLine, mountProtectionStatus, LEVELS as PROTECTION_LEVELS } from '../approvals/protection-status.js';

const root = /** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : {});

root.ForgeToolStrings = Object.freeze({ t, readLang, keys, direction, MESSAGES, LANGS, DEFAULT_LANG, LANG_KEY });
// The protection line gets its own global: it is not a shell string and it is not part of the tool runtime's surface, and the
// architecture test that keeps shell.js exports reachable would otherwise read these names as shell exports that do not exist.
root.ForgeProtection = Object.freeze({ protectionState, protectionLine, mountProtectionStatus, LEVELS: PROTECTION_LEVELS });
// The gate gets its own global for the same reason the protection line does: it is not part of the tool runtime's surface, and
// putting it there would make the shell-export architecture test read it as a shell string that does not exist.
root.ForgeQualityGate = Object.freeze({ pageGate, pageProbe, loadPageInFrame, referencesOf, gateLine, probePlan, gateCheckResult, withErrorCollector });
root.ForgeToolRuntime = Object.freeze({ installToolRuntime, pendingLines, mountPendingSurface, isCut, cutLine, renderPanel, panelText, FLAG, LANG_KEY, TOOL_RECORDS, TOOL_LABELS, LATIN_LABEL_IDS, toolLabel, labelIds, SHELL_STRINGS, shellT, shellKeys, applyShell, showSecondInstance, showStorageTooSmall, showFlushFailed, showImportBlocked, shellLang, describeLocalModel, localModelSentence, isLightModel, pickDefaultModel, defaultModelNote, defaultEndpoints, localIsOptional, CLOUD_FIRST, LOCAL_KIND, reviewNoChangeLine, gateLine, refusalKind, refusalNudge, refusalSentence, probePlan, behaviourCheck, behaviourLine, probeError, probeOnly, LOCAL_KINDS, isLocalKind, firstTokenMs, localFirstTokenMs, stallMs, coolSecondsFor, stopAfterLocalFailure, waitNote, localFailureLine, localFailureReason, localFailureNext });
// The snapshots: the same store slice 1 proved, the IndexedDB adapter under it, and the page's step boundary and restores.
root.ForgeSnapshots = Object.freeze({
  openSnapshotDb, createSnapshotStore, createPageSnapshots, snapshotLines, ensureIds, messageId, reasonKey,
  idbFoldSource, keyStoreStepAdapter,
  LIMITS: SNAP_LIMITS, REFUSED: SNAP_REFUSED, STORE_NAMES, DB_NAME, DB_VERSION,
});
root.ForgeApprovals = Object.freeze({ createPresetEngine, createSettingsSurface, decide, readPreset, describeVerdict, PRESETS, DEFAULT_PRESET, PRESET_KEY, PAID_HOSTS, REASONS });
root.ForgeHandoffZip = Object.freeze({ buildZipStore, crc32 });
root.ForgeFixLoop = Object.freeze({
  fixLoopLines, fixLoopText, attemptLabel, stopLabel, fixLoopProgressLine, fixLoopElapsedLine, fixLoopAttemptLines, FIX_ATTEMPT_MS, FIX_TOTAL_MS,
  createPageFixLoop, createProposer, checkResultFromV5, runFixLoop, createFixApplier,
  GUARDED_APPLY, NO_PROPOSER, NO_MODEL_CODES, MAX_CHARS, MAX_FILE_CHARS,
});

export { createPresetEngine, createSettingsSurface, decide, readPreset, describeVerdict, PRESETS, DEFAULT_PRESET, PRESET_KEY, PAID_HOSTS, REASONS, installToolRuntime, renderPanel, panelText, t, readLang, keys, direction, MESSAGES, LANGS, DEFAULT_LANG, LANG_KEY, FLAG, TOOL_RECORDS, fixLoopLines, fixLoopText, attemptLabel, stopLabel, createPageFixLoop, createProposer, checkResultFromV5, runFixLoop, createFixApplier, openSnapshotDb, createSnapshotStore, createPageSnapshots, snapshotLines, ensureIds, messageId, reasonKey, reviewNoChangeLine, pageGate, pageProbe, loadPageInFrame, referencesOf, gateCheckResult, fixLoopAttemptLines, buildZipStore, crc32 };
