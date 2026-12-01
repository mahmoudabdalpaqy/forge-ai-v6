import subprocess, sys, shutil, os
import pathlib, signal
def _restore_bak(*_):
    # /tmp/mut.bak holds the file as it was before the mutation in flight; a killed table puts it back.
    for target in _targets:
        try:
            if os.path.exists('/tmp/mut.bak'): shutil.copyfile('/tmp/mut.bak', target)
        except Exception: pass
    raise SystemExit(130)
_targets = []
for _sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    try: signal.signal(_sig, _restore_bak)
    except Exception: pass
root=str(pathlib.Path(__file__).resolve().parents[2])
def run(cmd):
    p=subprocess.run(cmd, shell=True, cwd=root, capture_output=True, text=True)
    return p.returncode, p.stdout+p.stderr
muts=[
 ("F1a: no-provider stop marks the endpoint down anyway", 'packages/model/fallback.js',
  """    if (!provider || typeof provider.invoke !== 'function') {
      return Object.freeze({""",
  """    if (!provider || typeof provider.invoke !== 'function') {
      state.downSince = now();
      return Object.freeze({""",
  'tests/model/fallback.test.js'),
 ("F1a: no-provider path refuses instead of returning the local result", 'packages/model/fallback.js',
  """        fallbackUnavailable: 'no provider configured',""",
  """        code: 'E_CLOUD_DISABLED', state: 'refused', fallbackUnavailable: 'no provider configured',""",
  'tests/model/fallback.test.js'),
 ("F1b: down state never expires without a probe", 'packages/model/fallback.js',
  """      state.downSince = null;
    }
    if (state.downSince !== null) {
      const due""",
  """      state.downSince = state.downSince;
    }
    if (state.downSince !== null) {
      const due""",
  'tests/model/fallback.test.js'),
 ("F2: a throwing provider escapes as a rejection", 'packages/model/fallback.js',
  """    try {
      result = await provider.invoke(onlineCall);
    } catch (err) {""",
  """    try {
      result = await provider.invoke(onlineCall);
    } catch (err) {
      if (err) throw err;""",
  'tests/model/fallback.test.js'),
 ("F2: a throwing factory is swallowed as 'nothing configured'", 'packages/model/fallback.js',
  """    if (setupError) {
      const name""",
  """    if (false && setupError) {
      const name""",
  'tests/model/fallback.test.js'),
 ("note: an online answer with no served model id repeats the configured id", 'packages/model/online-adapters.js',
  """      if (typeof parsed.modelVersion !== 'string' || parsed.modelVersion.trim() === '') {
        return unverified('E_NO_MODEL_ID', 'the online provider answered without naming a model, so the runtime cannot tell which model answered', { provider: 'gemini' });
      }
      const servedModelId = parsed.modelVersion.trim();""",
  """      const servedModelId = typeof parsed.modelVersion === 'string' && parsed.modelVersion.trim() ? parsed.modelVersion.trim() : model;""",
  'tests/model/online-path.test.js'),
 ("note: via.model falls back to the configured model", 'packages/model/fallback.js',
  """model: typeof r.servedModelId === 'string' && r.servedModelId ? r.servedModelId : null""",
  """model: (typeof r.servedModelId === 'string' && r.servedModelId) ? r.servedModelId : (provider.model || null)""",
  'tests/model/online-path.test.js'),
]
results=[]
for name, path, old, new, test in muts:
    src=open(os.path.join(root,path)).read()
    if old not in src:
        results.append((name,'NOT-APPLIED','')); continue
    _targets[:] = [os.path.join(root,path)]
    shutil.copyfile(os.path.join(root,path), '/tmp/mut.bak')
    open(os.path.join(root,path),'w').write(src.replace(old,new,1))
    code,out=run(f'node --test {test}')
    shutil.copyfile('/tmp/mut.bak', os.path.join(root,path))
    _targets[:] = []
    fails=[l for l in out.splitlines() if l.startswith('not ok')]
    results.append((name, 'KILLED' if code!=0 else 'SURVIVED', '; '.join(fails[:2])))
for r in results: print(' | '.join(r))
