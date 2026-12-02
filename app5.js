// app5: explicit run state + resumable sessions. Additive: wraps send() and ask(), nothing else changes.
const RUNK='forge.run';let run=null,pendingCarry='',tick=null;
function runLoad(){return Forge.storage.readJson(RUNK,null)}
function runSave(p){const clean=p?Object.assign({},p):{};if(typeof clean.err==='string')clean.err=redactSecrets(clean.err);if(typeof clean.partial==='string')clean.partial=redactSecrets(clean.partial);if(typeof clean.text==='string')clean.text=redactSecrets(clean.text);run=Object.assign(run||{},clean,{at:Date.now()});Forge.state.run=run;Forge.storage.writeJson(RUNK,run);Forge.events.emit('run:changed',run);runLight()}
function runLight(){const s=run?run.state:'idle';const ic={working:sh('shell.run.working',null,'🟡 working'),blocked:sh('shell.run.blocked',null,'🟠 blocked (waiting for a provider)'),idle:sh('shell.run.idle',null,'🟢 idle'),interrupted:sh('shell.run.interrupted',null,'🔴 interrupted')}[s]||s;
 let b=$('#runst');if(!b){b=document.createElement('span');b.id='runst';b.className='small';b.style.cssText='margin-left:8px;opacity:.8';$('#stat').after(b);b.style.cssText='display:block;padding:2px 10px;background:#12151b'}b.textContent=sh('shell.run',{state:ic},'Run: '+ic)+(run&&run.state==='working'&&run.step?' · '+run.step:'')}
const _ask5=ask;
ask=async function(msgs,d,opt){let m=msgs,carry='';
 if(pendingCarry&&!(opt&&opt.list)){carry=pendingCarry;pendingCarry='';m=msgs.concat([{role:'assistant',content:carry},{role:'user',content:CONT}])}
 clearInterval(tick);tick=setInterval(()=>{const t=d.textContent||'';const blocked=/^All providers\/models are capped/.test(t);
  runSave({state:blocked?'blocked':'working',partial:blocked?(run&&run.partial)||'':t.startsWith('…')?(run&&run.partial)||'':t,step:($('#stat').textContent||'').slice(0,60)})},1000);
 try{const r=await _ask5(m,d,opt);if(carry&&r){r.out=r.out.startsWith(carry)?r.out:carry+r.out}return r}finally{clearInterval(tick)}};
const _send5=send;
send=async function(auto){if(busy)return _send5(auto);const text=$('#inp').value.trim();if(!text)return _send5(auto);
 runSave({state:'working',text,mode:$('#mode').value,partial:'',startedAt:Date.now(),step:'starting'});
 try{await _send5(auto);runSave({state:'idle',partial:'',step:''})}
 catch(x){runSave({state:'interrupted',err:redactSecrets(String(x&&x.message||x)).slice(0,120)});throw x}};
function resumeBanner(){const r=runLoad();run=r;Forge.state.run=run;if(!r||r.state==='idle'||!r.text){runLight();return}
 runSave({state:'interrupted'});
 const d=add('sys err','⏸ The page was closed or reloaded while this request was running ('+new Date(r.startedAt||r.at).toLocaleTimeString()+'): "'+r.text.slice(0,80)+'"'+(r.partial?' — '+r.partial.length+' characters of its answer were saved.':'')+'\nتوقف الطلب لأن الصفحة أُغلقت أو أُعيد تحميلها. اضغط "Continue this request" ليكمل من حيث توقف، أو "Discard" لتجاهله.');
 const b=document.createElement('button');b.className='pri';b.textContent='Continue this request';b.onclick=()=>{b.disabled=true;
  if(hist.length&&hist[hist.length-1].role==='user'&&hist[hist.length-1].content===r.text)hist.pop();
  $('#mode').value=r.mode||$('#mode').value;$('#inp').value=r.text;pendingCarry=r.partial||'';send()};
 const x=document.createElement('button');x.textContent='Discard';x.onclick=()=>{runSave({state:'idle',partial:'',text:''});d.remove()};
 d.appendChild(document.createElement('br'));d.appendChild(b);d.appendChild(x)}
addEventListener('pagehide',()=>{if(run&&(run.state==='working'||run.state==='blocked'))runSave({state:'interrupted'})});
resumeBanner();

Forge.modules.register('app5',{layer:'workflow',responsibility:'Explicit run state persistence and interrupted session resume',exports:['runLoad','runSave','resumeBanner']});

// The run light is one of the shell's strings, so it is redrawn when the shell is painted in the page's language. Appended here,
// and `sh` is declared in app.js: a line added above would move every line number below it and the lint baseline with it.
const _paint5=Forge.shellPainted;Forge.shellPainted=function(l){try{_paint5&&_paint5(l)}catch(e){}try{runLight()}catch(e){}};
/* global sh */
