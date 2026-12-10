// The app8 ask wrapper exactly as it shipped before the D3 move, taken from git history (4b436f8:app8.js, lines 30-60),
// with _ask8 renamed to base so it can wrap a stub. Byte for byte otherwise.
const base=ask;
ask=async function(msgs,d,opt){
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 const total=Object.values(files).reduce((a,c)=>a+c.length,0);
 if(!main||(opt&&opt.list)||$('#mode').value!=='build'||!Object.keys(files).length||total<1500||LS.getItem('forge.split')==='off'||(typeof pendingCarry!=='undefined'&&pendingCarry))return base(msgs,d,opt);
 let first;try{first=(await chainList())[0]}catch(err){Forge.errors.record(err,'ARCH_CHAIN_ERROR')}
 const fmt=fmtFor(first&&first.m);
 d.textContent='🧭 Architect is planning the change…';
 const am=[{role:'system',content:ARCH_SYS+ctx()}].concat(msgs.slice(1));
 const pr=await base(am,d,opt);
 if(!pr.ok||!pr.out.trim())return pr.stopped?pr:base(msgs,d,opt);
 const plan=pr.out.trim().slice(0,2500);
 add('sys','🧭 Plan'+(pr.who?' ('+pr.who+')':'')+':\n'+plan);
 const em=msgs.slice();const li=em.length-1;
 em[li]={role:'user',content:em[li].content+'\n\nThe architect\'s plan (follow it):\n'+plan+(fmt==='diff'?'\n\n'+EDIT_FMT:'\n\nWrite the complete changed files in file:PATH blocks.')};
 d.textContent='✍ Editor is writing the change…';
 let r=await base(em,d,opt);if(!r.ok||fmt==='whole')return r;
 const edits=parseEdits(r.out);if(!edits.length)return r;
 let res=applyEdits(files,edits);let note='';
 if(res.failed.length){const bad=[...new Set(res.failed.map(x=>x.path))];
  add('sys err','⚠ '+res.failed.length+' edit(s) did not match ('+res.failed.map(x=>x.path+': '+x.why).join('; ').slice(0,200)+'). Asking for the whole file instead.');
  const fm=em.concat([{role:'assistant',content:r.out},{role:'user',content:'These edits could not be applied exactly: '+bad.join(', ')+'. Reply now with the COMPLETE current content of each of those files, with your intended changes applied, each in a file:PATH block. Nothing else.'}]);
  const r2=await base(fm,d,opt);
  if(r2.ok){const wf=parseFiles(r2.out);for(const f of wf){res.files[f.path]=f.content;if(!res.changed.includes(f.path))res.changed.push(f.path)}note=' (whole-file retry for '+bad.join(', ')+')'}}
 const prose=r.out.replace(/```edit:[^\n`]+\n[\s\S]*?\n```/g,'').replace(/\n{3,}/g,'\n\n').trim();
 const blocks=res.changed.map(p=>'```file:'+p+'\n'+res.files[p]+'\n```').join('\n\n');
 r.out=(prose?prose+'\n\n':'')+blocks;d.textContent=r.out;
 add('sys','✅ Applied '+edits.length+' edit(s) to '+res.changed.join(', ')+note);
 return r};
