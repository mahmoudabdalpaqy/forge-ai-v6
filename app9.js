// app9: test gate before write + checkpoints with revert.
// Gate: a proposed change is applied to an isolated temporary copy of the project and checked (JSON/JS syntax, then the project's own run-check: page error check or Python run) without ever mutating global `files`.
// If it fails, one repair round runs. If it still fails the change is NOT written; it is held and the user can apply it anyway.
let cpN=0;const CPK='forge.cps';
let CPS=(()=>{const v=Forge.storage.readJson(CPK,[]);return Array.isArray(v)?v:[]})();
Forge.state.checkpoints=CPS;
function cpSave(){
 if(!Forge.storage.writeJson(CPK,CPS.slice(-12))){CPS=CPS.slice(-4);Forge.storage.writeJson(CPK,CPS)}
 Forge.state.checkpoints=CPS;
 if(typeof idbPut==='function')idbPut('cps',CPS.slice(-12));
 Forge.events.emit('checkpoints:changed',{count:CPS.length});
}
function cpMake(label,sourceFiles=files){CPS.push({id:'c'+Date.now().toString(36)+(++cpN).toString(36),at:Date.now(),label:String(label).slice(0,70),files:sanitizeFilesMap(sourceFiles)});CPS=CPS.slice(-12);cpSave();cpDraw()}
function cpRevert(id){const c=CPS.find(x=>x.id===id);if(!c)return false;cpMake('before revert',files);files=Forge.v6write('patches','setFiles',c.files,'checkpoint-revert');save();render();if(typeof showCode==='function')showCode();return true}
function cpDraw(){const b=$('#cpbox');if(!b)return;const l=b.querySelector('.cpl');l.textContent='';
 if(!CPS.length){l.textContent=sh('shell.set.cp.none',null,'No checkpoints yet. One is taken automatically before every Build change.');return}
 CPS.slice().reverse().forEach(c=>{const r=document.createElement('div');r.className='row';r.style.padding='2px 0';const t=document.createElement('span');t.className='small';t.style.flex='1';t.textContent=new Date(c.at).toLocaleTimeString()+' · '+c.label+' · '+sh('shell.set.cp.files',{n:Object.keys(c.files).length},Object.keys(c.files).length+' files');
  const bt=document.createElement('button');bt.textContent=sh('shell.set.cp.revert',null,'Revert');bt.onclick=()=>{if(confirm(sh('shell.set.cp.confirm',null,'Restore the project to this checkpoint? Current state is saved as a checkpoint first.'))){cpRevert(c.id);cpDraw()}};r.appendChild(t);r.appendChild(bt);l.appendChild(r)})}

Forge.ui.registerSettingsPanel('checkpoints',10,box=>{
 const d=document.createElement('div');d.className='prov';d.id='cpbox';
 d.innerHTML='<b>'+sh('shell.set.cp.title',null,'Checkpoints')+'</b> <span class="small">'+sh('shell.set.cp.hint',null,'(project snapshots; revert any time)')+'</span><div class="cpl"></div>';
 box.appendChild(d);cpDraw();
});

function staticErrs(fs){const e=[];for(const[p,c]of Object.entries(fs)){
  if(/\.json$/i.test(p)){try{JSON.parse(c)}catch(x){e.push(p+': invalid JSON ('+String(x.message).slice(0,80)+')')}}
  else if(/\.js$/i.test(p)&&!/^\s*(import|export)\s/m.test(c)){try{new Function(c)}catch(x){if(typeof EvalError==='undefined'||!(x instanceof EvalError))e.push(p+': JavaScript syntax error ('+String(x.message).slice(0,80)+')')}}}
 return e}
function buildGateSnapshot(fs,baseFiles=files){const tmp=sanitizeFilesMap(baseFiles);
 for(const f of (fs||[])){if(!f||typeof f.path!=='string'||UNSAFE_KEYS.has(f.path))continue;tmp[f.path]=f.content}
 return tmp}let gateRan='none',gateBeh=null,gateLastErrs=[],gateDidRun=false;
async function gateCheck(fs,baseFiles=files,checkFn=runCheck){
 const candidateFiles=buildGateSnapshot(fs,baseFiles);
 const proposedMap={};for(const f of (fs||[])){if(f&&f.path&&!UNSAFE_KEYS.has(f.path))proposedMap[f.path]=candidateFiles[f.path]}
 const errs=staticErrs(proposedMap);
 if(errs.length){gateRan='none';gateBeh=null;gateDidRun=true;gateLastErrs=errs.slice();return errs}
 let r=null;
 try{r=await checkFn(Object.assign({},candidateFiles))}
 catch(x){Forge.errors.record(x,'GATE_CHECK_ERROR');r=null}
 gateDidRun=true;gateRan=Array.isArray(r)?'runtime':'none';gateBeh=await gateProbe(candidateFiles);if(gateBeh&&gateBeh.ran)gateRan='runtime';const allErrs=(Array.isArray(r)?r:[]).concat(gateBeh&&gateBeh.state==='fail'?[probeErrText(gateBeh)]:[]);gateLastErrs=allErrs.slice();return allErrs}
let heldPatch=null;
// D3, TD-01: this was a reassignment of the ask global; it is the named step "gate" now, registered by this file in load
// order. The body is unchanged apart from calling the rest of the chain where it called the previous binding.
Forge.ai.pipeline.use('ask','gate',async function(args,next){
 const msgs=args[0],d=args[1],opt=args[2];
 const call=(m,d2,o2)=>{const a=args.slice();a[0]=m;a[1]=d2;a[2]=o2;return next(a)};
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 const r=await call(msgs,d,opt);
 const skip=(!main?'this reply was not the main chat turn':(opt&&opt.list)?'the reply was a list request':(!r?'there was no reply':!r.ok?'the reply was an error':r.stopped?'the reply was stopped before it finished':$('#mode').value!=='build'?'the chat is not in Build mode':LS.getItem('forge.gate')==='off'?'the gate is switched off':null)); if(skip){try{if(r&&r.ok&&r.out&&parseFiles(r.out).length)add('sys err','🧪 Gate: not run - '+skip+'. The files below were written but nothing checked them.')}catch(e){}return r}
 let fs=parseFiles(r.out);
 if(!fs.length){const T=(typeof window!=='undefined'&&window.ForgeToolRuntime)||null;const ref=(T&&typeof T.refusalKind==='function')?T.refusalKind(r.out):{refusal:false,objection:''};if(!ref.refusal)return r;
  // A refusal is a hard no from one model, not a bad answer to improve. Live run 47896656713 spent 25 minutes re-asking
  // qwen2.5-coder:14b after it declined, and the harness reported the cap as "the model did not finish". So: the task
  // goes to the next model unchanged, every model that declined is logged, and when they all have, the user is told that
  // plainly instead of being left with a hang.
  const mdl=(Forge.state&&Forge.state.cfg&&(Forge.state.cfg.model||((Forge.state.cfg.eps||[])[0]||{}).model))||'';
  const tried=[{model:mdl,objection:ref.objection}];let used=null,f2=[];
  const alts=((Forge.ai&&Forge.ai.models)||[]).filter(n=>n&&n!==mdl);
  for(const alt of alts){const r3=await call(msgs,d,{model:alt});const f3=(r3&&r3.ok&&!r3.stopped)?parseFiles(r3.out):[];
   if(f3.length){f2=f3;used=r3;add('sys','\u21aa\ufe0e '+alt+' wrote the files after '+mdl+' declined the task.');break}
   const ref3=(typeof T.refusalKind==='function')?T.refusalKind(String((r3&&r3.out)||'')):{refusal:false,objection:''};
   tried.push({model:alt,objection:ref3.objection||'it wrote no file'})}
  add('sys err',(typeof T.refusalTriedLine==='function')?T.refusalTriedLine(tried):'Refused: '+tried.map(x=>x.model).join(', ')+'.');
  if(!f2.length){add('sys err',(typeof T.refusalAllSentence==='function')?T.refusalAllSentence({tried}):'The model declined the task. Nothing was written.');return r}
  r.out=used.out;r.ok=true;fs=f2}

 let errs=await gateCheck(fs,files,runCheck);
 if(!errs.length){finishGate(fs,msgs,r,gateBeh,false);return r}
 add('sys err',gateHead(errs)+'\n'+errs.slice(0,4).join('\n').slice(0,400)+'\nAsking the model to fix it (up to 3 attempts) before anything is written.');
 const round=await gateFixRound(fs,msgs,r,errs,(m)=>call(m,d,opt));
 if(round.action!=='hold'){finishGate(round.fs,msgs,round.res,gateBeh,round.action==='write-failed');return round.res}
 fs=round.fs;errs=round.errs;
 // Nothing was written: V5 holds the patch and offers Apply anyway (unchanged behaviour for a real failure).
 heldPatch=fs.map(f=>({path:f.path,content:f.content}));
 const note=fs.map(f=>f.path).join(', ');
 Forge.events.emit('gate:held',{files:fs.map(f=>f.path),errors:errs.slice(0,4)});
 if(probeOnlyErrs(errs))Forge.workflow.probeFailed={paths:fs.map(f=>f.path),reason:String(errs[0]).replace(/^behaviour: /,'').slice(0,200)};
 const hold=add('sys err',finalSentence({beh:gateBeh,errs:errs,attempts:round.attempts})+'. Your project is unchanged. Held files: '+note);
 const b=document.createElement('button');b.textContent='Apply anyway';b.onclick=()=>{if(!heldPatch)return;cpMake('before held patch',files);snaps.push(JSON.parse(JSON.stringify(files)));heldPatch.forEach(f=>{if(!UNSAFE_KEYS.has(f.path))files[f.path]=f.content});files=Forge.v6write('patches','setFiles',files,'held-patch');heldPatch=null;save();render();if(typeof showCode==='function')showCode();Forge.events.emit('gate:held-applied',{});b.disabled=true;b.textContent='Applied'};
 hold.appendChild(document.createElement('br'));hold.appendChild(b);
 r.out=r.out.replace(/```file:([^\n`]+)\n[\s\S]*?\n```/g,(_,p)=>'[held, not written: '+p.trim()+']');
 return r;
});
ask=Forge.ai.bind('ask');
// The line the gate opens the repair round with. A probe verdict is the most actionable thing the gate knows, so it is
// said in the probe's own words; a static error keeps the V5 sentence.
function gateHead(errs){
 if(gateBeh&&gateBeh.state==='fail')return '🧪 Gate: the program ran and did not do what you asked - '+String(gateBeh.reason||'').slice(0,240)+'.';
 try{const T=window.ForgeToolRuntime;if(T&&typeof T.gateLine==='function')return T.gateLine({errs:errs,ran:gateRan})}catch(e){}
 return gateRan==='runtime'?'🧪 Gate: the change fails on a temporary copy.':'🧪 Gate: the change has an error before anything was written.'}
// One plain sentence after the repair loop gives up: what the check found, how many attempts were made, and what the user
// can do now. True in both shapes, a probe verdict and a plain error, and it never says the change was fine.
function finalSentence(o){
 const errs=(o&&Array.isArray(o.errs))?o.errs:[];const max=(o&&o.max)||3;
 const n=Math.max(1,Math.min(max,(o&&o.attempts)||max));const beh=o&&o.beh;
 let why='';
 if(beh&&beh.state==='fail'&&beh.reason)why=String(beh.reason).slice(0,240);
 else if(errs.length)why=String(errs[0]).replace(/^behaviour: /,'').slice(0,240);
 else why='the model sent no file that could be checked';
 return '⛔ Not written after '+n+' attempt'+(n===1?'':'s')+': '+why+'. Next: ask again with another model in the model menu, or press Apply anyway to keep this file and fix it yourself.';
}
Forge.workflow.qualityCard=qualityCard;Forge.workflow.drawQualityCard=drawQualityCard;Forge.workflow.gateCheck=gateCheck;Forge.workflow.cpMake=cpMake;Forge.workflow.cpRevert=cpRevert;Forge.workflow.gateLastRan=()=>gateRan;Forge.workflow.gateLastBehaviour=()=>gateBeh;Forge.workflow.gateFixRound=gateFixRound;Forge.workflow.finalSentence=finalSentence;Forge.workflow.gateHead=gateHead;
// The card exists before any run. A newcomer who opens Preview should see what the card means and what state the project is
// in, not an empty frame, so it is drawn at load and again whenever Preview is opened.
function qcardBoot(){try{drawQualityCard();if(window.Forge&&Forge.events&&typeof Forge.events.on==='function')Forge.events.on('tab:changed',e=>{if(e&&e.tab==='prev')drawQualityCard()})}catch(e){}}
// Guarded: the gate tests eval this file in a sandbox that has no DOM.
try{if(typeof document!=='undefined'){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',qcardBoot);else qcardBoot()}}catch(e){}
async function gateFixRound(fs,msgs,r,errs,askFn){
 const MAX=3;let cur=fs,lastRes=r,lastErrs=errs;
 for(let attempt=1;attempt<=MAX;attempt++){
  const fm=msgs.concat([{role:'assistant',content:String((lastRes&&lastRes.out)||'')},{role:'user',content:fixPrompt(lastErrs,attempt,MAX)}]);
  const r2=await askFn(fm);
  if(!(r2&&r2.ok&&!r2.stopped))return {action:'hold',fs:cur,res:r2,errs:lastErrs,attempts:attempt};
  const f2=parseFiles(r2.out);
  if(!f2.length){lastRes=r2;lastErrs=['the reply carried no file:PATH block, so nothing was checked'];continue}
  const m=new Map(cur.map(f=>[f.path,f]));f2.forEach(f=>m.set(f.path,f));
  cur=[...m.values()];
  const errs2=await gateCheck(cur,files,runCheck);
  if(!errs2.length)return {action:'repaired',fs:cur,res:r2,errs:[],attempts:attempt};
  if(attempt===MAX)return {action:'hold',fs:cur,res:r2,errs:errs2,attempts:attempt};
  lastRes=r2;lastErrs=errs2;
 }
 return {action:'hold',fs:cur,res:lastRes,errs:lastErrs,attempts:MAX};
}
// What the model is told when its change failed: the gate's own words, what the program did when Forge ran it, and which
// attempt this is, so a repair is a repair of the cause and not a guess. Kept separate so a test can read it.
function fixPrompt(errs,attempt,max){
 const cut=(()=>{const c=Forge.workflow&&Forge.workflow.replyCut&&Forge.workflow.replyCut();if(!c)return '';const by=c.numCtx?("the model's context window ("+c.numCtx+' tokens)'):((c.provider||'the provider')+"'s output limit");return 'Your previous answer was cut off by '+by+' before the file was finished, so it is incomplete. Write the complete file again, all of it.\n'})();
 const own=(()=>{try{const T=window.ForgeToolRuntime;if(gateBeh&&gateBeh.applies&&T&&typeof T.behaviourLine==='function')return T.behaviourLine(gateBeh)}catch(e){}return ''})();
 const L=['Attempt '+attempt+' of '+max+': the change you sent failed the check that runs before anything is written.'];
 if(own)L.push("The gate's own words: "+own);
 if(gateBeh&&gateBeh.reason)L.push('What the program did when Forge ran it: '+String(gateBeh.reason).slice(0,600));
 L.push('The check said:');L.push(errs.slice(0,4).join('\n'));
 L.push('Fix the cause, not the wording. Reply with the COMPLETE corrected file in one file:PATH block (every line, not a diff), plus one line on what was wrong.');
 return cut+L.join('\n');
}


// ---- Quality and delivery: the three things a person needs in one place before handing a project over ---------------
// What the gate decided, what it actually checked, and the one action that hands the project over. The model is pure on
// purpose: plain inputs in, plain data out, so a test can read it without a DOM. The drawer below is the only part that
// touches the page, and every sentence goes through `say` so both languages stay in the shell's table.
function qualityCard(inp){
 const g=inp||{},ran=g.ran||'none',beh=g.beh||null;
 const errs=Array.isArray(g.errs)?g.errs.filter(Boolean):[];
 const files=g.files||{},say=typeof g.say==='function'?g.say:((k,f)=>f);
 const n=Object.keys(files).length,probe=beh&&typeof beh==='object'?beh:null;
 const failed=errs.length>0||!!(probe&&probe.state==='fail');
 // Before the first gate there is nothing to report: a card that said "only the syntax was checked" would claim a check nobody ran.
 const notRun=!g.checked&&ran==='none'&&!probe&&!errs.length;
 const state=failed?'failed':notRun?'not-run':ran==='runtime'?'passed':'syntax-only';
 const head=state==='not-run'?say('shell.q.notrun','Nothing has been checked yet. When you build something, every file is read for syntax errors and the page is loaded in a browser, and this card reports both.')
  :state==='failed'?say('shell.q.failed','The last change did not pass its check, so what is on this page is the last thing that did.')
  :state==='passed'?say('shell.q.passed','The last change ran on a temporary copy and reported no error. That is not a check that it does what you asked.')
  :say('shell.q.syntax','Only the syntax was checked. Nothing was run, so nothing here says this works.');
 const checked=[{label:say('shell.q.check.syntax','Every file: JSON and JavaScript syntax'),state:state==='not-run'?'skipped':'done'}];
 checked.push({label:ran==='runtime'?say('shell.q.check.ran','The project: ran on a temporary copy'):state==='not-run'?say('shell.q.check.page','The page: loaded in a browser'):say('shell.q.check.notrun','The project: not run (nothing here could run)'),state:ran==='runtime'?'done':'skipped'});
 if(probe)checked.push({label:say('shell.q.check.page','The page: loaded in a browser'),state:probe.state==='pass'?'done':probe.state==='fail'?'failed':'skipped'});
 // The gate already bounds its own messages (80 for a syntax error, 240 for the page probe), so the card shows them whole
 // rather than cutting a second time and hiding where the cut was.
 const failure=String(errs[0]||(probe&&probe.line)||'');
 return {state:state,head:head,checked:checked,failure:failure,files:n,
  deliver:{label:say('shell.q.deliver','Download the project (.zip)'),
   note:n?say('shell.q.deliver.n','The zip carries all '+n+' file'+(n===1?'':'s')+' as they are on this page.'):say('shell.q.deliver.empty','There is nothing to hand over yet: this project has no files.')}};
}
// ---- the card on the page --------------------------------------------------------------------------------------------
function drawQualityCard(){
 const panel=document.getElementById('t-prev');if(!panel)return null;
 let box=document.getElementById('qcard');
 if(!box){box=document.createElement('div');box.id='qcard';box.className='prov';box.style.flex='0 0 auto';box.style.alignSelf='flex-start';box.style.height='auto';box.style.marginBottom='8px';panel.insertBefore(box,panel.firstChild)}
 const say=(k,f)=>{try{return sh(k,null,f)}catch(e){return f}};
 const m=qualityCard({ran:gateRan,beh:gateBeh,files:files,errs:gateLastErrs,checked:gateDidRun,say:say});
 const esc=t=>String(t==null?'':t).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
 const lines=m.checked.map(c=>'<div class="small">'+(c.state==='done'?'\u2713 ':c.state==='failed'?'\u2717 ':'\u2013 ')+esc(c.label)+'</div>').join('');
 box.innerHTML='<div><b>'+esc(say('shell.q.title','Quality and delivery'))+'</b></div><div class="small" id="qhead">'+esc(m.head)+'</div>'+lines+(m.failure?'<div class="small" id="qfail" style="opacity:.75">'+esc(m.failure)+'</div>':'')+'<button id="qdeliver">'+esc(m.deliver.label)+'</button><div class="small">'+esc(m.deliver.note)+'</div>';
 const b=box.querySelector('#qdeliver');if(b instanceof HTMLButtonElement){b.disabled=!m.files;b.onclick=()=>{const dl=document.getElementById('dl');if(dl instanceof HTMLElement)dl.click()}}
 return m;
}
Forge.modules.register('app9',{layer:'workflow',responsibility:'Pre-write static and runtime test gate plus reversible project checkpoints',exports:['gateCheck','buildGateSnapshot','staticErrs','cpMake','cpRevert']});
function probeErrText(beh){try{const T=window.ForgeToolRuntime;if(T&&typeof T.probeError==='function')return T.probeError(beh)}catch(e){}return 'behaviour: '+String((beh&&beh.reason)||'').slice(0,240)}
function probeOnlyErrs(errs){try{const T=window.ForgeToolRuntime;if(T&&typeof T.probeOnly==='function')return T.probeOnly(errs)}catch(e){}return Array.isArray(errs)&&errs.length>0&&errs.every(x=>typeof x==='string'&&x.indexOf('behaviour: ')===0)}
function gateSentence(beh,failed){try{const T=window.ForgeToolRuntime;if(beh&&beh.applies&&T&&typeof T.behaviourLine==='function')return T.behaviourLine(beh);if(T&&typeof T.gateLine==='function')return T.gateLine({errs:[],ran:gateRan})}catch(e){}return failed?'🧪 Gate: this change was written but it failed its test.':(gateRan==='runtime'?'🧪 Gate passed: the file ran on a temporary copy and reported no error. That is not a check that it does what you asked.':'🧪 Gate: syntax checked only. Nothing in this change could be run on a temporary copy, so nothing here says it works.')}
function finishGate(fs,msgs,res,beh,failed){try{drawQualityCard()}catch(e){}
 res.out=fs.map(f=>'```file:'+f.path+'\n'+f.content+'\n```').join('\n\n')+'\n\n'+res.out.replace(/```file:[^\n`]+\n[\s\S]*?\n```/g,'').trim();
 cpMake('before: '+((msgs[msgs.length-1].content||'').replace(/^\[MODE[^\]]*\]\s*/,'').slice(0,60)),files);
 const paths=fs.map(f=>f.path);
 if(failed){Forge.workflow.probeFailed={paths:paths,reason:String((beh&&beh.reason)||'').slice(0,200)};Forge.events.emit('gate:probe-failed',{files:paths,reason:Forge.workflow.probeFailed.reason})}
 else{Forge.workflow.probeFailed=null;Forge.events.emit('gate:passed',{files:paths,ran:gateRan,probe:(beh&&beh.state)||null})}
 add(failed?'sys err':'sys',gateSentence(beh,failed));
 return res}
async function gateProbe(candidateFiles){
 try{
  const T=window.ForgeToolRuntime;
  if(!T||typeof T.behaviourCheck!=='function')return null;
  const H=Forge.helper;
  if(!H||typeof H.connected!=='function'||!H.connected())return await T.behaviourCheck(candidateFiles,{helper:'absent'});
  let root='';let py;
  try{const i=await H.call('/info');root=(i&&i.roots&&i.roots[0])||''}catch(e){Forge.errors.record(e,'GATE_PROBE_INFO')}
  try{const t=await H.call('/toolchains');const tl=(t&&t.tools)||{};py=!!(tl.python||tl.python3)}catch(e){Forge.errors.record(e,'GATE_PROBE_TOOLCHAINS')}
  if(!root)return await T.behaviourCheck(candidateFiles,{helper:'absent'});
  const base=String(root).replace(/[\\/]+$/,'');
  return await T.behaviourCheck(candidateFiles,{helper:'connected',python:py,
   writeFile:async function(p,c){return await H.call('/fs/write',{path:base+'/'+p,content:c})},
   run:async function(argv,cwd){const r=await H.run(argv[0],argv.slice(1),base+'/'+cwd,120000,{fromContent:true});return{output:String((r&&(r.output||r.stdout))||''),exitCode:r&&Number.isInteger(r.exit)?r.exit:null,timedOut:false}},
   undo:async function(id){await H.call('/fs/undo',{undoId:id})}});
 }catch(e){return {state:'none',ran:false,applies:true,reason:'the behaviour check could not run: '+String((e&&e.message)||e).slice(0,120)}}
}

/* global sh */
