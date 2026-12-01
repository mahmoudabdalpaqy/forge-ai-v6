// P6 slice 6: the repo-level evidence writer. Owned by this phase, run from a script, NEVER by the page. It writes one validated pack
// under docs/TEST_EVIDENCE/P6/ and refuses a pack that is invalid, that holds a secret-shaped value, or whose run id would leave
// that directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { validateEvidencePack } from '../packages/quality/index.js';
import { serialisedLeak } from '../packages/quality/pack.js';

export function writeRepoEvidence(repoRoot, pack) {
  const bad = validateEvidencePack(pack);
  if (bad.length) return { ok: false, why: `not a valid pack: ${bad[0]}` };
  if (!/^[A-Za-z0-9._-]+$/.test(pack.runId) || pack.runId.startsWith('.')) return { ok: false, why: 'run id is not a safe file name' };
  const leak = serialisedLeak(pack);
  if (leak) return { ok: false, why: leak };
  const dir = path.join(repoRoot, 'docs', 'TEST_EVIDENCE', 'P6');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${pack.runId}.json`);
  if (path.dirname(file) !== dir) return { ok: false, why: 'path escapes the evidence directory' };
  const json = JSON.stringify(pack, null, 1) + '\n';
  fs.writeFileSync(file, json);
  const sha256 = crypto.createHash('sha256').update(json).digest('hex');
  return { ok: true, file, sha256 };
}
