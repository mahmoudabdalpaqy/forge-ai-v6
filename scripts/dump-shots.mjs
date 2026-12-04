// scripts/dump-shots.mjs <tag>: prints the panel PNGs the probes wrote as base64 log lines, so they can be read back from
// the job log (artifact downloads need a different login). Prints name, byte size and sha256 so a decode can be checked.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const tag = process.argv[2] || 'x';
const dir = process.env.FORGE_SHOT_DIR || '/downloads';
const names = ['panel-state1-ar', 'panel-after-move-ar', 'panel-unknown-ar', 'panel-read-error-ar', 'app-chat-ar', 'app-code-ar', 'app-set-ar'];
for (const n of names) {
  const f = path.join(dir, n + '.png');
  if (!fs.existsSync(f)) { console.log(`SHOT ${tag} ${n} MISSING`); continue; }
  const b = fs.readFileSync(f); const h = crypto.createHash('sha256').update(b).digest('hex');
  const s = b.toString('base64');
  console.log(`SHOT ${tag} ${n} bytes=${b.length} sha256=${h} chunks=${Math.ceil(s.length / 3000)}`);
  for (let i = 0, k = 0; i < s.length; i += 3000, k += 1) console.log(`SHOTB64 ${tag} ${n} ${k} ${s.slice(i, i + 3000)}`);
}
