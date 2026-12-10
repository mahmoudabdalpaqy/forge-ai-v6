// app13: (1) "goldfish" fresh-eyes review for Spec mode (pattern from Google's Elephant-Goldfish workflow, Apache-2.0; own prompt and code):
//        /review in Spec mode sends ONLY the project documents to a reviewer that has not seen the chat, preferring a different model than the author.
//        (2) Safe Interaction Testing (replaces unsafe blind clicking): allowlist-based non-destructive interaction testing in sandboxed iframe
//        with strict limits, no auto-confirm/prompt stubbing, no form submission, no external links, and per-element error isolation.
const GOLDFISH_SYS=`You are a GOLDFISH reviewer. You have NOT seen the conversation that produced these documents and you must not guess what was meant. Read only the documents below. Find: 1) unstated assumptions, 2) ambiguous or vague requirements, 3) contradictions between documents, 4) requirements that cannot be tested, 5) missing failure cases and edge cases, 6) anything in plan.md or tasks.md that is not required by spec.md. For each finding give one concrete question for the author. Do NOT rewrite the documents and do not praise. Write the result as REVIEW.md in a block whose info string is file:REVIEW.md, then one line summarising how many blocking issues there are. Answer in the language of the documents.`;
const _ss13=specStage;
specStage=function(t){if(/^\s*\/review\b/i.test(t||''))return'review';return _ss13(t)};
let avoidKey='';
// D3, TD-01: this used to reassign the chainList global, so what ran depended on script order and no single file showed the chain.
// It is a named step now: the base is chainList itself, and the ask wrapper below still sets avoidKey for it.
Forge.ai.pipeline.core('chainList',chainList);
Forge.ai.pipeline.use('chainList','avoid-key',async function(args,next){const L=await next(args);if(!avoidKey||L.length<2)return L;
 const k=x=>cfg.eps.indexOf(x.e)+'|'+x.m;return L.filter(x=>k(x)!==avoidKey).concat(L.filter(x=>k(x)===avoidKey))});
chainList=Forge.ai.bind('chainList');
// D3, TD-01: the goldfish review was a reassignment of the ask global; it is a named step now, outermost because it is registered
// last, which is the position it held before. It hands the reviewer only the documents, never the chat. The base for ask was
// registered by app12, which loads first, so this file adds a step and rebinds rather than registering a base of its own.
Forge.ai.pipeline.use('ask','goldfish-review',async function(args,next){const msgs=args[0],d=args[1],opt=args[2];
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 const last=main?msgs[msgs.length-1].content.replace(/^\[MODE[^\]]*\]\s*/,''):'';
 if(!main||(opt&&opt.list)||$('#mode').value!=='spec'||!/^\s*\/review\b/i.test(last))return next(args);
 const docs=['RULES.md','spec.md','plan.md','tasks.md'].filter(f=>files[f]).map(f=>`--- ${f} ---\n${files[f]}`).join('\n\n');
 if(!files['spec.md']){d.textContent='No spec.md yet. Write the spec first in Spec mode, then use /review.';return{out:'No spec.md yet. Write the spec first, then use /review.',ok:true,stopped:false}}
 add('sys','🐟 Goldfish review: a reviewer who has not seen this chat reads only the documents'+(typeof lastWho!=='undefined'&&lastWho?' (avoiding '+lastWho.label+' if another model is available)':'')+'.');
 const m=[{role:'system',content:GOLDFISH_SYS},{role:'user',content:docs.slice(0,60000)}];
 avoidKey=(typeof lastWho!=='undefined'&&lastWho&&lastWho.key)||'';
 try{return await next([m,d,opt])}finally{avoidKey=''}});
ask=Forge.ai.bind('ask');

// ---- Safe Interaction Testing (replaces blind clickScript)
const SAFE_CLICK_LIMITS={maxElements:25,maxDurationMs:3500,stepDelayMs:60,initDelayMs:400};
const SAFE_CLICK_SELECTOR='button,input[type=button],[role=button],[role=tab],summary,a[href^="#"],select,input[type=checkbox],input[type=radio]';
const DANGEROUS_ACTION_RE=/\b(delete|remove|destroy|erase|purge|clear|wipe|reset|drop|truncate|submit|send|post|publish|deploy|save|confirm|approve|pay|purchase|buy|checkout|subscribe|charge|refund|logout|log\s*out|sign\s*out|disconnect|revoke|unsubscribe|transfer|withdraw)\b|(حذف|مسح|إزالة|تفريغ|تدمير|إرسال|نشر|اعتماد|تأكيد|دفع|شراء|إتمام\s*الشراء|اشتراك|خروج|تسجيل\s*الخروج)/i;
const DANGEROUS_HANDLER_RE=/\b(fetch|XMLHttpRequest|sendBeacon|submit|open|assign|replace|reload|confirm|prompt)\s*\(|location\s*=|\.submit\b/i;

function isSafeClickTarget(el){
 if(!el)return{ok:false,reason:'missing'};
 const ga=n=>typeof el.getAttribute==='function'?el.getAttribute(n):null;
 const ha=n=>typeof el.hasAttribute==='function'?el.hasAttribute(n):ga(n)!==null;
 if(el.disabled||ga('disabled')!==null||ga('aria-disabled')==='true')return{ok:false,reason:'disabled'};
 if(el.hidden||ha('hidden')||ga('aria-hidden')==='true')return{ok:false,reason:'hidden'};
 if(el.style&&(el.style.display==='none'||el.style.visibility==='hidden'))return{ok:false,reason:'hidden'};
 if(typeof getComputedStyle==='function'){try{const cs=getComputedStyle(el);if(cs&&(cs.display==='none'||cs.visibility==='hidden'))return{ok:false,reason:'hidden'};if('offsetParent'in el&&el.offsetParent===null&&(!cs||cs.position!=='fixed'))return{ok:false,reason:'hidden'}}catch{}}
 else if('offsetParent'in el&&el.offsetParent===null)return{ok:false,reason:'hidden'};

 const tag=String(el.tagName||'').toLowerCase();
 const type=String(ga('type')||el.type||'').toLowerCase();
 const role=String(ga('role')||'').toLowerCase();

 if(tag==='input'&&['submit','reset','file','image'].includes(type))return{ok:false,reason:'submit-or-sensitive-input'};
 if(tag==='button'){
  if(type==='submit'||type==='reset')return{ok:false,reason:'submit-or-reset-button'};
  if(!type&&typeof el.closest==='function'&&el.closest('form'))return{ok:false,reason:'implicit-form-submit'};
  if(ha('formaction')||ha('formmethod'))return{ok:false,reason:'form-action-override'}}
 if(tag==='a'){
  const href=String(ga('href')||'').trim();
  const target=String(ga('target')||'').toLowerCase();
  if(target==='_blank'||ha('download'))return{ok:false,reason:'external-or-download-link'};
  if(!href.startsWith('#'))return{ok:false,reason:'external-or-navigation-link'}}

 if(ha('data-unsafe')||ha('data-destructive'))return{ok:false,reason:'destructive-attribute'};
 const dMethod=String(ga('data-method')||'').toLowerCase();
 if(['post','put','patch','delete'].includes(dMethod))return{ok:false,reason:'mutating-method'};
 const dAct=String(ga('data-action')||'');
 if(DANGEROUS_ACTION_RE.test(dAct))return{ok:false,reason:'destructive-data-action'};

 const meta=[el.innerText,el.textContent,el.value,ga('aria-label'),ga('title'),el.id,ga('name'),el.className].filter(Boolean).join(' ');
 if(DANGEROUS_ACTION_RE.test(meta))return{ok:false,reason:'destructive-label'};

 const onclickAttr=String(ga('onclick')||'');
 if(onclickAttr&&DANGEROUS_HANDLER_RE.test(onclickAttr))return{ok:false,reason:'unsafe-inline-handler'};

 const allowlisted=tag==='button'||tag==='summary'||tag==='select'||(tag==='input'&&['button','checkbox','radio'].includes(type))||(tag==='a'&&String(ga('href')||'').trim().startsWith('#'))||role==='button'||role==='tab'||ga('data-safe-test')==='true';
 if(!allowlisted)return{ok:false,reason:'not-in-allowlist'};
 return{ok:true,reason:'safe-allowlist'}}

function clickScript(id='__ID__',token='__TOKEN__',targetOrigin='*',limits=SAFE_CLICK_LIMITS){
 const cfgL=Object.assign({},SAFE_CLICK_LIMITS,limits||{});
 return `(function(){
  const FID=${JSON.stringify(id)};
  const TOK=${JSON.stringify(token)};
  const TO=${JSON.stringify(targetOrigin)};
  const MAX_ELS=${Number(cfgL.maxElements)||25};
  const MAX_MS=${Number(cfgL.maxDurationMs)||3500};
  const STEP_MS=${Number(cfgL.stepDelayMs)||60};
  const INIT_MS=${Number(cfgL.initDelayMs)||400};
  const sel=${JSON.stringify(SAFE_CLICK_SELECTOR)};
  const DANGEROUS_ACTION_RE=${DANGEROUS_ACTION_RE.toString()};
  const DANGEROUS_HANDLER_RE=${DANGEROUS_HANDLER_RE.toString()};
  const isSafeClickTarget=${isSafeClickTarget.toString()};
  const p=(m,tp)=>{try{parent.postMessage({fid:FID,token:TOK,type:tp||'click',m:String(m)},TO)}catch{}};
  if(typeof document!=='undefined'&&document.addEventListener){
   document.addEventListener('submit',function(ev){if(ev&&typeof ev.preventDefault==='function')ev.preventDefault();p('CLICKSKIP form-submit-blocked','click')},true)}
  function labelOf(e){return(e.innerText||e.textContent||e.value||e.id||(typeof e.getAttribute==='function'&&e.getAttribute('aria-label'))||e.tagName||'element').toString().trim().replace(/\\s+/g,' ').slice(0,30)}
  function run(){
   const startedAt=Date.now();
   const all=[...document.querySelectorAll(sel)];
   const els=[];let skipped=0;
   for(const e of all){
    const chk=isSafeClickTarget(e);
    if(chk.ok){if(els.length<MAX_ELS)els.push(e);else{skipped++;p('CLICKSKIP '+labelOf(e)+' (max-elements-limit)','click')}}
    else{skipped++;p('CLICKSKIP '+labelOf(e)+' ('+chk.reason+')','click')}}
   let i=0;
   p('CLICKTEST '+els.length+' elements (skipped '+skipped+')','click');
   (function step(){
    if(Date.now()-startedAt>=MAX_MS){p('CLICKTIMEOUT '+i+'/'+els.length,'click');p('CLICKDONE','done');return}
    if(i>=els.length){p('CLICKDONE','done');return}
    const e=els[i++];const lab=labelOf(e);
    p('CLICK #'+i+' '+lab,'click');
    try{e.click();p('CLICKOK #'+i+' '+lab,'click')}
    catch(x){p('ERROR '+(x&&x.message||String(x)),'error')}
    setTimeout(step,STEP_MS)})()}
  setTimeout(run,INIT_MS)})();`}

function clickErrors(msgs){
 let cur='';const errs=[],log=[];let n=0,tested=0,skipped=0,passed=0,timedOut=false;
 for(const m of (msgs||[])){
  const c=String(m);log.push(c);
  const tm=c.match(/^CLICKTEST (\d+) elements(?: \(skipped (\d+)\))?/);
  if(tm){n=+tm[1];if(tm[2]!=null)skipped=+tm[2]}
  else if(/^CLICKSKIP /.test(c)){if(!tm)skipped=Math.max(skipped,log.filter(x=>/^CLICKSKIP /.test(x)).length)}
  else if(/^CLICK #/.test(c)){cur=c.replace(/^CLICK /,'');tested++}
  else if(/^CLICKOK #/.test(c)){passed++}
  else if(/^CLICKTIMEOUT/.test(c)){timedOut=true}
  else if(/^ERROR/.test(c)&&cur){errs.push(c.replace(/^ERROR/,'ERROR after clicking '+cur+':'))}}
 return{n,tested,skipped,passed,timedOut,errs:[...new Set(errs)],log}}

async function clickTest(fileMap=files){
 const page=assemble(fileMap);if(!page)return null;
 const totalBudget=SAFE_CLICK_LIMITS.initDelayMs+(SAFE_CLICK_LIMITS.maxElements*SAFE_CLICK_LIMITS.stepDelayMs)+SAFE_CLICK_LIMITS.maxDurationMs+800;
 const out=await sandboxRun((h,meta)=>{
  const tail='<script>'+clickScript(meta.id,meta.token,meta.targetOrigin,SAFE_CLICK_LIMITS)+'<\/script>';
  return(/<head[^>]*>/i.test(page)?page.replace(/<head[^>]*>/i,m=>m+h):h+page)+tail
 },totalBudget,{doneSignal:'CLICKDONE'});
 return clickErrors(out)}

const _rc13=runCheck;
runCheck=async function(fileMap=files){
 const fm=fileMap||files;
 const base=await _rc13(fm);if(base===null||base.length)return base;
 if(!(fm['index.html']||Object.keys(fm).some(k=>/\.html?$/.test(k))))return base;
 try{const r=await clickTest(fm);if(!r)return base;lastClick=r;return r.errs}catch(err){Forge.errors.record(err,'CLICK_TEST_ERROR');return base}};
let lastClick=null;

Forge.preview.isSafeClickTarget=isSafeClickTarget;
Forge.preview.clickScript=clickScript;
Forge.preview.clickErrors=clickErrors;
Forge.preview.clickTest=clickTest;
Forge.modules.register('app13',{layer:'qa-review',responsibility:'Goldfish fresh-eyes spec review and allowlist-based safe interaction testing',exports:['isSafeClickTarget','clickScript','clickErrors','clickTest']});
