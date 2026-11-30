const { chromium } = require('playwright-core');
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errs=[]; p.on('pageerror',e=>errs.push(String(e).slice(0,150)));
  await p.goto(process.argv[2], { waitUntil: 'load' });
  await p.click('#howx');
  const setup = await p.evaluate(() => { const c = (typeof cfg !== 'undefined') ? cfg : Forge.state.cfg; c.eps = [{ kind: 'ollama', url: 'http://127.0.0.1:8181/v1', model: 'openai', on: true, until: 0 }]; try { save(); } catch (e) {} return { hasFiles: typeof files, modes: [...document.querySelectorAll('#bar button, #modes button, [data-mode]')].map(x => (x.id || x.dataset.mode || x.textContent).slice(0, 20)).join(',') }; });
  console.log('setup', JSON.stringify(setup));
  await p.selectOption('#mode','build'); await p.fill('#inp', 'Build a simple counter web page with a button that increments a number. Single index.html.');
  const t0 = Date.now();
  await p.click('#send');
  let res = null;
  for (let i = 0; i < 22; i++) { await p.waitForTimeout(3000); res = await p.evaluate(() => ({ files: Object.keys(typeof files !== 'undefined' ? files : {}), stat: (document.querySelector('#stat') || {}).textContent }));  if (res.files.length) break; }
  console.log('after', Date.now() - t0, 'ms', JSON.stringify(res));
  await p.click('#nav button[data-t=prev]'); await p.waitForTimeout(2000);
  await p.waitForTimeout(4000);
  const fr = await (await p.$('#frame')).contentFrame();
  if (fr) { const r = await fr.evaluate(async () => { const t0 = document.body.innerText.replace(/\s+/g, ' ').slice(0, 80); const btn = document.querySelector('button'); const rect = btn ? btn.getBoundingClientRect().height : -1; if (btn) { btn.click(); btn.click(); } await new Promise(r => setTimeout(r, 300)); return { before: t0, after: document.body.innerText.replace(/\s+/g, ' ').slice(0, 80), hasButton: !!btn, buttonHeightPx: rect }; }); console.log('preview', JSON.stringify(r)); } else console.log('no preview frame');
  console.log('indexHtmlBytes', await p.evaluate(() => files['index.html'].length));
  await p.screenshot({ path: '/tmp/pw/chat.png' });
  const msgs = await p.evaluate(() => [...document.querySelectorAll('#chat .m, #msgs .m, .msg')].slice(-3).map(x => x.innerText.slice(0, 160)));
  console.log('msgs', JSON.stringify(msgs)); console.log('pageerrors', JSON.stringify(errs));
  await b.close();
})();
