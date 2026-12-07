// app3: multi-provider model chain, mid-build handoff, model-to-model collaboration, provider status screen
KINDS.cerebras.n='Cerebras (NOT free: needs payment method)';
KINDS.mistral.n='Mistral (NOT free: API needs billing)';
let lastWho=null;
// Plain-language reason for a failed model attempt (raw JSON from the provider stays in the error log, not the chat).
function whyShort(x){const s=x&&x.status;return s===503||s===502?'is busy (high demand)':s===504?'did not answer in time':s===429?'hit its limit':s===401||s===403?'rejected the key':s===404?'is not available':s===400?'rejected the request':s===0?'cannot be reached':'had an error'}
async function models(e){
 if(e.kind==='openrouter')return orModels(e);
 if(e.kind==='gemini'||e.kind==='groq'){
  if(!e.pool2||!e.pool2.length||Date.now()-(e.pool2At||0)>6*3600e3){try{const l=await listModels(e);
   const rk=n=>e.kind==='gemini'?(/preview/.test(n)?10:0)+(/2\.5-flash$/.test(n)?0:/flash$/.test(n)?1:/flash-lite/.test(n)?2:/gemma-?\d.*(27|31)b/.test(n)?3:/pro/.test(n)?4:5):(/gpt-oss-120b/.test(n)?0:/qwen/.test(n)?1:/llama-3\.3-70b/.test(n)?2:/gpt-oss-20b/.test(n)?3:/llama/.test(n)?4:5);
   e.pool2=l.filter(n=>!/exp|thinking|preview-tts|safeguard|guard/.test(n)).sort((a,b)=>rk(a)-rk(b)).slice(0,6);e.pool2At=Date.now()}catch(err){Forge.errors.record(err,'MODEL_LIST_ERROR',{kind:e.kind})}}
  const p=e.pool2||[];if(!p.length)return[e.model];if(!e.pinned){e.model=p[0];return p}return[e.model,...p.filter(n=>n!==e.model)]}
 return[e.model]}
async function chainList(){const L=[];for(const e of cfg.eps){if(!ready(e)||e.until>Date.now())continue;let ms;try{ms=await models(e)}catch{ms=[e.model]}
 for(const m of ms){if((e.mc&&e.mc[m]||0)>Date.now())continue;L.push({e,m,n:ms.length})}}return L}
// The line shown while the first token is awaited, and the decision to stop when the only model is the local one.
// Both come from provider-timing.js; the inline copies keep the page honest if the core bundle is missing.
const waitLine=(kind,hasNext,elapsed,win,label)=>{const f=window.ForgeToolRuntime&&window.ForgeToolRuntime.waitNote;if(typeof f==='function')return f(kind,hasNext,elapsed,win,label);
 const h=`⏳ Waiting for ${label}… ${elapsed}s.`;if(LOCALK(kind))return hasNext?`${h} The local model may still be loading into memory; it switches to the next model by itself after ${Math.round(win)}s. Tap Stop to cancel.`:`${h} The local model may still be loading into memory. Tap Stop to cancel.`;
 return hasNext?`${h} It switches to the next model by itself after ${Math.round(win)}s. Tap Stop to cancel.`:`${h} Tap Stop to cancel.`};
const stopLocal=(kind,n)=>{const f=window.ForgeToolRuntime&&window.ForgeToolRuntime.stopAfterLocalFailure;if(typeof f==='function')return f(kind,n);return LOCALK(kind)&&n<=1};
function failIt(e,m,x,n){const t=(x.text||x.message||'').toLowerCase();
 if(x.status===401||x.status===403||x.status===0||n<=1||(e.kind==='openrouter'&&x.status===429&&/per-day|daily|free-models-per-day/.test(t))){cool(e,x);return}
 const s=x.status===429?(x.retryAfter||(/day|daily/.test(t)?3600:90)):(x.status>=500?120:600);(e.mc=e.mc||{})[m]=Date.now()+Math.min(s,3600)*1000;e.why='cap hit'}
const CONT='Your previous reply was cut off because the previous model stopped (limit or error). Continue from exactly where it stopped. Do not repeat anything already complete. Any unfinished file block was removed, so write that file again completely in a file:PATH block, then continue with the rest of the plan.';
const trimOpen=s=>{const c=(s.match(/```/g)||[]).length;return c%2?s.slice(0,s.lastIndexOf('```')).trimEnd()+'\n\n':s};
const nextWake=()=>{const now=Date.now();let t=Infinity;for(const e of cfg.eps.filter(ready)){if(e.until>now)t=Math.min(t,e.until);for(const v of Object.values(e.mc||{}))if(v>now)t=Math.min(t,v)}return isFinite(t)?t:now+30000};
async function ask(msgs,d,opt){opt=opt||{};let carry='',stopped=false;
 while(!stopped){
  const L=opt.list||await chainList();
  if(!L.length){if(opt.list)return{out:'',ok:false,stopped:false};const w=Math.max(2000,nextWake()-Date.now());
   d.textContent=`All providers/models are capped. Your message is queued. Retrying at ${hhmm(Date.now()+w)}. Tap Stop to cancel. (Tip: add Ollama on your PC for no cap.)`;$('#stat').textContent=statusLine();
   try{await new Promise((res,rej)=>{const t=setTimeout(res,Math.min(w,30000));ctl.signal.addEventListener('abort',()=>{clearTimeout(t);rej(new DOMException('a','AbortError'))})})}catch{stopped=true;d.textContent='(stopped)'}continue}
  for(const it of L){const{e,m}=it;if(!opt.list&&(e.until>Date.now()||(e.mc&&e.mc[m]>Date.now())))continue;
   const label=epName(e).replace(/ \(.*\)/,'')+' · '+m;let got='';
   const mm=carry?msgs.concat([{role:'assistant',content:carry},{role:'user',content:CONT}]):msgs;
   d.textContent=carry;$('#stat').textContent='▶ '+label;
   const t0=Date.now();const tick=setInterval(()=>{if(!got&&!carry){const s=Math.round((Date.now()-t0)/1000);d.dataset.wait='1';d.textContent=waitLine(e.kind,L.length>1,s,firstMsFor(e.kind)/1000,label)}},1000);
   try{await stream(Object.assign({},e,{model:m}),mm,t=>{got+=t;delete d.dataset.wait;d.textContent=carry+got;$('#log').scrollTop=1e9},ctl.signal);clearInterval(tick);e._f=0;
    e.model=e.pinned?e.model:e.model;lastWho={label,key:cfg.eps.indexOf(e)+'|'+m,ep:cfg.eps.indexOf(e)};return{out:carry+got,ok:true,stopped:false,who:label}}
   catch(x){clearInterval(tick);delete d.dataset.wait;if(x.name==='AbortError'){stopped=true;const o=carry+got;if(!o)d.textContent='(stopped)';return{out:o,ok:!!o,stopped:true}}
    if(!got&&stopLocal(e.kind,L.length)){let fe=null;try{fe=Forge.errors.record(x,'MODEL_CHAIN_FAIL',{label,status:x.status})}catch{}const o=carry+got;const f=window.ForgeToolRuntime&&window.ForgeToolRuntime.localFailureLine;const line=typeof f==='function'?f(label,x):`${label} ${whyShort(x)}. No other model is available to switch to.`;const ld=add('sys err',line);if(fe&&fe.message&&ld&&ld.appendChild){try{const det=document.createElement('details'),sm=document.createElement('summary'),pre=document.createElement('div');sm.textContent='details';pre.dir='auto';pre.style.whiteSpace='pre-wrap';pre.textContent=redactSecrets(fe.message);det.append(sm,pre);ld.appendChild(det)}catch{}}d.textContent=o||'(stopped)';return{out:o,ok:!!o,stopped:true}}
    if((x.status>=500||x.status===429)&&!got){e._f=(e._f||0)+1;if(e._f>=3){e._f=0;cool(e,x)}}
    failIt(e,m,x,it.n||1);save();const fe=Forge.errors.record(x,'MODEL_CHAIN_FAIL',{label,status:x.status});
    if(got.length>40){carry=trimOpen(carry+got);d.textContent=carry;add('sys err',`🔁 ${label} stopped mid-answer (${x.status===429?'limit':'error '+(x.status||'network')}). Handing the work so far to the next model, which continues without restarting.`)}
    else add('sys err',`${label} ${whyShort(x)} → switching to the next model`)}}
  if(opt.list)return{out:'',ok:false,stopped:false}}
 return{out:carry,ok:false,stopped:true}}
// collaboration
const DBG_SYS='You are a senior debugger called in by another AI model that is stuck or whose code fails. Find the root cause. Reply with: 1) a short diagnosis (2-4 lines), 2) the COMPLETE corrected files, each in a fenced block whose info string is file:PATH. Change only what is needed. Answer in the language the user writes in.';
async function runCheck(fileMap=files){const fm=fileMap||files;if(fm['index.html']||Object.keys(fm).some(k=>/\.html?$/.test(k))){const o=await checkWeb(fm);return o?o.filter(x=>/^ERROR/.test(x)):null}
 if(fm['main.py']){const r=await runPy(fm['main.py'],fm);return r.ok?[]:[r.out]}return null}
async function collab(problem){let prev=lastWho;
 for(let i=1;i<=3;i++){
  const L=(await chainList());const other=L.filter(x=>prev&&(cfg.eps.indexOf(x.e)+'|'+x.m)!==prev.key);
  const cand=[...other.filter(x=>!prev||cfg.eps.indexOf(x.e)!==prev.ep),...other.filter(x=>prev&&cfg.eps.indexOf(x.e)===prev.ep)];
  if(!cand.length){add('sys err','⛔ Stopped: no other model is available to give a second opinion (all others are capped or not set up).');return false}
  const A=prev?prev.label:'the builder model';const B=epName(cand[0].e).replace(/ \(.*\)/,'')+' · '+cand[0].m;
  add('sys',`🤝 Round ${i}/3: ${A} could not fix it → asking ${B} as debugger...`);
  const d=add('a','…');
  const msgs=[{role:'system',content:DBG_SYS},{role:'user',content:`Problem (found by ${A}'s output check):\n${problem.slice(0,1500)}\n\nCurrent project files:${ctx()}`}];
  const r=await ask(msgs,d,{list:cand.slice(0,4)});
  if(r.stopped)return false;
  if(!r.ok){add('sys err','⛔ Stopped: the second-opinion models did not answer.');return false}
  const fx=parseFiles(r.out);fill(d,`🤝 ${r.who} (second opinion):\n`+r.out);
  if(!fx.length){add('sys err',`⛔ Stopped: ${r.who} gave advice but no corrected files, so nothing was applied.`);return false}
  snaps.push(JSON.parse(JSON.stringify(files)));for(const f of fx)files[f.path]=f.content;save();render();
  add('sys',`✅ Applied ${r.who}'s fix to ${fx.map(f=>f.path).join(', ')}. Re-running the check...`);
  const errs=await runCheck(files);
  if(errs===null||!errs.length){add('sys','✓ Fixed after '+i+' round(s): '+A+' → '+r.who+'. Still test it yourself.');return true}
  problem=errs.slice(0,4).join('\n');prev=lastWho;add('sys err','Still failing:\n'+problem.slice(0,300))}
 add('sys err','⛔ Stopped after 3 rounds: still failing. Remaining error:\n'+problem.slice(0,400)+'\nTry "Undo last build" or describe what you see.');return false}
async function postChecks(fs,mode,auto){
 const tail=hist[hist.length-1];const rd=add('a','🔍 Specialist review...');
 const rm=[{role:'system',content:REVIEW_SYS},{role:'user',content:fs.map(f=>`--- ${f.path} ---\n${f.content}`).join('\n\n').slice(0,60000)}];
 const r=await ask(rm,rd);
 if(r.ok){if(/NO ISSUES FOUND/i.test(r.out)&&!parseFiles(r.out).length){rd.textContent=(()=>{try{const T=window.ForgeToolRuntime;if(T&&typeof T.reviewNoChangeLine==='function')return T.reviewNoChangeLine(r.who)}catch(e){}return '\u2139\ufe0f Review by '+((r.who&&String(r.who).trim())||'the reviewer model')+": read the files and asked for no changes. That is an opinion from the reviewer model, not a test - nothing here checked that the program does what you asked. Run it and see for yourself."})()}
  else{const fx=parseFiles(r.out);if(fx.length){snaps.push(JSON.parse(JSON.stringify(files)));for(const f of fx)files[f.path]=f.content}fill(rd,'🔍 Specialist review by '+r.who+' (fixes applied to the files below):\n'+r.out);if(tail&&tail.role==='assistant')tail.content+='\n\n[Reviewer fixes]\n'+r.out}}
 else if(!r.stopped)rd.textContent='(review skipped: no provider answered)';
 save();if(r.stopped||mode!=='build')return;
 const errs=await runCheck(files);if(errs===null)return;
 if(!errs.length){add('sys','✓ Ran it: no errors in the first seconds. Still try it yourself.');return}
 add('sys err','⚠ Runtime check found errors:\n'+errs.slice(0,4).join('\n').slice(0,500));
 await collab(errs.slice(0,4).join('\n'))}
// status screen
const CAT=[['gemini','Google Gemini','Free tier, no card (limits shown in AI Studio)','https://aistudio.google.com/apikey'],['groq','Groq','Free plan, no card (gpt-oss, Qwen; limits in console)','https://console.groq.com/keys'],['openrouter','OpenRouter','Free ":free" models, ~20/min and 50/day, no card','https://openrouter.ai/keys'],['ollama','Ollama (your PC)','Uncapped, free, runs on your computer','https://ollama.com'],['lmstudio','LM Studio (your PC)','Uncapped, free, runs on your computer','https://lmstudio.ai']]; const CK={gemini:['shell.cat.gemini.n','shell.cat.gemini.t'],groq:['shell.cat.groq.n','shell.cat.groq.t'],openrouter:['shell.cat.openrouter.n','shell.cat.openrouter.t'],ollama:['shell.cat.ollama.n','shell.cat.ollama.t'],lmstudio:['shell.cat.lmstudio.n','shell.cat.lmstudio.t']};function ct(k,i,f){try{return sh(CK[k][i],null,f)}catch(e){return f}}
const NO=[['Cerebras','needs a payment method (trial credit only)','https://inference-docs.cerebras.ai/support/rate-limits'],['Mistral','API needs billing activation','https://docs.mistral.ai/admin/billing-usage/usage-limits/'],['GitHub Models, NVIDIA NIM, Cloudflare Workers AI, SambaNova','block calls from a web page (no CORS), so Forge cannot use them without your own proxy','https://build.nvidia.com']]; function noT(n,t){try{return sh(n==='Cerebras'?'shell.no.cerebras':n==='Mistral'?'shell.no.mistral':'shell.no.cors',null,t)}catch(e){return t}}
function light(k){const r=cfg.eps.filter(e=>e.kind===k&&ready(e));if(!r.length)return['⚪',sh('shell.set.notSetUpShort',null,'not set up')];const n=Date.now();if(r.some(e=>!(e.until>n)))return['🟢',sh('shell.set.readyShort',null,'ready')];const e=r[0];return[e.why==='bad key'?'🔴':'🟡',sh('shell.set.pausedUntilShort',{why:whyT(e.why||'paused'),time:hhmm(e.until)},(e.why||'paused')+' until '+hhmm(e.until))]}

Forge.ui.registerSettingsPanel('providers-status',40,box=>{
 const d=document.createElement('div');d.className='prov';
 const hdr=document.createElement('div');const hb=document.createElement('b');hb.textContent=sh('shell.set.providers',null,'Providers');const hs=document.createElement('span');hs.className='small';hs.textContent=' '+sh('shell.set.providersHint',null,'(one key each, made by you, free only)');hdr.append(hb,hs);d.appendChild(hdr);
 for(const[k,n,t,l]of CAT){const[a,s]=light(k);const row=document.createElement('div');row.className='row';row.style.padding='2px 0';
  const ic=document.createElement('span');ic.textContent=a;
  const info=document.createElement('span');info.style.flex='1';const nb=document.createElement('b');nb.textContent=ct(k,0,n);const sm=document.createElement('span');sm.className='small';sm.textContent=' '+ct(k,1,t)+' · '+s;info.append(nb,sm);
  row.append(ic,info);
  if(isSafeHttpUrl(l)){const link=document.createElement('a');link.style.color='var(--a)';link.target='_blank';link.rel='noopener noreferrer';link.href=l;link.textContent=(k==='ollama'||k==='lmstudio')?sh('shell.set.install',null,'install'):sh('shell.set.getKey',null,'get key');row.appendChild(link)}
  d.appendChild(row)}
 const foot=document.createElement('div');foot.className='small';foot.style.marginTop='6px';
 const nb2=document.createElement('b');nb2.textContent=sh('shell.set.notFree',null,'Not supported as free:');foot.appendChild(nb2);
 for(const[n,t,l]of NO){foot.appendChild(document.createElement('br'));foot.append('• '+n+': '+noT(n,t)+' ');
  if(isSafeHttpUrl(l)){const link=document.createElement('a');link.style.color='var(--a)';link.target='_blank';link.rel='noopener noreferrer';link.href=l;link.textContent=sh('shell.set.source',null,'source');foot.appendChild(link)}}
 foot.appendChild(document.createElement('br'));
 foot.append(sh('shell.set.order',{btn:sh('shell.set.loadModels',null,'Load models / test')},'Order = chain order. If a model stops mid-build, the next one continues from the work so far. Add the provider below, paste its key, tap "Load models / test".'));
 d.appendChild(foot);
 box.appendChild(d);
});
// second-opinion button
(function(){const b=document.createElement('button');b.setAttribute('data-chip','second');b.setAttribute('data-chip-label','⚖ Second opinion');b.textContent=sh('shell.chip.second',null,'⚖ Second opinion');b.style.cssText='padding:4px 8px;font-size:13px';
 b.onclick=async()=>{if(busy)return;if(!Object.keys(files).length)return alert('Build something first');const t=$('#inp').value.trim()||'The user says the last result is wrong, incomplete or stuck. Review the files and fix what is broken.';$('#inp').value='';add('u','🤝 '+t);
  busy=true;Forge.v6write('runtime','setBusy',true);$('#send').textContent=sh('shell.stop',null,'Stop');ctl=new AbortController();try{const errs=await runCheck(files);await collab(t+(errs&&errs.length?'\nOutput check errors:\n'+errs.slice(0,4).join('\n'):''))}finally{busy=false;Forge.v6write('runtime','setBusy',false);$('#send').textContent=sh('shell.send',null,'Send');$('#stat').textContent=statusLine();save()}};
 const q=$('#bar').previousElementSibling;if(q)q.appendChild(b)})();

Forge.ai.chainList=chainList;Forge.ai.ask=ask;Forge.ai.collab=collab;Forge.preview.runCheck=runCheck;
Forge.modules.register('app3',{layer:'ai-orchestration',responsibility:'Multi-provider chain, mid-build handoff, second-opinion debugger, provider status panel',exports:['chainList','ask','runCheck','collab']});
// sh() is declared in app.js (the shell's string reader). The directive sits here, at the end, so no legacy line moves and the
// lint baseline's file:line entries stay where they were.
/* global sh, whyT */
