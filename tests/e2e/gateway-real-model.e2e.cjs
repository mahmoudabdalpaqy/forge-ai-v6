const { chromium } = require('playwright-core');
(async () => {
  const url = process.argv[2];
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const p = await b.newPage();
  const errs=[]; p.on('pageerror',e=>errs.push(String(e).slice(0,150)));
  await p.goto(url, { waitUntil: 'load' });
  const out = await p.evaluate(async () => {
    const o = {};
    Forge.state.cfg.eps=(Forge.state.cfg.eps||[]).concat([{kind:'openai-local',url:'http://127.0.0.1:8181/v1',model:'openai'}]);o.health = await Forge.models.checkHealth('openai-local');
    const t0 = Date.now();
    const r = await Forge.models.invoke({ providerId: 'openai-local', modelId: 'openai', messages: [{ role: 'user', content: 'Write a JavaScript function add(a,b) that returns a+b. Reply with only code.' }] });
    o.invoke = { ok: r.ok, provider: r.providerId, model: r.modelId, ms: Date.now() - t0, content: r.content && r.content.slice(0, 200), error: r.error };
    return o;
  });
  console.log(JSON.stringify(out, null, 1)); console.log('pageerrors', JSON.stringify(errs));
  await b.close();
})();
