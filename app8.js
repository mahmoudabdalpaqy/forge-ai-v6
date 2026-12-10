// app8: architect/editor split with per-model edit formats (pattern from Aider's documented architect mode and edit formats; own implementation).
// Build mode on an existing project: 1) an architect model writes a short edit plan, 2) an editor model returns SEARCH/REPLACE edits (or whole files for small models),
// 3) edits are applied in memory with exact matching; anything that does not match is re-requested as a whole file. The rest of Forge still sees ordinary file blocks.
const ARCH_SYS=`You are the ARCHITECT in a two-step team. Read the project and the user's request, then write a SHORT numbered plan of the exact changes to make: which file, what to change, and why. No code blocks, no full files. If the request needs a new file, name it and say what it contains. Answer in the language the user writes in. Max 12 lines.`;
const EDIT_FMT=`EDIT FORMAT. For every EXISTING file you change, output a fenced block whose info string is edit:PATH containing one or more sections exactly like this:
<<<<<<< SEARCH
exact existing lines, copied character for character
=======
the new lines
>>>>>>> REPLACE
SEARCH must match the current file exactly and appear only once in it; include enough surrounding lines to be unique. For NEW files use a block with info string file:PATH and the complete content. Do not output unchanged files. After the blocks, add one or two lines saying what changed.`;
function parseEdits(t){const out=[];const re=/```edit:([^\n`]+)\n([\s\S]*?)\n```/g;let m;
 while((m=re.exec(t))){const path=m[1].trim().replace(/^\/+/,'');if(!path||UNSAFE_KEYS.has(path))continue;const body=m[2];const sre=/<<<<<<< SEARCH\n([\s\S]*?)\n?=======\n([\s\S]*?)\n?>>>>>>> REPLACE/g;let s;
  while((s=sre.exec(body)))out.push({path,search:s[1],replace:s[2]})}
 return out}
function applyOne(src,search,replace){
 if(search===''){return{ok:true,text:src+(src&&!src.endsWith('\n')?'\n':'')+replace}}
 let i=src.indexOf(search);
 if(i>=0){if(src.indexOf(search,i+1)>=0)return{ok:false,why:'matches more than once'};return{ok:true,text:src.slice(0,i)+replace+src.slice(i+search.length)}}
 // whitespace-tolerant fallback: compare lines with trailing spaces trimmed
 const sl=src.split('\n'),ql=search.split('\n');const n=ql.length,q=ql.map(x=>x.replace(/\s+$/,''));let hit=-1,cnt=0;
 for(let a=0;a+n<=sl.length;a++){let ok=true;for(let b=0;b<n;b++){if(sl[a+b].replace(/\s+$/,'')!==q[b]){ok=false;break}}if(ok){cnt++;hit=a}}
 if(cnt===1){sl.splice(hit,n,...replace.split('\n'));return{ok:true,text:sl.join('\n')}}
 return{ok:false,why:cnt>1?'matches more than once':'text not found'}}
function applyEdits(base,edits){const f=Object.assign({},base);const changed=new Set(),failed=[];
 for(const e of edits){if(UNSAFE_KEYS.has(e.path)){failed.push({path:e.path,why:'unsafe path'});continue}if(!(e.path in f)&&e.search!==''){failed.push({path:e.path,why:'file does not exist'});continue}
  const r=applyOne(f[e.path]||'',e.search,e.replace);if(r.ok){f[e.path]=r.text;changed.add(e.path)}else failed.push({path:e.path,why:r.why})}
 return{files:f,changed:[...changed],failed}}
function fmtFor(m){return /(^|[^0-9.])(0\.5|1|1\.5|2|3|4)b\b|flash-lite|nano|\bmini\b/i.test(m||'')?'whole':'diff'}
// D3, TD-01: the architect pass was a reassignment of the ask global; it is the named step "architect" now, the innermost one
// because this file loads first of the ask wrappers. It is also the first to bind, so it registers the base: what ask was when
// this file ran, which is the original in app3.
Forge.ai.pipeline.core('ask',ask);
Forge.ai.pipeline.use('ask','architect',async function(args,next){const msgs=args[0],d=args[1],opt=args[2];
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 const total=Object.values(files).reduce((a,c)=>a+c.length,0);
 if(!main||(opt&&opt.list)||$('#mode').value!=='build'||!Object.keys(files).length||total<1500||LS.getItem('forge.split')==='off'||(typeof pendingCarry!=='undefined'&&pendingCarry))return next(args);
 let first;try{first=(await chainList())[0]}catch(err){Forge.errors.record(err,'ARCH_CHAIN_ERROR')}
 const fmt=fmtFor(first&&first.m);
 d.textContent='🧭 Architect is planning the change…';
 const am=[{role:'system',content:ARCH_SYS+ctx()}].concat(msgs.slice(1));
 const pr=await next([am,d,opt]);
 if(!pr.ok||!pr.out.trim())return pr.stopped?pr:next(args);
 const plan=pr.out.trim().slice(0,2500);
 add('sys','🧭 Plan'+(pr.who?' ('+pr.who+')':'')+':\n'+plan);
 const em=msgs.slice();const li=em.length-1;
 em[li]={role:'user',content:em[li].content+'\n\nThe architect\'s plan (follow it):\n'+plan+(fmt==='diff'?'\n\n'+EDIT_FMT:'\n\nWrite the complete changed files in file:PATH blocks.')};
 d.textContent='✍ Editor is writing the change…';
 let r=await next([em,d,opt]);if(!r.ok||fmt==='whole')return r;
 const edits=parseEdits(r.out);if(!edits.length)return r;
 let res=applyEdits(files,edits);let note='';
 if(res.failed.length){const bad=[...new Set(res.failed.map(x=>x.path))];
  add('sys err','⚠ '+res.failed.length+' edit(s) did not match ('+res.failed.map(x=>x.path+': '+x.why).join('; ').slice(0,200)+'). Asking for the whole file instead.');
  const fm=em.concat([{role:'assistant',content:r.out},{role:'user',content:'These edits could not be applied exactly: '+bad.join(', ')+'. Reply now with the COMPLETE current content of each of those files, with your intended changes applied, each in a file:PATH block. Nothing else.'}]);
  const r2=await next([fm,d,opt]);
  if(r2.ok){const wf=parseFiles(r2.out);for(const f of wf){res.files[f.path]=f.content;if(!res.changed.includes(f.path))res.changed.push(f.path)}note=' (whole-file retry for '+bad.join(', ')+')'}}
 const prose=r.out.replace(/```edit:[^\n`]+\n[\s\S]*?\n```/g,'').replace(/\n{3,}/g,'\n\n').trim();
 const blocks=res.changed.map(p=>'```file:'+p+'\n'+res.files[p]+'\n```').join('\n\n');
 r.out=(prose?prose+'\n\n':'')+blocks;d.textContent=r.out;
 add('sys','✅ Applied '+edits.length+' edit(s) to '+res.changed.join(', ')+note);
 return r});
ask=Forge.ai.bind('ask');

Forge.workflow.parseEdits=parseEdits;Forge.workflow.applyEdits=applyEdits;
Forge.modules.register('app8',{layer:'ai-orchestration',responsibility:'Architect/editor split workflow and SEARCH/REPLACE diff patching',exports:['parseEdits','applyEdits','applyOne','fmtFor']});
