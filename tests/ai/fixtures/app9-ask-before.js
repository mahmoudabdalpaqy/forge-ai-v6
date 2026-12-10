// The app9 ask wrapper exactly as it shipped before the D3 move, taken from git history (4b436f8:app9.js), with the
// previous binding _ask9 renamed to base. Byte for byte otherwise.
const base=ask;
ask=async function(msgs,d,opt){
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 const r=await base(msgs,d,opt);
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
  for(const alt of alts){const r3=await base(msgs,d,{model:alt});const f3=(r3&&r3.ok&&!r3.stopped)?parseFiles(r3.out):[];
   if(f3.length){f2=f3;used=r3;add('sys','\u21aa\ufe0e '+alt+' wrote the files after '+mdl+' declined the task.');break}
   const ref3=(typeof T.refusalKind==='function')?T.refusalKind(String((r3&&r3.out)||'')):{refusal:false,objection:''};
   tried.push({model:alt,objection:ref3.objection||'it wrote no file'})}
  add('sys err',(typeof T.refusalTriedLine==='function')?T.refusalTriedLine(tried):'Refused: '+tried.map(x=>x.model).join(', ')+'.');
  if(!f2.length){add('sys err',(typeof T.refusalAllSentence==='function')?T.refusalAllSentence({tried}):'The model declined the task. Nothing was written.');return r}
  r.out=used.out;r.ok=true;fs=f2}

 let errs=await gateCheck(fs,files,runCheck);
 if(!errs.length){finishGate(fs,msgs,r,gateBeh,false);return r}
 add('sys err',gateHead(errs)+'\n'+errs.slice(0,4).join('\n').slice(0,400)+'\nAsking the model to fix it (up to 3 attempts) before anything is written.');
 const round=await gateFixRound(fs,msgs,r,errs,(m)=>base(m,d,opt));
 if(round.action!=='hold'){finishGate(round.fs,msgs,round.res,gateBeh,round.action==='write-failed');return round.res}
 fs=round.fs;errs=round.errs;
 // Nothing was written: V5 holds the patch and offers Apply anyway (unchanged behaviour for a real failure).
 heldPatch=fs.map(f=>({path:f.path,content:f.content}));Forge.state.heldPatch=heldPatch;
 const note=fs.map(f=>f.path).join(', ');
 Forge.events.emit('gate:held',{files:fs.map(f=>f.path),errors:errs.slice(0,4)});
 if(probeOnlyErrs(errs))Forge.workflow.probeFailed={paths:fs.map(f=>f.path),reason:String(errs[0]).replace(/^behaviour: /,'').slice(0,200)};
 const hold=add('sys err',finalSentence({beh:gateBeh,errs:errs,attempts:round.attempts})+'. Your project is unchanged. Held files: '+note);
 const b=document.createElement('button');b.textContent='Apply anyway';b.onclick=()=>{if(!heldPatch)return;cpMake('before held patch',files);snaps.push(JSON.parse(JSON.stringify(files)));heldPatch.forEach(f=>{if(!UNSAFE_KEYS.has(f.path))files[f.path]=f.content});files=Forge.v6write('patches','setFiles',files,'held-patch');heldPatch=null;Forge.state.heldPatch=null;save();render();if(typeof showCode==='function')showCode();Forge.events.emit('gate:held-applied',{});b.disabled=true;b.textContent='Applied'};
 hold.appendChild(document.createElement('br'));hold.appendChild(b);
 r.out=r.out.replace(/```file:([^\n`]+)\n[\s\S]*?\n```/g,(_,p)=>'[held, not written: '+p.trim()+']');
 return r};
