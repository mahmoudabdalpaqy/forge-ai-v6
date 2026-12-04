#!/usr/bin/env node
// tests/browser/full-disk-linux.playwright.mjs
// A REAL full disk, Linux only: Chromium's profile directory lives on a 64 MiB tmpfs (user+mount namespace, no root), the tmpfs is
// filled to 6 MiB free, and a 24 MiB project is flushed. Then space is freed and the app must save again and reload intact.
// Run as: unshare -rm sh -c 'mkdir -p /tmp/smalldisk && mount -t tmpfs -o size=64m tmpfs /tmp/smalldisk && node <this file>'
// Found a real defect (empty chunk husk accepted as stored; reload said "malformed"). NOT exercised: Windows NTFS full-volume behaviour.
const FAILS = [];
const must = (c, m) => { if (!c) FAILS.push(m); };
const smallDisk = (() => { try { const st = fs0().statfsSync('/tmp/smalldisk'); return Number(st.blocks) * st.bsize <= 128 * 1024 * 1024; } catch { return false; } })();
if (!smallDisk) { console.log('FULL_DISK: PENDING (no /tmp/smalldisk tmpfs; run under unshare as above)'); process.exit(2); }
function fs0() { return process.getBuiltinModule('node:fs'); }

import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const { chromium } = await import('/tmp/v6work/baseline-v5/forge-ai/node_modules/playwright-core/index.mjs').catch(()=>import('playwright-core'));
const DIST='/tmp/v6work/baseline-v5/forge-ai/dist', MD='/tmp/smalldisk';
const MIME={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.svg':'image/svg+xml'};
const server=http.createServer((q,r)=>{const c=decodeURIComponent(q.url.split('?')[0]);const f=path.join(DIST,c==='/'?'index.html':c);if(!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.writeHead(404);r.end();return;}r.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream'});fs.createReadStream(f).pipe(r);});
await new Promise(r=>server.listen(0,'127.0.0.1',r)); const origin=`http://127.0.0.1:${server.address().port}/index.html`;
let exe; for (const p of ['/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser']) if(fs.existsSync(p)){exe=p;break;}
const ctx=await chromium.launchPersistentContext(MD+'/profile',{headless:true,executablePath:exe,args:['--no-sandbox','--disable-dev-shm-usage']});
const page=await ctx.newPage(); const errs=[]; page.on('pageerror',e=>errs.push(String(e.message)));
const LS=async(t)=>console.log('opfs',t,JSON.stringify(await page.evaluate(async()=>{const r=await navigator.storage.getDirectory();const d=await r.getDirectoryHandle('forge-p8',{create:true});const o=[];for await(const [n,h] of d.entries()){const f=await h.getFile();o.push(n.slice(0,14)+':'+f.size)}return o})));
await page.goto(origin,{waitUntil:'load'});
await page.waitForFunction(()=>!!window.ForgePersistence||!!window.ForgePersistenceError,null,{timeout:30000});
console.log('open',await page.evaluate(()=>({e:window.ForgePersistenceError||null,b:window.ForgePersistence&&window.ForgePersistence.backend})));
console.log('quota',await page.evaluate(async()=>{const e=await navigator.storage.estimate();return [e.quota,e.usage]}));
console.log('df before');
// fill the disk, leave ~6 MiB
const free=fs.statfsSync(MD); const left=Number(free.bavail)*free.bsize; const fill=left-6*1024*1024; fs.writeFileSync(MD+'/filler',Buffer.alloc(fill));
const f2=fs.statfsSync(MD); console.log('free MiB after fill',(Number(f2.bavail)*f2.bsize/1048576).toFixed(1));
const res=await page.evaluate(async()=>{const db=window.ForgePersistence;db.exec('CREATE TABLE IF NOT EXISTS artifact (id INTEGER PRIMARY KEY, bytes BLOB)');
 for(let i=0;i<24;i++){const b=new Uint8Array(1048576);for(let k=0;k<b.length;k+=1)b[k]=(k*31+i*17)%251;db.exec('INSERT OR REPLACE INTO artifact (id,bytes) VALUES (?,?)',[i,b]);}
 try{await db.flush();return {ok:true}}catch(e){return {ok:false,code:e&&e.code,msg:String(e&&e.message||e).slice(0,200)}}});
await LS('after-fail');console.log('flush',JSON.stringify(res));must(!res.ok&&res.code==='storage-too-small','flush at full disk: '+JSON.stringify(res));
const vis=()=>page.evaluate(()=>[...document.querySelectorAll('[role=alert],[data-banner],.banner,[data-storage-banner]')].map(x=>{const r=x.getBoundingClientRect();const cs=getComputedStyle(x);return {vis:r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none',t:x.textContent.trim().slice(0,40)}}));
await page.waitForTimeout(3000);{const v=await vis();console.log('vis during',JSON.stringify(v));must(v.some(x=>x.vis),'no banner visible while the disk is full');}
console.log('banner',await page.evaluate(()=>{const b=[...document.querySelectorAll('[role=alert],[data-banner],.banner,[data-storage-banner]')].map(x=>x.textContent.trim().slice(0,200));return b}));
console.log('errs',errs.slice(0,3));
await page.screenshot({path:'/tmp/fd.png'});
fs.unlinkSync(MD+'/filler');
await page.waitForTimeout(25000);
await LS('after-free-25s');{const r2=await page.evaluate(async()=>{try{await window.ForgePersistence.flush();return 'ok'}catch(e){return e&&e.code||String(e)}});console.log('flush2',r2);must(r2==='ok','flush after freeing: '+r2);}await LS('after-flush2');{const v=await vis();console.log('vis after',JSON.stringify(v));must(!v.some(x=>x.vis),'a banner is still visible after the save worked');}
await page.reload({waitUntil:'load'});await page.waitForFunction(()=>!!window.ForgePersistence||!!window.ForgePersistenceError,null,{timeout:30000});await page.waitForTimeout(1500);
const rl=await page.evaluate(()=>{const db=window.ForgePersistence;if(!db)return {err:window.ForgePersistenceError};const o=db.exec('SELECT count(*) FROM artifact');return {rows:o[0]?o[0].values[0][0]:0}}).catch(e=>({err:String(e).slice(0,120)}));console.log('reload',JSON.stringify(rl));must(rl.rows===24,'after reload: '+JSON.stringify(rl));
await ctx.close(); server.close();
for(const f of FAILS)console.log('FAIL: '+f);
if(FAILS.length){console.log('FULL_DISK: RED');process.exit(1);}
console.log('FULL_DISK: PASS');
