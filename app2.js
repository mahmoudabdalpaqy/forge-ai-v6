// app2.js — AI execution core, Python/JS sandbox runner, postChecks, dependency check, and quick UI bar.
const REVIEW_SYS=`You are a strict senior code reviewer. For each file act as the dedicated specialist of its language (C++, C#, Python, Java/Kotlin, PHP, JavaScript/TypeScript, Go, Rust, SQL, Swift, Dart...). Check: syntax errors, imports or APIs or packages that do not exist, dependencies missing from the manifest, logic bugs, edge cases, error handling, security problems (injection, hard-coded secrets, unsafe input), and names that do not match across files. Do NOT rewrite for style. If you find real problems, reply with a short list of findings (one line each) and then the COMPLETE corrected files, each in a fenced block whose info string is file:PATH. If there are no real problems reply with exactly: NO ISSUES FOUND. Answer in the language the user writes in.`;
let busy=false,ctl=null,autoDepth=0;
async function orModels(e){if(!e.pool||!e.pool.length||e.poolV!==2||Date.now()-(e.poolAt||0)>6*3600e3){try{const l=(await listModels(e)).filter(n=>!/vision|image|embed|audio|-vl|safeguard|:thinking|lyria|lfm/.test(n));const pref=n=>/deepseek/.test(n)?0:/nemotron-3-ultra/.test(n)?1:/gemma-4-31b/.test(n)?2:3;const score=n=>(/coder/.test(n)?0:/qwen3?-?(235|max|next)|gpt-oss-120|llama-3\.3-70|glm|kimi|minimax|nemotron.*(ultra|super)/.test(n)?1:/70b|120b|405b|large|31b/.test(n)?2:/gemma|mistral|llama|qwen|gpt-oss|nemotron/.test(n)?3:4);e.pool=l.sort((x,y)=>pref(x)-pref(y)||score(x)-score(y)).slice(0,10);e.poolAt=Date.now();e.poolV=2}catch(err){Forge.errors.record(err,'OR_MODELS_ERROR')}}
 const pool=e.pool||[];if(!e.pinned&&pool.length){e.model=pool[0];return pool.slice(0,7)}
 return [e.model,...pool.filter(n=>n!==e.model)].slice(0,7)}
async function runEp(e,msgs,onTok,reset){const models=e.kind==='openrouter'?await orModels(e):[e.model];let last;
 for(const m of models){if(e.kind==='openrouter'&&(e.mc&&e.mc[m]||0)>Date.now())continue;reset();$('#stat').textContent='▶ '+epName(e)+' · '+m;
  try{await stream(Object.assign({},e,{model:m}),msgs,onTok,ctl.signal);return m}
  catch(x){if(x.name==='AbortError')throw x;last=x;if(e.kind!=='openrouter')throw x;
   const t=(x.text||x.message||'').toLowerCase();if(x.status===429&&/per-day|daily|free-models-per-day/.test(t))throw x;
   if([429,402,404,400,502,503,0].includes(x.status)||x.status===undefined){(e.mc=e.mc||{})[m]=Date.now()+(x.status===429||x.status===503||x.status===502?90e3:600e3);add('sys',`OpenRouter: ${m.split('/').pop()} is busy or unavailable, trying another free model...`);continue}
   throw x}}
 const er=last||Forge.errors.normalizeError(new Error('OpenRouter: no free model answered'),'OR_NO_MODEL');er.status=er.status||429;throw er}
async function ask(msgs,d,opt){let out='',ok=false,stopped=false;
 while(!ok&&!stopped){
  const live=cfg.eps.filter(e=>ready(e)&&!(e.until>Date.now()));
  if(!live.length){const soon=Math.min(...cfg.eps.filter(ready).map(e=>e.until||0));const w=Math.max(2000,soon-Date.now());
   d.textContent=`All providers are capped. Your message is queued. Retrying at ${hhmm(Date.now()+w)}. Tap Stop to cancel. (Tip: add Ollama on your PC for no cap.)`;
   $('#stat').textContent=statusLine();
   try{await new Promise((res,rej)=>{const t=setTimeout(res,Math.min(w,30000));ctl.signal.addEventListener('abort',()=>{clearTimeout(t);rej(new DOMException('a','AbortError'))})})}catch{stopped=true;d.textContent='(stopped)'}continue}
  for(const e of live){out='';d.textContent='';const ee=(opt&&opt.model&&opt.model!==e.model)?Object.assign({},e,{model:opt.model}):e;$('#stat').textContent='▶ '+epName(ee)+' · '+ee.model;
   try{await runEp(ee,msgs,t=>{out+=t;d.textContent=out;$('#log').scrollTop=1e9},()=>{out='';d.textContent=''});ok=true;break}
   catch(x){if(x.name==='AbortError'){stopped=true;ok=!!out;if(!out)d.textContent='(stopped)';break}
    cool(ee,x);const fe=Forge.errors.record(x,'PROVIDER_CALL_FAILED',{kind:ee.kind,status:x.status});
    add('sys err',fe.message.slice(0,200)+'  → '+(x.status===429?'cap hit, switching provider':'switching provider'));save()}}}
 return{out,ok:ok&&!!out,stopped}}
function loadScript(src){return new Promise((ok,no)=>{const s=document.createElement('script');s.src=src;s.onload=ok;s.onerror=()=>no(new Error('could not load '+src));document.head.appendChild(s)})}
let pyo=null;
async function getPy(){if(!pyo){await loadScript('https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js');pyo=await loadPyodide()}return pyo}
async function runPy(code,fileMap=files){const py=await getPy();let buf='';py.setStdout({batched:t=>{buf+=t+'\n'}});py.setStderr({batched:t=>{buf+=t+'\n'}});
 const fm=fileMap||files;
 for(const[p,c]of Object.entries(fm)){if(p.endsWith('.py')){const dir=p.split('/').slice(0,-1).join('/');if(dir){try{py.FS.mkdirTree(dir)}catch{}}py.FS.writeFile(p,c)}}
 try{await py.runPythonAsync(code);return{ok:true,out:buf}}catch(e){return{ok:false,out:buf+String(e.message||e).split('\n').slice(-8).join('\n')}}}

const SANDBOX_MSG_TYPES=new Set(['log','error','click','done']);
function newSandboxSessionId(){
 try{if(typeof crypto!=='undefined'&&typeof crypto.randomUUID==='function')return crypto.randomUUID().replace(/-/g,'');
  if(typeof crypto!=='undefined'&&typeof crypto.getRandomValues==='function'){const a=new Uint8Array(16);crypto.getRandomValues(a);return Array.from(a,b=>b.toString(16).padStart(2,'0')).join('')}}catch{}
 return Date.now().toString(36)+Math.random().toString(36).slice(2)}
function sandboxTargetOrigin(){
 try{if(typeof location!=='undefined'&&location.origin&&location.origin!=='null')return location.origin}catch{}
 return '*'}
function isValidSandboxMessage(e,expected){
 if(!e||!expected)return false;
 if(expected.source&&e.source!==expected.source)return false;
 if(expected.allowedOrigins&&!expected.allowedOrigins.includes(e.origin))return false;
 const d=e.data;
 if(!d||typeof d!=='object'||Array.isArray(d))return false;
 if(d.fid!==expected.id||d.token!==expected.token)return false;
 if(typeof d.type!=='string'||!SANDBOX_MSG_TYPES.has(d.type))return false;
 if(typeof d.m!=='string')return false;
 return true}
function sandboxRun(srcdoc,ms,opt={}){
 return new Promise(res=>{
  const id='f_'+newSandboxSessionId();
  const token='t_'+newSandboxSessionId();
  const targetOrigin=opt.targetOrigin||sandboxTargetOrigin();
  const allowedOrigins=opt.allowedOrigins||['null'];
  const maxMsgs=opt.maxMsgs||250;
  const maxLen=opt.maxLen||4000;
  const out=[];
  let active=true;
  let timer=null;
  const f=document.createElement('iframe');
  f.sandbox='allow-scripts';
  f.setAttribute('referrerpolicy','no-referrer');
  f.style.cssText='position:fixed;left:-9999px;width:400px;height:300px';
  const cleanup=()=>{if(!active)return;active=false;if(timer!==null){clearTimeout(timer);timer=null}removeEventListener('message',on);try{f.remove()}catch{}res(out)};
  const on=e=>{
   if(!active)return;
   if(!isValidSandboxMessage(e,{id,token,source:f.contentWindow,allowedOrigins}))return;
   const msg=e.data.m.slice(0,maxLen);
   if(out.length<maxMsgs)out.push(msg);
   if(e.data.type==='done'||(opt.doneSignal&&msg===opt.doneSignal))cleanup()};
  addEventListener('message',on);
  const hook=`<script>(function(){const FID=${JSON.stringify(id)};const TOK=${JSON.stringify(token)};const TO=${JSON.stringify(targetOrigin)};const p=(m,tp)=>{try{parent.postMessage({fid:FID,token:TOK,type:tp||'log',m:String(m)},TO)}catch{}};const f=a=>[].map.call(a,x=>{try{return typeof x==='object'?JSON.stringify(x):String(x)}catch{return String(x)}}).join(' ');console.log=function(){p(f(arguments),'log')};console.error=function(){p('ERROR '+f(arguments),'error')};window.addEventListener('error',e=>p('ERROR '+e.message+' (line '+e.lineno+')','error'));window.addEventListener('unhandledrejection',e=>p('ERROR '+(e.reason&&e.reason.message||e.reason),'error'))})();<\/script>`;
  try{f.srcdoc=srcdoc(hook,{id,token,targetOrigin});document.body.appendChild(f);timer=setTimeout(cleanup,ms)}
  catch(err){Forge.errors.record(err,'SANDBOX_RUN_ERROR');cleanup()}})}
const runJs=code=>sandboxRun(h=>h+'<script>'+code.replace(/<\/script/gi,'<\\/script')+'<\/script>',2500);
const checkWeb=(fileMap=files)=>{const page=assemble(fileMap);if(!page)return Promise.resolve(null);return sandboxRun(h=>/<head[^>]*>/i.test(page)?page.replace(/<head[^>]*>/i,m=>m+h):h+page,3000)};
async function postChecks(fs,mode,auto){
 const tail=hist[hist.length-1];
 const rd=add('a','🔍 Specialist review...');
 const rm=[{role:'system',content:REVIEW_SYS},{role:'user',content:fs.map(f=>`--- ${f.path} ---\n${f.content}`).join('\n\n').slice(0,60000)}];
 const r=await ask(rm,rd);
 if(r.ok){if(/NO ISSUES FOUND/i.test(r.out)&&!parseFiles(r.out).length){rd.textContent=(()=>{try{const T=window.ForgeToolRuntime;if(T&&typeof T.reviewNoChangeLine==='function')return T.reviewNoChangeLine('')}catch(e){}return '\u2139\ufe0f Review by the reviewer model: read the files and asked for no changes. That is an opinion from the reviewer model, not a test - nothing here checked that the program does what you asked. Run it and see for yourself.'})()}
  else{const fx=parseFiles(r.out);if(fx.length){snaps.push(JSON.parse(JSON.stringify(files)));for(const f of fx)files[f.path]=f.content}fill(rd,'🔍 Specialist review (fixes applied to the files below):\n'+r.out);if(tail&&tail.role==='assistant')tail.content+='\n\n[Reviewer fixes]\n'+r.out}}
 else if(!r.stopped)rd.textContent='(review skipped: no provider answered)';
 save();if(r.stopped||mode!=='build')return;
 let errs=null,label='';
 if(files['index.html']||Object.keys(files).some(k=>/\.html?$/.test(k))){const o=await checkWeb(files);if(o){errs=o.filter(x=>/^ERROR/.test(x));label='page test window'}}
 else if(files['main.py']){const rr=await runPy(files['main.py'],files);errs=rr.ok?[]:[rr.out];label='Python (in your browser)'}
 if(errs===null)return;
 if(!errs.length){add('sys','✓ Ran it in a '+label+': no errors in the first seconds. Still try it yourself.');return}
 add('sys err','⚠ Runtime check in '+label+' found errors:\n'+errs.slice(0,4).join('\n').slice(0,500));
 if(!auto&&autoDepth<1){autoDepth++;$('#inp').value='The automatic runtime check found these errors. Fix them and give the complete corrected files:\n'+errs.slice(0,4).join('\n').slice(0,800);try{await send(true)}finally{autoDepth--}}}
async function send(auto){if(busy){ctl&&ctl.abort();return}
 const text=$('#inp').value.trim();if(!text)return;
 if(!cfg.eps.some(ready)){add('sys err','Add at least one provider (a free API key, or Ollama/LM Studio on your PC) and choose a model in Settings.');goto('set');return}
 $('#inp').value='';hist.push({role:'user',content:redactSecrets(text)});
 if(hist.length===1)$('#log').textContent='';add('u',text);
 const mode=$('#mode').value;
 const modeNote=mode==='build'?'[MODE: BUILD. Write the complete files now. Self-review before answering.]':mode==='architect'?'[MODE: ARCHITECT. Follow the ARCHITECT stages: if there is no approved ARCHITECTURE.md yet, stay in stage 1 or 2; otherwise give only the next single component (or the SETUP stage if asked), then wait for my test result.]':'[MODE: DISCUSS. Plan and ask; do not write full code yet.]';
 const msgs=[{role:'system',content:SYS+ctx()}];
 hist.slice(-16).forEach((m,i,a)=>msgs.push({role:m.role,content:i===a.length-1&&m.role==='user'?modeNote+'\n'+stripCode(m.content):stripCode(m.content)}));
 const d=add('a','…');busy=true;Forge.v6write('runtime','setBusy',true);$('#send').textContent=sh('shell.stop',null,'Stop');ctl=new AbortController();
 try{const r=await ask(msgs,d);
  if(r.ok){hist.push({role:'assistant',content:redactSecrets(r.out)});const fs=parseFiles(r.out);
   if(fs.length){snaps.push(JSON.parse(JSON.stringify(files)));for(const f of fs)files[f.path]=f.content}
   fill(d,r.out);save();
   if(fs.length&&!r.stopped&&mode!=='discuss'&&cfg.review!==false)await postChecks(fs,mode,auto);
   if(mode==='build'&&fs.length&&!auto&&(files['index.html']||fs.some(f=>/\.html?$/.test(f.path))))setTimeout(()=>goto('prev'),400)}
  else hist.pop()}
 finally{busy=false;Forge.v6write('runtime','setBusy',false);$('#send').textContent=sh('shell.send',null,'Send');$('#stat').textContent=statusLine();save()}}
$('#send').onclick=()=>send();
$('#inp').addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();send()}});
// dependency checker
async function checkDeps(){const o=$('#depout');o.style.display='block';o.textContent='Checking...';const L=[];
 for(const[p,c]of Object.entries(files)){const b=p.split('/').pop();
  if(b==='requirements.txt'){for(const l of c.split('\n')){const t=l.trim();if(!t||t.startsWith('#')||t.startsWith('-'))continue;const m=t.match(/^([A-Za-z0-9_.\-]+)\s*(?:\[[^\]]*\])?\s*(==|>=|~=|<=)?\s*([^\s;#,]*)/);if(!m)continue;
   try{const r=await fetch('https://pypi.org/pypi/'+m[1]+'/json');if(!r.ok){L.push('✗ '+p+': '+m[1]+' not found on PyPI');continue}const j=await r.json();const lat=j.info.version;if(m[2]==='=='&&!j.releases[m[3]])L.push('✗ '+p+': '+m[1]+'=='+m[3]+' does not exist (latest '+lat+')');else L.push('✓ '+m[1]+' '+(m[2]||'')+(m[3]||'')+' ok (latest '+lat+')')}catch{L.push('? '+m[1]+': could not check')}}}
  if(b==='package.json'){let j;try{j=JSON.parse(c)}catch{L.push('✗ '+p+': invalid JSON');continue}
   for(const sec of ['dependencies','devDependencies'])for(const[n,v]of Object.entries(j[sec]||{})){const ver=String(v).replace(/^[\^~>=<\s]+/,'');const en=n.replace('/','%2F');
    try{const r=await fetch('https://registry.npmjs.org/'+en+'/latest');if(!r.ok){L.push('✗ '+p+': '+n+' not found on npm');continue}const l=await r.json();const r2=/^\d/.test(ver)?await fetch('https://registry.npmjs.org/'+en+'/'+ver):null;if(r2&&!r2.ok)L.push('✗ '+p+': '+n+'@'+ver+' does not exist (latest '+l.version+')');else L.push('✓ '+n+'@'+v+' ok (latest '+l.version+')')}catch{L.push('? '+n+': could not check')}}}}
 o.textContent=L.length?L.join('\n')+'\n\nChecked against PyPI and npm only. Other ecosystems (NuGet, Maven, Composer, vcpkg) are not checked here, so the setup script prints versions for you to verify. ✗ lines: tell Forge to fix them.':'No requirements.txt or package.json in the project yet. Ask Architect mode for the SETUP stage.'}
// extra UI
(function(){
 const row=document.createElement('div');row.className='row';row.innerHTML='<button id="depchk">Check dependencies</button><button id="dl2">Download .zip</button>';
 $('#files').before(row);const dep=document.createElement('pre');dep.id='depout';dep.style.cssText='display:none;flex:none;max-height:30vh;border-bottom:1px solid #2a3040';$('#src').before(dep);
 $('#depchk').onclick=checkDeps;$('#dl2').onclick=()=>$('#dl').click();
 const warn=document.createElement('div');warn.id='warn';warn.className='small';warn.style.cssText='padding:3px 10px;background:#241d10;color:#e8c27a;display:none';
 warn.innerHTML='Forge reduces mistakes with specialist review and live checks, but it cannot promise zero errors. Always test. <label style="display:inline;margin:0"><input type="checkbox" id="rev"> review &amp; check</label>';
 $('#stat').after(warn);$('#rev').checked=cfg.review!==false;$('#rev').onchange=e=>{cfg.review=e.target.checked;save()};
 const upd=()=>{warn.style.display=$('#mode').value==='discuss'?'none':'block'};$('#mode').addEventListener('change',upd);upd();
 const q=document.createElement('div');q.className='row';q.style.cssText='padding:4px 8px;background:var(--p);border-top:1px solid #2a3040';
 // The chip's own words come from the shell table; the prompt it fills in is what the model receives, so it is left as it was.
 const chips=[['works','I tested this piece and it works. Give me the next piece.','It works ✓, next piece'],['error',null,'I got an error'],['setup','Now generate the SETUP stage for this whole project: pinned dependency manifest(s) and one-command setup scripts (setup.ps1 for Windows first, setup.sh), plus a README with the run and verify steps.','Setup script'],['explain','Explain the last piece to me simply, like a teacher, with a tiny example.','Explain simply']];
 for(const[k,m,d]of chips){const b=document.createElement('button');b.setAttribute('data-chip',k);b.setAttribute('data-chip-label',d);b.textContent=sh('shell.chip.'+k,null,d);b.style.padding='4px 8px';b.style.fontSize='13px';b.onclick=()=>{if(m===null){$('#inp').value='I got this error when I ran it:\n';$('#inp').focus()}else{$('#inp').value=m;send()}};q.appendChild(b)}
 $('#bar').before(q)})();

Forge.preview.sandboxRun=sandboxRun;Forge.preview.runJs=runJs;Forge.preview.checkWeb=checkWeb;Forge.preview.runPy=runPy;
Forge.modules.register('app2',{layer:'ai-preview',responsibility:'AI ask loop, Pyodide runner, sandboxed iframe messaging, postChecks, dependency check',exports:['ask','send','sandboxRun','runPy','checkWeb','postChecks']});

// The run chips are built once, at load, before the shell's table is on the page: they drew the English fallback and nothing repainted
// them. Now they carry their key and their English label, and this repaints every one of them when the shell is painted - the same
// moment the tabs and the placeholder are redrawn. Appended at the end so no legacy line number moves.
const _paint2=Forge.shellPainted;Forge.shellPainted=function(l){try{_paint2&&_paint2(l)}catch(e){}try{const all=document.querySelectorAll('[data-chip]');for(let i=0;i<all.length;i++){const b=all[i];b.textContent=sh('shell.chip.'+b.getAttribute('data-chip'),null,b.getAttribute('data-chip-label'))}}catch(e){}};
/* global sh */
