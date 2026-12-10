// app12: free-model routing. (a) quick retry once on 5xx/network errors before a model is put on cooldown (429 is never retried: it means the free cap),
// (b) step-aware ordering: cheap steps (rules, tasks) try small/local models first, hard steps (build, plan, debug) try the strongest first,
// (c) models that failed 3 times in a row recently are tried last. The existing provider chain, cooldowns and mid-answer hand-over stay as they are.
let routeHint='';const MSK='forge.mstats';
let MST=(()=>{const v=Forge.storage.readJson(MSK,{});return v&&typeof v==='object'&&!Array.isArray(v)?v:{}})();
Forge.state.modelStats=MST;
function mstSave(){Forge.storage.writeJson(MSK,MST);Forge.state.modelStats=MST;Forge.events.emit('routing:stats-updated',{keys:Object.keys(MST).length})}
function mkey(e,m){return e.kind+'|'+m}
function strength(e,m){const n=(m||'').toLowerCase();let s=1;
 const loc=e.kind==='ollama'||e.kind==='lmstudio';
 if(loc&&/\b(0\.5|1|1\.5|2|3|4|7|8)b\b|mini|small|nano|lite/.test(n))return 0;
 if(/120b|405b|235b|480b|671b|\bpro\b|3\.8-flash$|3\.6-flash$|coder|deepseek|kimi|glm|nemotron.*(ultra|super)|maverick/.test(n))s=4;
 else if(/70b|72b|large|31b|32b|27b|3\.5-flash$/.test(n))s=3;
 else if(/flash-lite|\b(1|2|3|4|7|8)b\b|mini|small|nano|lite/.test(n))s=e.kind==='ollama'||e.kind==='lmstudio'?0:1;
 else s=loc?1:2;return s}
function cheapFirst(a,b){const sa=strength(a.e,a.m),sb=strength(b.e,b.m);
 const la=(a.e.kind==='ollama'||a.e.kind==='lmstudio')?-1:0,lb=(b.e.kind==='ollama'||b.e.kind==='lmstudio')?-1:0;return la-lb||sa-sb}
function recentlyBad(e,m){const s=MST[mkey(e,m)];return s&&s.streak>=3&&Date.now()-s.at<30*60e3}
const _cl12=chainList;
chainList=async function(){const L=await _cl12();if(!L.length)return L;
 const idx=new Map(L.map((x,i)=>[x,i]));let out=L.slice();
 if(routeHint==='cheap')out.sort((a,b)=>cheapFirst(a,b)||idx.get(a)-idx.get(b));
 else if(routeHint==='hard')out.sort((a,b)=>strength(b.e,b.m)-strength(a.e,a.m)||idx.get(a)-idx.get(b));
 out.sort((a,b)=>(recentlyBad(a.e,a.m)?1:0)-(recentlyBad(b.e,b.m)?1:0));return out};
const _fi12=failIt;
failIt=function(e,m,x,n){const k=mkey(e,m);const s=MST[k]||{streak:0,ok:0,fail:0};s.streak++;s.fail++;s.at=Date.now();MST[k]=s;mstSave();return _fi12(e,m,x,n)};
function noteOk(who){if(!who||!who.key)return;const[i,m]=String(who.key).split('|');const e=cfg.eps[+i];if(!e)return;const k=mkey(e,m);const s=MST[k]||{streak:0,ok:0,fail:0};s.streak=0;s.ok++;s.at=Date.now();MST[k]=s;mstSave()}
const _st12=stream;
stream=async function(e,msgs,onTok,signal){let got=0;const on=t=>{got+=t.length;onTok(t)};
 try{return await _st12(e,msgs,on,signal)}
 catch(x){if(x&&x.name==='AbortError')throw x;const st=x&&x.status;
  if(got===0&&(st>=500||st===0||st===undefined)&&!(signal&&signal.aborted)){await new Promise(r=>setTimeout(r,1500));if(signal&&signal.aborted)throw x;return await _st12(e,msgs,on,signal)}
  throw x}};
// D3, TD-01: this was a reassignment of the ask global; it is a named step now, so the chain reads as a list. The body is the
// same: set the route hint for the call, clear it after, and note a good answer against the model that gave it. The base for ask
// is registered by app11, which loads first and binds first.
Forge.ai.pipeline.use('ask','route-hint',async function(args,next){const msgs=args[0];const sys=msgs&&msgs[0]&&typeof msgs[0].content==='string'?msgs[0].content:'';
 routeHint=/STAGE [14] of 5: (PROJECT RULES|TASKS)/.test(sys)?'cheap':(sys.startsWith(SYS.slice(0,60))||sys.startsWith('You are the ARCHITECT')||sys.startsWith('You are a senior debugger')?'hard':'');
 try{const r=await next(args);if(r&&r.ok&&typeof lastWho!=='undefined')noteOk(lastWho);return r}finally{routeHint=''}});
ask=Forge.ai.bind('ask');

Forge.ai.strength=strength;Forge.ai.recentlyBad=recentlyBad;
Forge.modules.register('app12',{layer:'ai-orchestration',responsibility:'Step-aware free-model routing, transient retry, and failure streak tracking',exports:['strength','cheapFirst','recentlyBad']});
