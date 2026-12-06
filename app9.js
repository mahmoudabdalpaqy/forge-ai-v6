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
 return tmp}let gateRan='none';
async function gateCheck(fs,baseFiles=files,checkFn=runCheck){
 const candidateFiles=buildGateSnapshot(fs,baseFiles);
 const proposedMap={};for(const f of (fs||[])){if(f&&f.path&&!UNSAFE_KEYS.has(f.path))proposedMap[f.path]=candidateFiles[f.path]}
 const errs=staticErrs(proposedMap);
 if(errs.length){gateRan='none';return errs}
 let r=null;
 try{r=await checkFn(Object.assign({},candidateFiles))}
 catch(x){Forge.errors.record(x,'GATE_CHECK_ERROR');r=null}
 gateRan=Array.isArray(r)?'runtime':'none';return Array.isArray(r)?r:[]}
let heldPatch=null;
const _ask9=ask;
ask=async function(msgs,d,opt){
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 const r=await _ask9(msgs,d,opt);
 if(!main||(opt&&opt.list)||!r||!r.ok||r.stopped||$('#mode').value!=='build'||LS.getItem('forge.gate')==='off')return r;
 let fs=parseFiles(r.out);if(!fs.length)return r;
 let errs=await gateCheck(fs,files,runCheck);
 if(!errs.length){cpMake('before: '+((msgs[msgs.length-1].content||'').replace(/^\[MODE[^\]]*\]\s*/,'')),files);Forge.events.emit('gate:passed',{files:fs.map(f=>f.path),ran:gateRan});add('sys',(()=>{const o={errs:[],ran:gateRan};try{const T=window.ForgeToolRuntime;if(T&&typeof T.gateLine==='function')return T.gateLine(o)}catch(e){}return gateRan==='runtime'?'🧪 Gate passed: the file ran on a temporary copy and reported no error. That is not a check that it does what you asked.':'🧪 Gate: syntax checked only. Nothing in this change could be run on a temporary copy, so nothing here says it works.'})());return r}
 add('sys err',(()=>{const o={errs,ran:gateRan};try{const T=window.ForgeToolRuntime;if(T&&typeof T.gateLine==='function')return T.gateLine(o)}catch(e){}return gateRan==='runtime'?'🧪 Gate: the change fails on a temporary copy.':'🧪 Gate: the change has an error before anything was written.'})()+'\n'+errs.slice(0,4).join('\n').slice(0,400)+'\nAsking the model to fix it before anything is written.');
 const fm=msgs.concat([{role:'assistant',content:r.out},{role:'user',content:'Your change fails these checks:\n'+errs.slice(0,4).join('\n')+'\nFix the cause. Reply with the COMPLETE corrected files in file:PATH blocks, plus one line on what was wrong.'}]);
 const r2=await _ask9(fm,d,opt);
 if(r2&&r2.ok&&!r2.stopped){const f2=parseFiles(r2.out);if(f2.length){const m=new Map(fs.map(f=>[f.path,f]));f2.forEach(f=>m.set(f.path,f));fs=[...m.values()];errs=await gateCheck(fs,files,runCheck);
   if(!errs.length){r2.out=fs.map(f=>'```file:'+f.path+'\n'+f.content+'\n```').join('\n\n')+'\n\n'+r2.out.replace(/```file:[^\n`]+\n[\s\S]*?\n```/g,'').trim();cpMake('before: '+(msgs[msgs.length-1].content||'').slice(0,60),files);Forge.events.emit('gate:passed',{files:fs.map(f=>f.path),repaired:true});add('sys','🧪 Gate passed after one automatic fix.');return r2}}}
 heldPatch=fs.map(f=>({path:f.path,content:f.content}));Forge.state.heldPatch=heldPatch;
 const note=fs.map(f=>f.path).join(', ');
 Forge.events.emit('gate:held',{files:fs.map(f=>f.path),errors:errs.slice(0,4)});
 const hold=add('sys err','⛔ Not written: the change still fails ('+errs.slice(0,2).join(' | ').slice(0,200)+'). Your project is unchanged. Held files: '+note);
 const b=document.createElement('button');b.textContent='Apply anyway';b.onclick=()=>{if(!heldPatch)return;cpMake('before held patch',files);snaps.push(JSON.parse(JSON.stringify(files)));heldPatch.forEach(f=>{if(!UNSAFE_KEYS.has(f.path))files[f.path]=f.content});files=Forge.v6write('patches','setFiles',files,'held-patch');heldPatch=null;Forge.state.heldPatch=null;save();render();if(typeof showCode==='function')showCode();Forge.events.emit('gate:held-applied',{});b.disabled=true;b.textContent='Applied'};
 hold.appendChild(document.createElement('br'));hold.appendChild(b);
 r.out=r.out.replace(/```file:([^\n`]+)\n[\s\S]*?\n```/g,(_,p)=>'[held, not written: '+p.trim()+']');
 return r};

Forge.workflow.gateCheck=gateCheck;Forge.workflow.cpMake=cpMake;Forge.workflow.cpRevert=cpRevert;Forge.workflow.gateLastRan=()=>gateRan;
Forge.modules.register('app9',{layer:'workflow',responsibility:'Pre-write static and runtime test gate plus reversible project checkpoints',exports:['gateCheck','buildGateSnapshot','staticErrs','cpMake','cpRevert']});

/* global sh */
