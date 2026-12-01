# P7 slice 9c r2/r3 mutation table against the current port code, judged by the committed model tests.
# Run from the repo root: python3 scripts/mutations/p7-slice9c-r2.py
import subprocess, shutil, os
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PORT = os.path.join(ROOT, 'core/forge-model-port.js')
FALLBACK = os.path.join(ROOT, 'packages/model/fallback.js')
TESTS = ['tests/model/port-modes.test.js', 'tests/model/port-corpus.test.js', 'tests/model/port-ui.test.js']
M = [
  ('local-only builds the fallback anyway', PORT, "    if (mode !== 'local-only') {", "    if (true) {"),
  ('local-only reads the key', PORT, "    var mode = 'local-only';", "    readSetting(KEY_NAME);\n    var mode = 'local-only';"),
  ('the key lands in status()', PORT, "onlineCount: 0, onlineFailures: 0, noticeSent: false };\n    return state;\n  }\n\n  Forge.modelPort", "onlineCount: 0, onlineFailures: 0, noticeSent: false, key: readSetting(KEY_NAME) };\n    return state;\n  }\n\n  Forge.modelPort"),
  ('the key lands in the model:fallback payload', PORT, "Forge.events.emit('model:fallback', { notice: notice, badge: badge, cause: cause, provider: via.provider, model: via.model });", "Forge.events.emit('model:fallback', { notice: notice, badge: badge, cause: cause, provider: via.provider, model: via.model, key: readSetting(KEY_NAME) });"),
  ('onlineCount never moves', PORT, "          state.onlineCount += 1;", "          /* removed */"),
  ('the notice is emitted on every call, not once per session', PORT, "              if (!state.noticeSent && typeof bundle.buildFallbackNotice === 'function') {", "              if (typeof bundle.buildFallbackNotice === 'function') {"),
  ('the notice is never emitted', PORT, "              if (!state.noticeSent && typeof bundle.buildFallbackNotice === 'function') {", "              if (false && typeof bundle.buildFallbackNotice === 'function') {"),
  ('a failed online attempt draws the badge too', PORT, "        } else if (via && via.where === 'online') {", "        } else if (false) {"),
  ('the badge is drawn for a failed attempt', PORT, "        if (result && result.state === 'served' && via && via.where === 'online') {", "        if (via && via.where === 'online') {"),
  ('an unknown mode means fallback-online (real readMode)', FALLBACK, "  return MODES.includes(value) ? /** @type {any} */ (value) : 'local-only';", "  return MODES.includes(value) ? /** @type {any} */ (value) : 'fallback-online';"),
]
orig = {}
# A killed table must not leave the tree mutated: restore every file this run has touched on the signals a timeout sends.
import signal
def _restore_all(*_):
    for path, text in orig.items():
        try: open(path, 'w').write(text)
        except Exception: pass
    raise SystemExit(130)
for _sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    try: signal.signal(_sig, _restore_all)
    except Exception: pass
out = []
for name, path, find, repl in M:
    if path not in orig:
        orig[path] = open(path).read()
    src = open(path).read()
    if find not in src:
        out.append((name, 'STALE')); continue
    open(path, 'w').write(src.replace(find, repl, 1))
    p = subprocess.run(['node', '--test', *TESTS], cwd=ROOT, capture_output=True, text=True)
    open(path, 'w').write(orig[path])
    out.append((name, 'killed' if p.returncode != 0 else 'SURVIVED'))
for path, text in orig.items():
    open(path, 'w').write(text)
k = sum(1 for _, s in out if s == 'killed')
print(f"mutations: {len(out)} run, {k} killed, {len(out) - k} not killed")
for n, s in out:
    if s != 'killed':
        print(f"  {s}: {n}")
