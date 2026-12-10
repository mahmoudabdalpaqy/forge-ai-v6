// app4: how-it-works panel, project memory, provider self-test, project export/import
let mem=Forge.storage.readText('forge.mem','');
Forge.v6write('memory','setMem',mem);
const _ctx=ctx;ctx=function(){return(mem.trim()?`\n\nProject memory (the user's standing decisions and rules for this project; always follow them):\n${mem.slice(0,4000)}`:'')+_ctx()};
async function testProv(e,out){const t0=Date.now();const ac=new AbortController();const to=setTimeout(()=>ac.abort(),20000);let got='';
 try{let m=e.model;if(e.kind==='openrouter'||e.kind==='gemini'||e.kind==='groq'){const ms=await models(e);m=ms[0]}
  await stream(Object.assign({},e,{model:m}),[{role:'system',content:'Reply with the single word OK.'},{role:'user',content:'ping'}],t=>{got+=t},ac.signal);
  out.textContent=sh('shell.set.testOk',{name:epName(e),model:m,secs:((Date.now()-t0)/1000).toFixed(1)},`✓ ${epName(e)} · ${m}: works (${((Date.now()-t0)/1000).toFixed(1)}s)`)}
 catch(x){out.textContent=`✗ ${epName(e)}: ${x.name==='AbortError'?sh('shell.set.timedOut',null,'timed out after 20s'):redactSecrets(String(x.message)).slice(0,160)}`}finally{clearTimeout(to)}}
// The how-it-works panel, drawn from the shell's table (shell.how.*) like every other word on the screen: the Arabic and the
// English are two columns of one table, so a language change redraws the panel instead of leaving it half in each. The Latin
// names inside the sentences (Forge, Gemini, Groq, OpenRouter, Architect, Build, Ollama, LM Studio) stay Latin on purpose.
(function(){
function howSh(k,v,f){try{return(window.Forge&&typeof Forge.shellStr==='function')?Forge.shellStr(k,v,f):f}catch(e){return f}}
function howEl(tag,text){const e=document.createElement(tag);e.textContent=text;return e}
function howBuild(){
 const card=$('#howcard'),body=$('#howbody');if(!card||!body)return;
 // One reader for the page (the strings module when it is loaded, which it is by the time this panel is built); the inline rule
 // stays for a page that has not loaded it. With a readable preference both give the same answer.
 const lang=(function(){
  try{const S=/** @type {any} */ (window).ForgeToolStrings;if(S&&typeof S.readLang==='function')return S.readLang({getItem:function(k){return LS.getItem(k)}})}catch(e){}
  try{return LS.getItem('forge.ui.lang')==='en'?'en':'ar'}catch(e){return 'ar'}
 })();
 const dir=lang==='ar'?'rtl':'ltr';
 card.setAttribute('dir',dir);body.textContent='';body.setAttribute('dir',dir);
 body.appendChild(howEl('h3',howSh('shell.how.heading',null,'How Forge works')));
 body.appendChild(howEl('p',howSh('shell.how.lead',null,'Forge is a page that runs in your browser alone, with no server and no cost. You write what you want and it sends the request to a free AI model (Gemini, Groq or OpenRouter) using your own key. Keys stay in this session only and are cleared when the page reloads.')));
 [['steps'],['quota'],['memory'],['limits']].forEach(function(pair){
  const k=pair[0],p=document.createElement('p');
  p.appendChild(howEl('b',howSh('shell.how.'+k+'.label',null,k+':')));
  p.appendChild(document.createTextNode(' '+howSh('shell.how.'+k+'.body',null,'')));
  body.appendChild(p);
 });
 // The OK button is drawn here too, because this function clears the card it sits in: a button created outside would be wiped
 // on the first redraw and the panel would lose its only way out.
 let ok=$('#howx');
 if(!ok){ok=document.createElement('button');ok.className='pri';ok.id='howx';ok.onclick=function(){const o=$('#how');if(o)o.style.display='none';try{LS.setItem('forge.seen','1')}catch(e){}}}
 ok.textContent=howSh('shell.how.ok',null,'OK');
 // In the flow, not sticky, and full width: the button is the only way out of this panel.
 ok.style.cssText='position:static;width:100%;margin-top:12px;flex:0 0 auto';
 card.appendChild(ok);
}
 const o=document.createElement('div');o.id='how';o.style.cssText='display:none;position:fixed;inset:0;background:#000c;z-index:9;overflow:auto;padding:16px';
 // The card is a column with its own scrolling body: the reading block scrolls inside the card and the button stays where a
 // person can reach it. Without this the content is taller than the panel at 380, the last paragraph runs under the button
 // (a global button rule makes it sticky) and part of the text is unreachable.
 o.innerHTML='<div id="howcard" style="max-width:640px;margin:auto;background:var(--p);padding:16px;border-radius:12px;max-height:calc(100vh - 32px);display:flex;flex-direction:column"><div id="howbody" style="overflow:auto;min-height:0;flex:1 1 auto"></div></div>';document.body.appendChild(o);
 howBuild();
 const b=document.createElement('button');b.textContent='?';b.title='How it works';b.setAttribute('data-i18n','shell.how.glyph');b.setAttribute('data-i18n-title','shell.how.title');b.onclick=()=>o.style.display='block';$('#newp').before(b);
 if(!LS.getItem('forge.seen'))o.style.display='block';
 // The panel is built once, so a language change has to draw it again: the same hook the shell and the Tools overlay use.
 const _paint4=Forge.shellPainted;Forge.shellPainted=function(l){try{_paint4&&_paint4(l)}catch(e){}try{howBuild()}catch(e){}};
})();
function buildProjectExport(){
 const cleanFiles={};for(const[p,c]of Object.entries(sanitizeFilesMap(files)))cleanFiles[p]=redactSecrets(c);
 return{files:cleanFiles,hist:sanitizeHistList(hist),mem:redactSecrets(mem)}}

Forge.ui.registerSettingsPanel('project-memory',30,box=>{
 const d=document.createElement('div');d.className='prov';
 d.innerHTML='<b>'+sh('shell.set.mem.title',null,'Project memory')+'</b> <span class="small">'+sh('shell.set.mem.hint',null,'(rules/decisions Forge must always follow; saved in this browser)')+'</span><textarea id="memt" dir="auto" rows="4" style="width:100%" placeholder="مثال: استخدم Python فقط. لا تستخدم مكتبات مدفوعة. الواجهة بالعربية."></textarea>'+
 '<div class="row" style="padding:4px 0"><button id="tall">'+sh('shell.set.mem.test',null,'Test my providers')+'</button><button id="expp">'+sh('shell.set.mem.export',null,'Export project')+'</button><button id="impp">'+sh('shell.set.mem.import',null,'Import project')+'</button></div><div id="tres" class="small" style="white-space:pre-wrap"></div>';
 box.appendChild(d);
 $('#memt').value=mem;$('#memt').onchange=e=>{mem=Forge.v6write('memory','setMem',e.target.value);Forge.storage.writeText('forge.mem',mem)};
 $('#tall').onclick=async()=>{const r=$('#tres');const L=cfg.eps.filter(ready);if(!L.length){r.textContent=sh('shell.set.mem.none',null,'No provider set up yet.');return}r.textContent='';
  for(const e of L){const s=document.createElement('div');s.textContent='… '+epName(e);r.appendChild(s);await testProv(e,s)}};
 $('#expp').onclick=()=>downloadBlob('forge-project.json',JSON.stringify(buildProjectExport(),null,1),'application/json');
 $('#impp').onclick=()=>{const i=document.createElement('input');i.type='file';i.accept='.json';i.onchange=async()=>{try{const raw=JSON.parse(await i.files[0].text());const j=sanitizeProjectImport(raw);if(!j)throw 0;if(!confirm(sh('shell.set.mem.replace',null,'Replace the current project with this file?')))return;hist=j.hist;mem=j.mem;Forge.v6write('memory','setMem',mem);Forge.storage.writeText('forge.mem',mem);snaps=[];Forge.v6write('editor','replaceFiles',j.files,'import');redraw();render();settings()}catch(err){Forge.errors.record(err,'PROJECT_IMPORT_ERROR');alert(sh('shell.set.mem.invalid',null,'Not a valid Forge project file'))}};i.click()}});

Forge.modules.register('app4',{layer:'feature',responsibility:'How-it-works panel, project memory, provider self-test, project export/import',exports:['buildProjectExport','testProv']});

/* global sh */
