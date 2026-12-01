import subprocess, shutil, os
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
def run(t): 
    p=subprocess.run(f'node --test {t}', shell=True, cwd=root, capture_output=True, text=True)
    return p.returncode, [l for l in (p.stdout+p.stderr).splitlines() if l.startswith('not ok')][:1]
M=[
 ("B1: the online plan is skipped, so an over-window conversation is sent", 'packages/model/online-adapters.js',
  """      if (!plan.ok) return plan;""", """      if (false && !plan.ok) return plan;""", 'tests/model/online-path.test.js'),
 ("B1: the online budget ignores the output cap", 'packages/model/online-adapters.js',
  """  const budget = contextValue - outputValue;""", """  const budget = contextValue;""", 'tests/model/online-path.test.js'),
 ("B1: the online path uses a 1M window instead of the conservative profile", 'packages/model/online-adapters.js',
  """export const ONLINE_PROFILE_ID = DEFAULT_PROFILE_ID;""", """export const ONLINE_PROFILE_ID = 'gemini-1m';""", 'tests/model/online-path.test.js'),
 ("B2: a system message is mapped to a user turn again", 'packages/model/online-adapters.js',
  """    if (role === 'system') {
      systemTexts.push(text);
      continue;
    }""", """    if (role === 'system') {
      systemTexts.push(text);
    }""", 'tests/model/online-path.test.js'),
 ("B2: the system instruction is dropped from the body", 'packages/model/online-adapters.js',
  """  if (systemTexts.length) body.systemInstruction = { parts: [{ text: systemTexts.join('\\n\\n') }] };""", """  if (false) body.systemInstruction = { parts: [{ text: systemTexts.join('\\n\\n') }] };""", 'tests/model/online-path.test.js'),
 ("B3: the notice returns to the 'did not answer' frame", 'packages/model/notice.js',
  """    title = `The local model could not be used - ${why} - so this reply comes from ${destination}.`;""", """    title = `The local model did not answer - ${why} - so this reply comes from ${destination}.`;""", 'tests/model/online-path.test.js'),
 ("N1: online-only with no provider is served locally instead of refused", 'packages/model/fallback.js',
  """      const result = await goOnline(call, skipTrail, 'online-only');""", """      const result = await gateway.invoke(call);""", 'tests/model/online-path.test.js'),
 ("N2: the host rule becomes a suffix match", 'packages/model/online-transport.js',
  """  if (!hosts.includes(host)) {""", """  if (!hosts.some((h) => host.endsWith(h))) {""", 'tests/model/online-path.test.js'),
 ("N4: the transport stops asking for manual redirects", 'packages/model/online-transport.js',
  """          redirect: 'manual',""", """          redirect: 'follow',""", 'tests/model/online-path.test.js'),
]
out=[]
for name, path, old, new, test in M:
    full=os.path.join(root,path); src=open(full).read()
    if old not in src: out.append((name,'NOT-APPLIED','')); continue
    _targets[:] = [full]
    shutil.copyfile(full,'/tmp/mut.bak'); open(full,'w').write(src.replace(old,new,1))
    code,fails=run(test); shutil.copyfile('/tmp/mut.bak', full); _targets[:] = []
    out.append((name,'KILLED' if code!=0 else 'SURVIVED', fails[0] if fails else ''))
for r in out: print(' | '.join(r))
