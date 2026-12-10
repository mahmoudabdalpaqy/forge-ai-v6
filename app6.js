// app6: IndexedDB autosave (project + streaming partial of the active run) and free-only Gemini model list.
// Gemini free text models verified 2026-11-29 on aistudio.google.com/docs/pricing ("Free of charge" input/output).
// gemini-2.5-* are deprecated: from 2026-12-01 they reroute to billed models, so Forge never selects them.
const GEM_FREE=[/^gemini-3\.8-flash$/,/^gemini-3\.6-flash$/,/^gemini-3\.5-flash-lite$/,/^gemini-3\.1-flash-lite$/,/^gemini-3-flash-preview$/];
const GEM_DEFAULT=['gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash-lite','gemini-3.1-flash-lite'];
const _lm6=listModels;
listModels=async function(e){const l=await _lm6(e);if(e.kind!=='gemini')return l;
 const live=Array.isArray(l)?l.filter(n=>typeof n==='string'&&n):[];
 if(!live.length)return GEM_DEFAULT;
 // The provider's own list is the truth about what this key can use: the preferred free names come first in the order
 // we like them, then every other name the key lists, so a rename or a new model is a data change rather than a code
 // change. GEM_DEFAULT is only for the case where the list cannot be read at all.
 const preferred=GEM_FREE.map(r=>live.find(n=>r.test(n))).filter(Boolean);
 return preferred.concat(live.filter(n=>!preferred.includes(n)))};
const _pk6=pick;
pick=function(k,l){if(k==='gemini'){const list=Array.isArray(l)?l:[];const f=GEM_FREE.map(r=>list.find(n=>r.test(n))).find(Boolean);return f||list[0]||GEM_DEFAULT[0]}return _pk6(k,l)};
cfg.eps.forEach(e=>{if(e.kind==='gemini'){const bad=n=>n&&!GEM_FREE.some(r=>r.test(n));if(e.pool2&&e.pool2.some(bad)){e.pool2=null;e.pool2At=0}
 // A stored model name is left alone: the live list corrects a dead one when it arrives, and overwriting a name the
 // person chose (or one we have never heard of) at load time is how the picker would fight him. Only an empty slot is
 // filled here.
 if(!e.model&&hasApiKey(e)){e.model=GEM_DEFAULT[0]}}});
// ---- IndexedDB
const IDBN='forge-db';let _db=null;
function idb(){return _db||(_db=new Promise((ok,no)=>{try{const q=indexedDB.open(IDBN,1);q.onupgradeneeded=()=>q.result.createObjectStore('kv');q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)}catch(x){no(x)}}))}
async function idbPut(k,v){try{const d=await idb();await new Promise((ok,no)=>{const t=d.transaction('kv','readwrite');t.objectStore('kv').put(v,k);t.oncomplete=ok;t.onerror=()=>no(t.error)})}catch(err){Forge.errors.record(err,'IDB_PUT_ERROR',{key:k})}}
async function idbGet(k){try{const d=await idb();return await new Promise((ok,no)=>{const q=d.transaction('kv').objectStore('kv').get(k);q.onsuccess=()=>ok(q.result);q.onerror=()=>no(q.error)})}catch(err){Forge.errors.record(err,'IDB_GET_ERROR',{key:k});return undefined}}
let _t6=null;const _save6=save;
save=function(){_save6();clearTimeout(_t6);_t6=setTimeout(()=>idbPut('project',{files:sanitizeFilesMap(files),hist:sanitizeHistList(hist).slice(-60),mem:redactSecrets(LS.getItem('forge.mem')||''),at:Date.now()}),400)};
const _rs6=runSave;let _last6=0;
runSave=function(p){_rs6(p);const n=Date.now();if(n-_last6>800||(p&&p.state!=='working')){_last6=n;idbPut('run',run)}};
(async()=>{try{await (/** @type {any} */(window).ForgeRestoreGate||Promise.resolve())}catch(_){}const P=await idbGet('project');
 if(P&&P.files&&Object.keys(files).length===0&&Object.keys(P.files).length){const clean=sanitizeProjectImport(P);if(clean){files=clean.files;if(!hist.length&&clean.hist.length)hist=clean.hist;if(clean.mem&&!LS.getItem('forge.mem')){mem=clean.mem;try{Forge.v6write('memory','setMem',mem)}catch(e){Forge.errors.record(e,'RESTORE_V6WRITE_ERROR')}Forge.storage.writeText('forge.mem',mem)}save();redraw();render();add('sys','♻ Restored your project from the browser\'s IndexedDB backup ('+Object.keys(files).length+' files).')}}
 const R=await idbGet('run');const cur=runLoad();
 if(R&&R.text&&R.state!=='idle'&&(!cur||cur.state==='idle'||(R.at||0)>(cur.at||0)+1000)&&!busy){LS.setItem(RUNK,JSON.stringify(R));resumeBanner()}})();

Forge.storage.idbGet=idbGet;Forge.storage.idbPut=idbPut;
Forge.modules.register('app6',{layer:'storage',responsibility:'IndexedDB autosave/restore and free-tier Gemini model filtering',exports:['idbGet','idbPut']});
