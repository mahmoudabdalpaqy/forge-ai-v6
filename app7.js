// app7: step queue with idempotency keys. Steps run one by one; finished steps are never redone; the queue survives stops (browser storage, exportable as JSON for a repo worker).
const QK='forge.queue';
let Q=(()=>{const v=Forge.storage.readJson(QK,null);return v&&Array.isArray(v.steps)?v:{steps:[]}})();
Forge.v6write('queue','setQueue',Q);
function qkey(t){let h=5381;for(const c of t.trim().toLowerCase())h=((h<<5)+h+c.charCodeAt(0))>>>0;return 'k'+h.toString(36)}
function qsave(){Forge.storage.writeJson(QK,Q);if(typeof idbPut==='function')idbPut('queue',Q);Forge.events.emit('queue:changed',{total:Q.steps.length,done:Q.steps.filter(s=>s.state==='done').length});qdraw()}
function qadd(texts){let n=0;for(const t of texts){const x=t.trim();if(!x)continue;const k=qkey(x);if(Q.steps.some(s=>s.key===k))continue;Q.steps.push({key:k,text:x,state:'pending',tries:0,at:0});n++}qsave();return n}
function qnext(){return Q.steps.find(s=>s.state==='pending'||s.state==='failed'&&s.tries<3||s.state==='running')}
let qrun=false;
async function qgo(){if(qrun)return;qrun=true;qdraw();
 try{let s;while((s=qnext())&&qrun){s.state='running';s.tries++;s.at=Date.now();qsave();
   $('#inp').value=s.text;$('#mode').value='build';
   const before=hist.length;await send(true);
   const last=hist[hist.length-1];const ok=hist.length>before&&last&&last.role==='assistant'&&last.content.length>20;
   if(ok){s.state='done';s.result=redactSecrets(last.content||'').slice(0,200);qsave()}
   else{if(run&&run.state==='blocked'||/capped/.test($('#stat').textContent)){s.state='pending';s.tries--;qsave();add('sys err','⏸ Queue paused: providers are capped. Press Run queue again later; finished steps will not be redone.');break}
    s.state=s.tries>=3?'failed':'pending';qsave();if(s.state==='failed')continue;break}}}
 finally{qrun=false;qdraw()}}
function qdraw(){const b=$('#qbox');if(!b)return;const d=Q.steps.filter(s=>s.state==='done').length;
 b.querySelector('.qs').textContent=sh('shell.set.q.count',{d:d,n:Q.steps.length},`Queue: ${d}/${Q.steps.length} done`)+(qrun?' · '+sh('shell.set.q.running',null,'running…'):'');
 const list=b.querySelector('.ql');list.textContent='';Q.steps.forEach(s=>{const e=document.createElement('div');e.className='small';e.textContent={done:'✅',pending:'⏳',running:'▶',failed:'❌'}[s.state]+' '+s.text.slice(0,70);list.appendChild(e)})}

Forge.ui.registerSettingsPanel('step-queue',20,box=>{
 const d=document.createElement('div');d.className='prov';d.id='qbox';
 d.innerHTML='<b>'+sh('shell.set.q.title',null,'Step queue')+'</b> <span class="small qs"></span><div class="small">'+sh('shell.set.q.hint',null,'One step per line. Each step runs once; if a run stops, Run queue continues with the next unfinished step.')+'</div><textarea id="qin" dir="auto" rows="3" style="width:100%" placeholder="'+sh('shell.set.q.ph',null,'Step 1: ...\nStep 2: ...')+'"></textarea><div class="row" style="padding:4px 0"><button id="qadd">'+sh('shell.set.q.add',null,'Add steps')+'</button><button id="qrun" class="pri">'+sh('shell.set.q.run',null,'Run queue')+'</button><button id="qstop">'+sh('shell.set.q.stop',null,'Stop')+'</button><button id="qexp">'+sh('shell.set.q.export',null,'Export queue')+'</button><button id="qclr">'+sh('shell.set.q.clear',null,'Clear done')+'</button></div><div class="ql"></div>';
 box.appendChild(d);
 $('#qadd').onclick=()=>{qadd($('#qin').value.split('\n'));$('#qin').value=''};
 $('#qrun').onclick=()=>{goto('chat');qgo()};$('#qstop').onclick=()=>{qrun=false;ctl&&ctl.abort()};
 $('#qclr').onclick=()=>{Q.steps=Q.steps.filter(s=>s.state!=='done');qsave()};
 $('#qexp').onclick=()=>downloadBlob('forge-queue.json',JSON.stringify(Q,null,1),'application/json');
 qdraw();
});
// a step that was running when the page closed goes back to pending (its key stays, so nothing is duplicated)
Q.steps.forEach(s=>{if(s.state==='running')s.state='pending'});

Forge.workflow.qadd=qadd;Forge.workflow.qgo=qgo;
Forge.modules.register('app7',{layer:'workflow',responsibility:'Idempotent step queue, persistence, and execution panel',exports:['qadd','qgo','qdraw','qkey','qnext']});

/* global sh */
