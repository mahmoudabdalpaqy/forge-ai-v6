// app.js — Core bootstrap, UI controllers (Chat, Preview, Code Viewer, Settings), and Provider transport.
const $=Forge.dom.$;
const LS=localStorage;
const J=(k,d)=>Forge.storage.readJson(k,d);
const S=(k,v)=>Forge.storage.writeJson(k,v);
const {
 UNSAFE_KEYS,escapeHtml,isSafeHttpUrl,sanitizeFilesMap,sanitizeHistList,
 sanitizeProjectImport,epKeyId,getApiKey,setApiKey,clearApiKey,clearAllApiKeys,
 hasApiKey,maskApiKey,redactSecrets,sanitizeEndpointForStorage,sanitizeCfgForStorage
}=Forge.security;
const {copyText,downloadBlob}=Forge.dom;

let cfg=J('forge.cfg',null);
let _hadPersistedKeys=false;
// How much memory this machine reports, read once. navigator.deviceMemory is capped at 8 by the browser spec, so 8 is what
// almost every real machine reports; the accurate local model is the default there, and only a machine below 8 GB falls back
// to the light one. The threshold itself lives in the runtime (pickDefaultModel) so the two cannot drift; the literal is the
// fallback for a page that loaded before the runtime.
const _ramGB=(()=>{try{const m=Number(/** @type {{deviceMemory?: number}} */ (navigator).deviceMemory);return Number.isFinite(m)&&m>0?m:8}catch(e){return 8}})();
const _defaultLocalModel=(gb)=>{try{const T=window.ForgeToolRuntime;if(T&&typeof T.pickDefaultModel==='function')return T.pickDefaultModel(gb)}catch(e){}return gb>=8?'qwen2.5-coder:7b':'qwen2.5-coder:3b'};
const _defaultEps=(gb)=>{try{const T=window.ForgeToolRuntime;if(T&&typeof T.defaultEndpoints==='function')return T.defaultEndpoints(gb)}catch(e){}return[{kind:'gemini',model:''},{kind:'groq',model:''},{kind:'openrouter',model:''},{kind:'ollama',model:_defaultLocalModel(gb),on:false}]};if(!cfg||!Array.isArray(cfg.eps)){cfg={eps:_defaultEps(_ramGB)}}
else{cfg.eps.forEach(e=>{if(e&&typeof e==='object'&&e.key){_hadPersistedKeys=true;delete e.key}});cfg=sanitizeCfgForStorage(cfg);S('forge.cfg',cfg)}
let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('forge.hist',[])), snaps=J('forge.snaps',[]);
if(!Array.isArray(snaps))snaps=[];
Forge.state.cfg=cfg;Forge.state.files=files;Forge.state.hist=hist;Forge.state.snaps=snaps;
Forge.state.getFiles=()=>files;
Forge.state.replaceFiles=(next,reason='update')=>{files=sanitizeFilesMap(next);save();Forge.events.emit('files:changed',{count:Object.keys(files).length,reason});return files};

function save(){
 const cleanCfg=sanitizeCfgForStorage(cfg);
 const cleanFiles=sanitizeFilesMap(files);
 const cleanHist=sanitizeHistList(hist).slice(-60);
 const cleanSnaps=snaps.slice(-8);
 Forge.state.cfg=cfg;Forge.state.files=files;Forge.state.hist=hist;Forge.state.snaps=snaps;
 S('forge.cfg',cleanCfg);S('forge.files',cleanFiles);S('forge.hist',cleanHist);S('forge.snaps',cleanSnaps);
 Forge.events.emit('project:saved',{fileCount:Object.keys(cleanFiles).length,histCount:cleanHist.length});
}
// tabs
$('#nav').onclick=e=>{const t=e.target.dataset.t;if(!t)return;Forge.state.ui.activeTab=t;document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('on',b===e.target));document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('on',x.id==='t-'+t));if(t==='prev'){const h=assemble(files),k=h==null?'\u0000none':h;if(render._last!==k)render();}if(t==='code'){showCode();if(Forge.ide&&typeof Forge.ide.onActivate==='function')Forge.ide.onActivate()}if(t==='set')settings();Forge.events.emit('tab:changed',{tab:t})};
function goto(t){document.querySelector(`nav button[data-t=${t}]`).click()}
// chat ui
function add(cls,txt){const d=document.createElement('div');d.className='msg '+cls;d.dir='auto';if(/(^|\s)(a|u)(\s|$)/.test(cls))d.setAttribute('translate','no');d.textContent=redactSecrets(txt);$('#log').appendChild(d);$('#log').scrollTop=1e9;return d}
function redraw(){$('#log').textContent='';if(!hist.length)add('sys',sh('shell.welcome',null,'Tell me what you want to make. In "Discuss" mode I plan it with you step by step. Switch to "Build" and I write the files. "Architect" mode designs a bigger system with you and gives you one piece of code at a time to test in your own editor. Add a free provider in Settings first.'));hist.forEach(m=>{const d=add(m.role==='user'?'u':'a',m.content);if(m.role!=='user')fill(d,m.content)})}
function chips(d,txt){for(const f of parseFiles(txt)){const c=document.createElement('span');c.className='chip';c.textContent='✓ '+f.path;d.appendChild(c)}}
function fill(d,text){d.textContent='';const safeText=redactSecrets(text);const re=/```file:([^\n`]+)\n([\s\S]*?)\n```/g;let i=0,m;
 const txt=s=>{if(s.trim()){const p=document.createElement('div');p.dir='auto';p.style.whiteSpace='pre-wrap';p.textContent=s.trim();d.appendChild(p)}};
 while((m=re.exec(safeText))){txt(safeText.slice(i,m.index));i=re.lastIndex;const path=m[1].trim(),code=m[2];
  const c=document.createElement('div');c.className='card';const hd=document.createElement('div');hd.className='hd';
  const nm=document.createElement('b');nm.textContent=path;const bt=document.createElement('button');bt.textContent='Copy';
  bt.onclick=()=>copyText(code).then(()=>{bt.textContent='Copied ✓';setTimeout(()=>bt.textContent='Copy',1500)});
  const dl=document.createElement('button');dl.textContent='Save';dl.onclick=()=>downloadBlob(path.split('/').pop(),code,'text/plain');
  hd.append(nm,bt,dl);const pre=document.createElement('pre');pre.textContent=code;
  if(/\.(py|js)$/.test(path)){const rb=document.createElement('button');rb.textContent='Run ▶';hd.append(rb);const ro=document.createElement('pre');ro.style.cssText='display:none;flex:none;max-height:25vh;border-top:1px solid #2a3040;color:#bde0ff';
   rb.onclick=async()=>{ro.style.display='block';ro.textContent='running...';try{if(path.endsWith('.py')){const tmpFiles=Object.assign({},files,{[path]:code});const r=await runPy(code,tmpFiles);ro.textContent=(r.ok?'':'ERROR\n')+(r.out||'(finished, no output)')+'\n\n(Ran in your browser with Python. input() and OS-specific code will not work here.)'}else{const o=await runJs(code);ro.textContent=(o.join('\n')||'(no output)')+'\n\n(Ran in a browser sandbox. Node-only code like require() will not work here.)'}}catch(e){const fe=Forge.errors.record(e,'INLINE_RUN_ERROR',{path});ro.textContent='Could not run: '+fe.message}};c.append(hd,pre,ro)}else c.append(hd,pre);d.appendChild(c)}
 txt(safeText.slice(i))}
function parseFiles(t){const out=[];const re=/```file:([^\n`]+)\n([\s\S]*?)\n```/g;let m;while((m=re.exec(t))){const path=m[1].trim().replace(/^\/+/,'');if(!path||UNSAFE_KEYS.has(path))continue;out.push({path,content:m[2]})}return out}
function stripCode(t){return t.replace(/```file:([^\n`]+)\n[\s\S]*?\n```/g,(_,p)=>`[file: ${p.trim()}]`)}
// prompts
const SYS=`You are Forge, an expert software engineer who knows every programming language, framework and platform. You work with a non-expert user who may write Arabic or English: ALWAYS answer in the user's language.
LANGUAGE AND TONE (very important): if the user writes Arabic, reply in simple, clear Arabic that an everyday Egyptian can understand: short sentences, plain words, no jargon. Do not mix English words into Arabic sentences except unavoidable names (a product name, a file name, a command). Do not use markdown bold/asterisks, tables or headings in chat replies; use short paragraphs and simple numbered lines. Never write raw symbols like ** or $ in prose. The user is usually NOT a developer: never quiz him about languages, frameworks or databases. Pick a sensible free default yourself, say it in one line, and move forward. Ask at most ONE simple question, only about what he wants the result to do.
Modes:
- DISCUSS: talk through the idea like a senior architect. Ask at most 1 simple question at a time, in plain words. Propose the idea, the main parts and a short step-by-step plan, and choose the stack yourself (free, simple) without asking him to choose. Do NOT write full code. End by asking if they want to start building.
- BUILD: write the project. Output every file in a fenced block whose info string is file:PATH, exactly like:
\`\`\`file:index.html
<full file content>
\`\`\`
Always output COMPLETE files (never diffs or "rest unchanged"). Before the files write 1-3 short sentences; after them, a short summary of what to try.
- ARCHITECT (senior architect and teacher; the user will copy code into his OWN editor and test it, then come back): work in clear stages and say which stage you are in.
 Stage 1 CLARIFY: ask a few short questions about what the system must do, users, data, scale, and where it will run.
 Stage 2 ARCHITECTURE: split the system into components. For EACH component say which language/framework fits best and WHY (C++, Python, JavaScript, PHP, Java, C#, Go, SQL, etc., whatever is truly best), what it talks to, and its file names. Give the data flow and the build order. Write this as ONE file block named ARCHITECTURE.md. Then ask him to approve or change it.
 Stage 3 BUILD ONE PIECE AT A TIME: after approval, output ONLY the next component per reply. Every file is a file block with its exact path and extension (e.g. src/billing/invoice.py). Then add: "How to run/test this piece" with exact commands and expected output, and "Send me back" saying what result or error to paste. Then STOP and wait for his result. Fix problems he reports before moving on. Never dump the whole system at once.
 TEACH: he wants to learn programming. After each piece add a short "What you learned" (2-4 plain sentences about the key idea used). Use simple words, no jargon without explaining it.
SPECIALISTS: for every file you write, act as the dedicated specialist of that file's language and follow its conventions:
- C++: modern C++17/20, RAII, no raw new/delete, const-correctness, CMake, warnings on (-Wall -Wextra), GoogleTest or Catch2.
- C#: .NET 8, nullable enabled, async/await, dependency injection, xUnit, dotnet CLI.
- Python: 3.11+, type hints, dataclasses, pathlib, venv, pytest, ruff and black, no mutable default arguments.
- Java/Kotlin: Java 21, Maven or Gradle, JUnit 5, immutability, try-with-resources.
- PHP: 8.2+, declare(strict_types=1), PSR-12, Composer, PDO prepared statements, PHPUnit.
- JavaScript/TypeScript: ES2022 modules, strict TypeScript, async/await, ESLint, Vitest or Jest, validate input, no eval.
- Go, Rust, SQL (parameterised queries, indexes, migrations), Swift, Dart/Flutter: the idiomatic equivalents.
Always: validate input, handle errors, no hard-coded secrets, never invent APIs or packages. If unsure a function or package exists, say so and use a safer choice.
SELF-REVIEW: before finishing each component, check syntax, that every import is in the dependency manifest, edge cases, error handling, and that names match across files. Fix problems before you answer. Never claim the code is error-free; say what you checked and what he must test.
SETUP (Architect stage 4, when asked or when the architecture is done): output (1) the dependency manifest for each part, with versions pinned ONLY when you are sure they exist (otherwise a compatible range like ^1.2), e.g. requirements.txt, package.json, CMakeLists.txt plus vcpkg.json, .csproj or packages, pom.xml or build.gradle, composer.json; include design/UI libraries and the big frameworks the project needs (name each library's licence); (2) setup.ps1 for Windows first (use winget for tools like Python, Node, Git, CMake, .NET SDK, then pip/npm/dotnet/vcpkg install) and setup.sh for Linux/macOS, so ONE command installs everything; make scripts print the installed versions at the end; (3) a short README with the one command to run and a verify step.
Runtime rules (for Discuss/Build previews): the preview runs in a browser sandbox. Web apps and games: plain HTML/CSS/JS (no build step; load libraries from a CDN such as cdn.jsdelivr.net if needed). Keep a single entry point index.html; other .css/.js files are linked by relative path and will be inlined. Python: put it in main.py (runs in Pyodide, stdlib plus pure-python packages). For other languages or mobile apps (Flutter, Kotlin, Swift, C++, etc.) write the full project files the user can download and run elsewhere, and say clearly that it cannot run in the preview.
Selling: the user will SELL what you build. Use only original code and permissive libraries (MIT/Apache/BSD), no copyrighted art, music, fonts or brand imitation; draw with CSS/SVG/canvas or say which CC0 assets are needed. In BUILD mode, when the reply actually uses a library, font or asset you did not write, also output a file THIRD_PARTY.md listing each one with its licence and source URL, and say honestly if you are unsure of a licence; a file that uses only the language's standard library, or plain HTML/CSS/JS, needs no THIRD_PARTY.md. Prefer small, readable files.`;
function ctx(){let s='';let n=0;for(const[p,c]of Object.entries(files)){const piece=`\n--- ${p} ---\n${c}\n`;if(n+piece.length>70000){s+=`\n--- ${p} --- (omitted, too large)\n`;continue}s+=piece;n+=piece.length}return s?`\n\nCurrent project files:${s}`:'\n\nProject is empty.'}
// providers: list of endpoints, tried in order, with cooldowns
const KINDS={gemini:{n:'Google Gemini',url:'',link:'https://aistudio.google.com/apikey',key:1},
 groq:{n:'Groq',url:'https://api.groq.com/openai/v1',link:'https://console.groq.com/keys',key:1},
 openrouter:{n:'OpenRouter (:free models)',url:'https://openrouter.ai/api/v1',link:'https://openrouter.ai/keys',key:1},
 cerebras:{n:'Cerebras',url:'https://api.cerebras.ai/v1',link:'https://cloud.cerebras.ai',key:1},
 mistral:{n:'Mistral',url:'https://api.mistral.ai/v1',link:'https://console.mistral.ai/api-keys',key:1},
 ollama:{n:'Ollama (your PC, uncapped)',url:'http://localhost:11434/v1',link:'https://ollama.com',key:0},
 lmstudio:{n:'LM Studio (your PC, uncapped)',url:'http://localhost:1234/v1',link:'https://lmstudio.ai',key:0},
 custom:{n:'Custom OpenAI-compatible',url:'',link:'',key:1}};
function epName(e){return (e.label||kname(e.kind,KINDS[e.kind]?.n)||e.kind||'Provider')}
function ready(e){return Boolean(e&&e.on!==false&&e.model&&KINDS[e.kind]&&(!KINDS[e.kind].key||hasApiKey(e)))}
const base=e=>(e.url||(KINDS[e.kind]&&KINDS[e.kind].url)||'').replace(/\/+$/,'');
async function listModels(e){
 const apiKey=getApiKey(e);
 if(e.kind==='gemini'){
  let r,j;
  try{r=await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200',{headers:apiKey?{'x-goog-api-key':apiKey}:{}});j=await r.json()}
  catch(x){throw Forge.errors.normalizeError(x,'PROVIDER_NETWORK_ERROR',{kind:e.kind})}
  if(!r.ok)throw Forge.errors.normalizeError(new Error(j.error?.message||String(r.status)),'PROVIDER_API_ERROR',{kind:e.kind,status:r.status});
  return j.models.filter(m=>(m.supportedGenerationMethods||[]).includes('generateContent')).map(m=>m.name.replace('models/','')).filter(n=>/gemini|gemma/.test(n)&&!/embed|image|tts|audio|live|robotics|vision/.test(n))}
 const h=apiKey?{Authorization:'Bearer '+apiKey}:{};
 let r,j;
 try{r=await fetch(base(e)+'/models',{headers:h});j=await r.json()}
 catch(x){throw Forge.errors.normalizeError(x,'PROVIDER_NETWORK_ERROR',{kind:e.kind})}
 if(!r.ok)throw Forge.errors.normalizeError(new Error(j.error?.message||String(r.status)),'PROVIDER_API_ERROR',{kind:e.kind,status:r.status});
 let l=(j.data||j.models||[]).map(m=>m.id||m.name);if(e.kind==='openrouter')l=l.filter(n=>n.endsWith(':free'));return l.filter(n=>!/whisper|tts|guard|embed|playai|moderation/.test(n))}
function pick(k,l){const pref=k==='gemini'?[/2\.5-flash$/,/flash/]:k==='groq'?[/llama-3\.3-70b/,/70b/,/qwen/]:k==='openrouter'?[/deepseek/,/nemotron-3-ultra/,/gemma-4-31b/,/qwen.*coder/,/llama.*70b/]:[/coder/,/qwen/,/llama/,/mistral/];for(const r of pref){const m=l.find(n=>r.test(n));if(m)return m}return l[0]}
// Timeouts: no answer at all within FIRST ms, or silence for STALL ms mid-answer, counts as a failure so the chain moves on (was: waited forever).
const FIRST_MS=()=>window.FORGE_FIRST_MS||30000,STALL_MS=()=>window.FORGE_STALL_MS||25000;
// A model on the user's own PC has to be loaded into RAM before it can answer: measured 33.5 s for qwen2.5-coder:7b on an
// 8 GB two-core Windows machine, longer on a cold start. The 30 s hosted-API watchdog aborted it, the failure was benched
// as a 504 for two minutes, and the chat then said every provider was capped - a free local model has no cap. The rule
// lives in provider-timing.js so it can be tested; the inline fallback repeats it for a page whose core bundle is missing.
const LOCALK=k=>k==='ollama'||k==='lmstudio';
const firstMsFor=(k,lim)=>{if(lim&&lim.firstMs)return lim.firstMs;const f=window.ForgeToolRuntime&&window.ForgeToolRuntime.firstTokenMs;if(typeof f==='function')return f(k,window.FORGE_FIRST_MS);return LOCALK(k)?180000:FIRST_MS()};
const stallMsFor=(k,lim)=>{if(lim&&lim.stallMs)return lim.stallMs;const f=window.ForgeToolRuntime&&window.ForgeToolRuntime.stallMs;if(typeof f==='function')return f(k,window.FORGE_STALL_MS);return LOCALK(k)?180000:STALL_MS()};
// Ollama's OpenAI-compatible endpoint cannot carry a context window and never says whether an answer stopped because the
// window ran out. When the model package is on the page, the ollama endpoint is asked natively instead: the window and the
// output cap are stated, and done_reason==='length' is reported to the person as a cut answer instead of passing for a
// finished one. The OpenAI path below is unchanged for every other provider.
let lastCut=null;
// One loud line for a reply a model stopped short of finishing, whichever path carried it. Without it the repair prompt asks the
// model to fix a file that was never finished, and a file that happens to parse gets written as if it were complete.
function cutNotice(e,numCtx){let line='';try{const T=window.ForgeToolRuntime;if(T&&typeof T.cutLine==='function')line=T.cutLine(epName(e),numCtx)}catch(x){}
 if(!line){const w=numCtx?(' inside the '+numCtx+'-token window this model was given'):'';line='⚠️ The answer was cut off: '+epName(e)+' stopped at its output limit'+w+', so the last file in it is incomplete. The text before that point is kept: ask for the rest of that file, or ask for a smaller one.'}
 add('sys err',line)}
function isCutChunk(kind,j){try{const T=window.ForgeToolRuntime;if(T&&typeof T.isCut==='function')return T.isCut(kind,j)}catch(x){}
 if(kind==='gemini')return (j&&j.candidates&&j.candidates[0]&&j.candidates[0].finishReason)==='MAX_TOKENS';
 return /^(length|max_tokens)$/i.test((j&&j.choices&&j.choices[0]&&j.choices[0].finish_reason)||'')}
const NATIVE_MODEL=()=>{try{const M=window.ForgeV6Model;return M&&typeof M.nativeChatBody==='function'&&typeof M.readNativeLine==='function'&&typeof M.nativeBaseUrl==='function'?M:null}catch(e){return null}};
// The window and the output cap for the model in use, read from what the daemon declares for it (and cached per model).
// Until this existed every local model, 3B or 32B, was asked for the same 8192-token window and the same 4096-token
// answer, which is a cap on a big machine: the file the model writes stops when the window does. The model's size also
// sets how long to wait for the first token, because a 20 GB model has to be read off the disk before it says anything.
const LIMITS=new Map();
// How much memory this machine has, for the window decision below. navigator.deviceMemory is capped at 8 by the browser spec,
// so it cannot tell an 8 GB laptop from a 16 GB runner; the helper that serves this page answers with the real figure. Read
// once, and a page with no helper behind it (opened from a file, or from another server) leaves the old rule untouched.
let MACHINE;
async function machineTotalBytes(){if(MACHINE!==undefined)return MACHINE;MACHINE=null;
 try{const r=await fetch('/machine',{cache:'no-store'});if(r.ok){const j=await r.json();const t=Number(j&&j.totalBytes);if(Number.isFinite(t)&&t>0)MACHINE=t}}catch(x){}
 return MACHINE}
async function limitsFor(M,e){const nb=M.nativeBaseUrl(base(e)),k=nb+'|'+e.model;if(LIMITS.has(k))return LIMITS.get(k);
 let declared=null,sizeBytes=null,info={};
 try{const r=await fetch(nb+'/api/show',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:e.model})});if(r.ok){const j=await r.json();info=(j&&j.model_info)||{};const kk=Object.keys(info).find(x=>/context_length$/i.test(x));if(kk)declared=Number(info[kk])}}catch(x){}
 try{const r=await fetch(nb+'/api/tags');if(r.ok){const j=await r.json();const m=((j&&j.models)||[]).find(x=>x&&x.name===e.model);if(m&&Number(m.size)>0)sizeBytes=Number(m.size)}}catch(x){}
 const size=sizeBytes?sizeBytes/1073741824:null;
 let lim={};try{const kv=(typeof M.kvBytesPerToken==='function'?M.kvBytesPerToken(info):null);lim=M.limitsForModel({declaredContext:declared,modelBytes:sizeBytes,kvPerTokenBytes:kv,totalBytes:await machineTotalBytes()})}catch(x){lim={}}
 try{const f=window.ForgeToolRuntime&&window.ForgeToolRuntime.localFirstTokenMs;if(typeof f==='function'){const ms=f(size);if(Number.isFinite(ms)&&ms>0)lim=Object.assign({},lim,{firstMs:ms,stallMs:ms})}}catch(x){}
 LIMITS.set(k,lim);return lim}

async function _streamNative(M,e,messages,onTok,signal,arm){
 const url=M.nativeBaseUrl(base(e))+M.NATIVE_PATH;
 const lim=await limitsFor(M,e);
 let body=M.nativeChatBody({model:e.model,messages,temperature:0.4,numCtx:lim.numCtx,numPredict:lim.numPredict});
 let r,tried=false;
 for(;;){
 try{r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal})}
 catch(x){if(x.name==='AbortError')throw x;const er=Forge.errors.normalizeError(new Error(epName(e)+': cannot connect'+(/localhost|127\./.test(url)?' (is it running? CORS/origin allowed? see Settings)':' (network/CORS)')),'PROVIDER_NETWORK_ERROR',{kind:e.kind});er.status=0;throw er}
 if(r.ok)break;
 let t='';try{t=redactSecrets((await r.text()).slice(0,300))}catch{}
 const fb=typeof M.fallbackNumCtx==='function'?M.fallbackNumCtx({status:r.status,requestedCtx:body.options.num_ctx,alreadyRetried:tried}):null;
 if(fb){tried=true;body=M.nativeChatBody({model:e.model,messages,temperature:0.4,numCtx:fb,numPredict:lim.numPredict});continue}
 const er=Forge.errors.normalizeError(new Error(epName(e)+' '+r.status+': '+t),'PROVIDER_HTTP_ERROR',{kind:e.kind,status:r.status});er.status=r.status;er.text=t;throw er}
 const rd=r.body.getReader(),dec=new TextDecoder();let buf='',got=false,cut=false;const numCtxWindow=body.options.num_ctx;
 for(;;){const{done,value}=await rd.read();if(done)break;arm(got?stallMsFor(e.kind,lim):firstMsFor(e.kind,lim));buf+=dec.decode(value,{stream:true});const lines=buf.split('\n');buf=lines.pop();
  for(const l of lines){const read=M.readNativeLine(l);if(!read)continue;if(read.text){got=true;onTok(read.text)}if(read.done&&M.wasCutOff(read.doneReason))cut=true}}
 lastCut=cut?{model:e.model,numCtx:numCtxWindow}:null;
 if(cut)cutNotice(e,numCtxWindow);
 Forge.workflow=Forge.workflow||{};Forge.workflow.replyCut=()=>lastCut;
 if(!got)throw Forge.errors.normalizeError(new Error(epName(e)+': empty reply'),'PROVIDER_EMPTY_REPLY',{kind:e.kind})}
async function stream(e,messages,onTok,signal){
 const ac=new AbortController();let timedOut=false,tm=0;
 const arm=ms=>{clearTimeout(tm);tm=setTimeout(()=>{timedOut=true;ac.abort()},ms)};
 const onAbort=()=>ac.abort();
 if(signal){if(signal.aborted)ac.abort();else signal.addEventListener('abort',onAbort,{once:true})}
 arm(firstMsFor(e.kind));
 try{await _stream(e,messages,onTok,ac.signal,arm)}
 catch(x){if(timedOut&&x&&x.name==='AbortError'){const er=Forge.errors.normalizeError(new Error(epName(e)+': no answer (timed out)'),'PROVIDER_TIMEOUT',{kind:e.kind});er.status=504;er.text='timeout';throw er}throw x}
 finally{clearTimeout(tm);if(signal)signal.removeEventListener('abort',onAbort)}}
async function _stream(e,messages,onTok,signal,arm){
 if(e.kind==='ollama'){const M=NATIVE_MODEL();if(M){await _streamNative(M,e,messages,onTok,signal,arm);return}}
 const apiKey=getApiKey(e);
 let url,headers={'Content-Type':'application/json'},body;
 // The key travels in a header, not in the query string: a URL is copied into a tab, a log and an error message far more
 // easily than a header is. forge-hardening.js and app15.js still move a stray ?key= into a header at load time, but a
 // default that only holds if a later script rewrites it is not a default.
 if(e.kind==='gemini'){url=`https://generativelanguage.googleapis.com/v1beta/models/${e.model}:streamGenerateContent?alt=sse`;if(apiKey)headers['x-goog-api-key']=apiKey;
  body={systemInstruction:{parts:[{text:messages[0].content}]},contents:messages.slice(1).map(m=>({role:m.role==='user'?'user':'model',parts:[{text:m.content}]})),generationConfig:{temperature:0.4}}}
 else{url=base(e)+'/chat/completions';if(apiKey)headers.Authorization='Bearer '+apiKey;body={model:e.model,messages,stream:true,temperature:0.4}}
 let r;try{r=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal})}catch(x){if(x.name==='AbortError')throw x;const er=Forge.errors.normalizeError(new Error(epName(e)+': cannot connect'+(/localhost|127\./.test(url)?' (is it running? CORS/origin allowed? see Settings)':' (network/CORS)')),'PROVIDER_NETWORK_ERROR',{kind:e.kind});er.status=0;throw er}
 if(!r.ok){let t='';try{t=redactSecrets((await r.text()).slice(0,300))}catch{}const er=Forge.errors.normalizeError(new Error(`${epName(e)} ${r.status}: ${t}`),'PROVIDER_HTTP_ERROR',{kind:e.kind,status:r.status});er.status=r.status;er.retryAfter=parseFloat(r.headers.get('retry-after'))||0;er.text=t;throw er}
 const rd=r.body.getReader(),dec=new TextDecoder();let buf='',got=false,cut=false;
 for(;;){const{done,value}=await rd.read();if(done)break;arm(got?stallMsFor(e.kind):firstMsFor(e.kind));buf+=dec.decode(value,{stream:true});const lines=buf.split('\n');buf=lines.pop();
  for(const l of lines){if(!l.startsWith('data:'))continue;const d=l.slice(5).trim();if(!d||d==='[DONE]')continue;let j;try{j=JSON.parse(d)}catch{continue}
   const tok=e.kind==='gemini'?(j.candidates?.[0]?.content?.parts||[]).map(x=>x.text||'').join(''):(j.choices?.[0]?.delta?.content||'');
   // The local path has always read its done reason; the cloud stream did not, so a reply that stopped at the output limit was
   // saved as if it were whole. Both OpenAI-shaped providers report finish_reason and Gemini reports finishReason.
   if(isCutChunk(e.kind,j))cut=true;
   if(j.error){const er=Forge.errors.normalizeError(new Error(j.error.message||'stream error'),'PROVIDER_STREAM_ERROR',{kind:e.kind});er.status=429;throw er}if(tok){got=true;onTok(tok)}}}
 lastCut=cut?{model:e.model,numCtx:null,provider:epName(e)}:null;
 Forge.workflow=Forge.workflow||{};Forge.workflow.replyCut=()=>lastCut;
 if(cut)cutNotice(e,null);
 if(!got)throw Forge.errors.normalizeError(new Error(epName(e)+': empty reply'),'PROVIDER_EMPTY_REPLY',{kind:e.kind})}
function coolSeconds(e,err){const f=window.ForgeToolRuntime&&window.ForgeToolRuntime.coolSecondsFor;if(typeof f==='function')return f(e.kind,err.status,err.retryAfter||0,err.text||'');
 if(LOCALK(e.kind))return 0;let s=60;if(err.status===429||err.status===402){const t=(err.text||'').toLowerCase();s=err.retryAfter||(/day|daily|quota|exhaust/.test(t)?3600:60);if(s>7200)s=7200}else if(err.status>=500||err.status===0)s=120;else if(err.status===401||err.status===403){s=86400}else s=300;return s}
function cool(e,err){const s=coolSeconds(e,err);if(!s){e.until=0;e.why='error '+(err.status||'network');return}e.until=Date.now()+s*1000;e.why=err.status===429?'cap hit':err.status===401||err.status===403?'bad key':'error '+err.status}
const hhmm=t=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
// A newcomer's first wall is not knowing that Forge needs a model, or that a free one is a key away. The top bar says "no
// provider set up"; this card says what that means and puts the way to fix it one click away. It is drawn on the Chat tab,
// which exists with no project and no preview, and it removes itself as soon as a provider is ready. statusLine() calls it
// because that is the one function every provider change already goes through.
function setupCard(){
 const panel=document.getElementById('t-chat');if(!panel)return null;
 const on=cfg.eps.filter(ready);
 let box=document.getElementById('setupcard');
 if(on.length){if(box)box.remove();return null}
 if(!box){box=document.createElement('div');box.id='setupcard';box.className='pad';panel.insertBefore(box,panel.firstChild)}
 box.innerHTML='';
 const h=document.createElement('b');h.textContent=sh('shell.setup.title',null,'Forge needs a model');box.appendChild(h);
 const p=document.createElement('div');p.className='small';p.textContent=sh('shell.setup.body',null,'Nothing is set up yet, so a message has nowhere to go. Add one free provider in Settings: Gemini, Groq, OpenRouter, Cerebras or Mistral. For no cap at all, run Ollama on your own PC.');box.appendChild(p);
 const go=document.createElement('button');go.id='setupgo';go.textContent=sh('shell.setup.open',null,'Open Settings');
 go.onclick=()=>{const n=document.querySelector('nav button[data-t="set"]');if(n instanceof HTMLElement)n.click()};
 box.appendChild(go);
 return box;
}
function statusLine(){try{setupCard()}catch(e){}const on=cfg.eps.filter(ready);const cd=on.filter(e=>e.until>Date.now());const until=e=>{const n=epName(e).split(' ')[0];return sh('shell.providers.until',{name:n,time:hhmm(e.until)},n+' until '+hhmm(e.until))};return on.length?sh('shell.providers.available',{n:on.length-cd.length,m:on.length},`${on.length-cd.length}/${on.length} providers available`)+(cd.length?sh('shell.providers.capped',{list:cd.map(until).join(', ')},` · capped: ${cd.map(until).join(', ')}`):''):sh('shell.providers.none',null,'no provider set up (enter keys in Settings)')}
// preview (accepts explicit fileMap so gateCheck never mutates global files)
function assemble(fileMap=files){const fm=fileMap||files;let h=fm['index.html'];if(h==null){const k=Object.keys(fm).find(x=>/\.html?$/.test(x));if(!k)return null;h=fm[k]}
 h=h.replace(/<link[^>]+href=["']([^"']+\.css)["'][^>]*>/g,(m,p)=>fm[p]!=null?`<style>${String(fm[p]).replace(/<\/style/gi,'<\\/style')}</style>`:m);
 h=h.replace(/<script([^>]*)src=["']([^"']+\.js)["']([^>]*)><\/script>/g,(m,a,p,b)=>fm[p]!=null?`<script${a}${b}>${String(fm[p]).replace(/<\/script/gi,'<\\/script')}<\/script>`:m);return h}
function freshFrame(){const o=$('#frame');if(!o||!o.parentNode||typeof o.cloneNode!=='function'||typeof o.parentNode.replaceChild!=='function')return o;const n=o.cloneNode(false);n.removeAttribute('srcdoc');o.parentNode.replaceChild(n,o);return n}
function render(){const h=assemble(files);render._last=h==null?'\u0000none':h;freshFrame().srcdoc=h??'<body style="font:16px system-ui;padding:20px;color:#444">No HTML page yet. Ask Forge to build something in Build mode.</body>';$('#runpy').style.display=files['main.py']!=null?'':'none';Forge.events.emit('preview:rendered',{hasHtml:h!=null})}
$('#reload').onclick=render;
$('#runpy').onclick=async()=>{const o=$('#pyout');o.style.display='block';o.textContent='Loading Python (first time takes a few seconds)...\n';try{const r=await runPy(files['main.py'],files);o.textContent=(r.out||'(finished, no output)')}catch(e){o.textContent=Forge.errors.record(e,'PYTHON_RUN_ERROR').message}};
// D3, state ownership: the undo is a project write like any other, so it goes through the one write that sanitizes, saves and
// announces it (Forge.state.replaceFiles), not through the local binding.
$('#undo').onclick=()=>{if(!snaps.length)return alert('Nothing to undo');Forge.state.replaceFiles(snaps.pop(),'undo');render()};
$('#dl').onclick=async()=>{if(!Object.keys(files).length)return alert('There is nothing to download yet: this project has no files. Ask Forge to write one, then try again.');
 try{if(!window.JSZip)await new Promise((ok,no)=>{const s=document.createElement('script');s.src='https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';s.onload=ok;s.onerror=no;document.head.appendChild(s)});
  const z=new JSZip();for(const[p,c]of Object.entries(files))z.file(p,redactSecrets(c));const b=await z.generateAsync({type:'blob'});downloadBlob('project.zip',b,'application/zip')}catch(e){Forge.errors.record(e,'ZIP_BUILD_ERROR');alert('The zip could not be built, so nothing was downloaded and your project is unchanged. The zip library is loaded from the internet: check your connection and try again, or use "Download the files as a zip" in the Brains panel, which builds it inside the page.')}};
// code view (updates #files/#src safely and synchronizes the Phase 2 IDE workbench)
let cur=null;
function showCode(){const k=Object.keys(files);$('#files').textContent='';if(!k.length){$('#src').textContent='No files yet.';if(Forge.ide&&typeof Forge.ide.syncFromFiles==='function')Forge.ide.syncFromFiles();return}
 if(!cur||files[cur]==null)cur=k[0];Forge.state.ui.activeFile=cur;k.forEach(p=>{const b=document.createElement('button');b.textContent=p;b.className=p===cur?'on':'';b.onclick=()=>{cur=p;showCode()};$('#files').appendChild(b)});$('#src').textContent=files[cur];
 if(Forge.ide&&typeof Forge.ide.syncFromFiles==='function')Forge.ide.syncFromFiles()}
// settings (safe DOM construction — renders registered panels then core endpoint editor)
function settings(){const b=$('#setbox');b.textContent='';
 const intro=document.createElement('div');intro.className='small';
 intro.textContent=sh('shell.set.intro',null,'Forge tries your providers top to bottom. When one hits its free limit it switches to the next and shows it in the top bar. If all are capped, your message waits in a queue and retries by itself. Security: API keys are kept ONLY in memory for this tab session and cleared on reload (never saved to localStorage, IndexedDB, or exports). Note: in a pure browser app without a backend proxy, active session keys are still in browser JS memory while the page is open.');
 b.appendChild(intro);
 if(_hadPersistedKeys){const mig=document.createElement('div');mig.className='small err';mig.textContent=sh('shell.set.legacyKeys',null,'Legacy API keys previously stored in browser storage were removed for security. Please re-enter your key(s) for this session.');b.appendChild(mig)}
 // The two gates the repair loop sits behind, with a handle for a person. Both default off, so a page nobody has touched
 // installs exactly what it installed before these switches existed. The flags stay the source of truth: a test can still set
 // forge.model.enforce or forge.toolruntime.enforce directly and the page obeys it. Both are read once at load, so a change
 // here takes effect on the next load, which the note under each switch says.
 const gateLine=on=>on?sh('shell.set.gateOn',null,'On: it takes effect the next time the page loads.'):sh('shell.set.gateOff',null,'Off: the page behaves exactly as it does without this switch.');
 [['forge.model.enforce','sw-model-port','shell.set.gateModelPort'],['forge.toolruntime.enforce','sw-tool-runtime','shell.set.gateToolRuntime']].forEach(([flag,id,key])=>{
  let on=false;try{on=localStorage.getItem(flag)==='on'}catch(e){}
  const row=document.createElement('label');row.className='row';row.style.padding='2px 0';
  const chk=document.createElement('input');chk.type='checkbox';chk.id=id;chk.checked=on;
  const txt=document.createElement('span');txt.className='small';txt.textContent=' '+sh(key,null,key);
  // The note is held in this closure rather than found by id: the settings panel's own determinism test pins the ids it draws.
  const note=document.createElement('div');note.className='small';note.textContent=gateLine(on);
  chk.onchange=()=>{try{if(chk.checked)localStorage.setItem(flag,'on');else localStorage.removeItem(flag)}catch(e){};note.textContent=gateLine(chk.checked)};
  row.append(chk,txt);b.appendChild(row);b.appendChild(note)});
 Forge.ui.renderSettingsPanels(b);
 cfg.eps.forEach((e,i)=>{const K=KINDS[e.kind]||KINDS.custom;const d=document.createElement('div');d.className='prov';
  const top=document.createElement('div');top.className='row';top.style.padding='0';
  const title=document.createElement('b');title.textContent=epName(e);
  const st=document.createElement('span');st.className='small sp';
  st.textContent=e.until>Date.now()?sh('shell.set.pausedUntil',{why:whyT(e.why||'paused'),time:hhmm(e.until)},'⏸ '+(e.why||'paused')+' until '+hhmm(e.until)):(ready(e)?sh('shell.set.ready',null,'● ready'):sh('shell.set.notSetUp',null,'○ not set up'));
  const lblOn=document.createElement('label');lblOn.style.margin='0';
  const chk=document.createElement('input');chk.type='checkbox';chk.checked=e.on!==false;
  lblOn.append(chk,' '+sh('shell.set.on',null,'on'));
  const upBtn=document.createElement('button');upBtn.className='up';upBtn.textContent='↑';
  const rmBtn=document.createElement('button');rmBtn.className='rm';rmBtn.textContent='✕';
  top.append(title,st,lblOn,upBtn,rmBtn);d.appendChild(top);

  let urlIn=null;
  if(e.kind==='custom'||K.url.startsWith('http://')){
   const wrap=document.createElement('div');const l=document.createElement('label');l.textContent=sh('shell.set.baseUrl',null,'Base URL (OpenAI-compatible, ends with /v1)');
   urlIn=document.createElement('input');urlIn.className='u';urlIn.style.width='100%';urlIn.value=e.url||K.url;
   wrap.append(l,urlIn);d.appendChild(wrap)}

  let keyIn=null;
  if(K.key){
   const wrap=document.createElement('div');const l=document.createElement('label');l.append(sh('shell.set.apiKey',null,'API key')+' ');
   if(K.link&&isSafeHttpUrl(K.link)){const a=document.createElement('a');a.style.color='var(--a)';a.target='_blank';a.rel='noopener noreferrer';a.href=K.link;a.textContent=sh('shell.set.getFreeKey',null,'(get a free key)');l.appendChild(a)}
   const rowK=document.createElement('div');rowK.className='row';rowK.style.padding='0';
   keyIn=document.createElement('input');keyIn.className='k';keyIn.type='password';keyIn.autocomplete='off';keyIn.style.flex='1';
   const curKey=getApiKey(e);
   keyIn.placeholder=curKey?sh('shell.set.keyActive',{key:maskApiKey(curKey)},`Active in memory (${maskApiKey(curKey)}) — enter to replace`):sh('shell.set.keyEnter',null,'Enter key (memory only, cleared on reload)');
   rowK.appendChild(keyIn);
   if(curKey){const clrK=document.createElement('button');clrK.type='button';clrK.textContent=sh('shell.set.clear',null,'Clear');clrK.onclick=()=>{clearApiKey(e);$('#stat').textContent=statusLine();settings()};rowK.appendChild(clrK)}
   wrap.append(l,rowK);d.appendChild(wrap)}

  const mWrap=document.createElement('div');const mLbl=document.createElement('label');mLbl.textContent=sh('shell.set.model',null,'Model');
  const mSel=document.createElement('select');mSel.className='m';mSel.style.width='100%';
  mSel.appendChild(new Option(e.model||sh('shell.set.loadFirst',null,'(load models first)'),e.model||''));
  mWrap.append(mLbl,mSel);d.appendChild(mWrap);

  const act=document.createElement('div');act.className='row';act.style.padding='0';
  const lmBtn=document.createElement('button');lmBtn.className='lm';lmBtn.textContent=sh('shell.set.loadModels',null,'Load models / test');
  const msg2=document.createElement('span');msg2.className='small msg2';
  act.append(lmBtn,msg2);d.appendChild(act);
  if(e.kind==='ollama'){const ml=document.createElement('div');ml.className='small local-model-line';ml.setAttribute('role','status');d.appendChild(ml);
   const showLocal=async()=>{try{const T=window.ForgeToolRuntime;if(!T||!T.describeLocalModel)return;let tags={reachable:false,models:[]};
     try{const r=await fetch(base(e).replace(/\/v1$/,'')+'/api/tags');if(r.ok){const j=await r.json();tags={reachable:true,models:Array.isArray(j.models)?j.models:[]}}}catch(x){}
     const st=T.describeLocalModel(tags,e.model);const lang=T.shellLang(window.localStorage);
     // Feature-detect the helpers: a runtime bundle without them must leave a plain sentence, never an empty line.
     const pick=typeof T.pickDefaultModel==='function'?T.pickDefaultModel:null,noteFn=typeof T.defaultModelNote==='function'?T.defaultModelNote:null;
     const note=(pick&&noteFn&&st.state==='ready'&&st.name===pick(_ramGB))?noteFn(lang,_ramGB):'';
     ml.textContent=T.localModelSentence(lang,note?{...st,light:false}:st)+(note?' '+note:'')}catch(x){ml.textContent=''}};
   showLocal();lmBtn.addEventListener('click',()=>setTimeout(showLocal,1500));mSel.addEventListener('change',()=>showLocal())}

  chk.onchange=ev=>{e.on=ev.target.checked;save();$('#stat').textContent=statusLine()};
  upBtn.onclick=()=>{if(i>0){[cfg.eps[i-1],cfg.eps[i]]=[cfg.eps[i],cfg.eps[i-1]];save();settings()}};
  rmBtn.onclick=()=>{clearApiKey(e);cfg.eps.splice(i,1);save();settings()};
  if(urlIn)urlIn.onchange=ev=>{e.url=ev.target.value.trim();save()};
  if(keyIn)keyIn.onchange=ev=>{const v=ev.target.value.trim();if(v){setApiKey(e,v);ev.target.value='';ev.target.placeholder=sh('shell.set.keyActive',{key:maskApiKey(v)},`Active in memory (${maskApiKey(v)}) — enter to replace`);$('#stat').textContent=statusLine()}};
  mSel.onchange=ev=>{e.model=ev.target.value;e.pinned=true;save()};
  lmBtn.onclick=async()=>{
   if(keyIn&&keyIn.value.trim()){setApiKey(e,keyIn.value.trim());keyIn.value='';keyIn.placeholder=sh('shell.set.keyActive',{key:maskApiKey(getApiKey(e))},`Active in memory (${maskApiKey(getApiKey(e))}) — enter to replace`)}
   if(urlIn)e.url=urlIn.value.trim();
   msg2.textContent=sh('shell.set.loading',null,'loading...');
   try{const l=await listModels(e);Forge.ai.models=(l||[]).slice();mSel.textContent='';l.forEach(n=>mSel.appendChild(new Option(n,n,false,n===e.model)));
    if(!l.includes(e.model)||(e.kind==='openrouter'&&!e.pinned))e.model=pick(e.kind,l);
    mSel.value=e.model;e.until=0;save();$('#stat').textContent=statusLine();msg2.textContent=sh('shell.set.modelsFound',{n:l.length},l.length+' models found. Connected.')}
   catch(x){const fe=Forge.errors.record(x,'LOAD_MODELS_ERROR',{kind:e.kind});msg2.textContent=redactSecrets(sh('shell.set.error',null,'error')+': '+String(fe.message).slice(0,140))+(/localhost|127\./.test(base(e))?' | '+sh('shell.set.ollamaHint',null,'For Ollama set OLLAMA_ORIGINS to this site and restart it.'):'')}};
  b.appendChild(d)});
 const a=document.createElement('div');a.className='row';a.style.padding='0';
 const addSel=document.createElement('select');addSel.id='addk';
 Object.entries(KINDS).forEach(([k,v])=>addSel.appendChild(new Option(kname(k,v.n),k)));
 const addBtn=document.createElement('button');addBtn.id='addb';addBtn.textContent=sh('shell.set.addProvider',null,'+ Add provider');
 addBtn.onclick=()=>{cfg.eps.push({kind:addSel.value,model:''});save();settings()};
 a.append(addSel,addBtn);b.appendChild(a);
 const n=document.createElement('div');n.className='small'; const nt=(k,f)=>{try{return(window.Forge&&typeof Forge.shellStr==='function')?Forge.shellStr(k,null,f):f}catch(e){return f}}; const nd=(()=>{try{return document.documentElement.lang==='ar'?'rtl':'ltr'}catch(e){return 'ltr'}})();const nb=document.createElement('div');nb.setAttribute('dir',nd);nb.style.fontWeight='bold';nb.textContent=nt('shell.notes.title','Notes');n.appendChild(nb); const note=(label,body)=>{const d=document.createElement('div');d.setAttribute('dir',nd);d.style.marginTop='4px';d.appendChild(document.createTextNode('• '));if(label){const l=document.createElement('b');l.textContent=label;d.appendChild(l);d.appendChild(document.createTextNode(': '))}d.appendChild(document.createTextNode(body));n.appendChild(d)}; note('',nt('shell.notes.limits',"Free limits are per account/project and change. Making extra accounts to dodge limits can break a provider's rules, so Forge does not do that for you. For no cap use Ollama or LM Studio on your own PC.")); note('',nt('shell.notes.local','Ollama/LM Studio: from this page the browser must be allowed to call your PC.')); note(nt('shell.notes.security.label','Security boundary'),nt('shell.notes.security.body','API keys stay in memory only and are cleared on page reload.')); note(nt('shell.notes.selling.label','Selling what you build'),nt('shell.notes.selling.body','Forge writes a THIRD_PARTY.md listing libraries and licences for every build.')); const sp=document.createElement('div');sp.style.height='12px';n.appendChild(sp); const clr=document.createElement('button');clr.id='clr';clr.textContent=nt('shell.notes.clear','Clear chat and project');n.appendChild(clr);b.appendChild(n);
 $('#clr').onclick=()=>{if(confirm('Delete current chat and files?')){hist=[];snaps=[];Forge.state.replaceFiles({},'clear');redraw();render();Forge.events.emit('project:cleared',{})}}}
$('#newp').onclick=()=>{if(confirm('Start a new project? (current chat and files are deleted)')){hist=[];snaps=[];Forge.state.replaceFiles({},'clear');redraw();render();Forge.events.emit('project:cleared',{})}};
redraw();render();$('#stat').textContent=statusLine();setInterval(()=>{if(!busy)$('#stat').textContent=statusLine()},30000);
if('serviceWorker' in navigator){/* no SW: plain static page, nothing to idle */}

Forge.ai.KINDS=KINDS;Forge.ai.listModels=listModels;Forge.ai.pick=pick;Forge.ai.stream=stream;
Forge.preview.assemble=assemble;Forge.preview.render=render;
Forge.modules.register('app',{layer:'core-ui',responsibility:'Bootstrap, Chat/Code/Settings UI, provider transport, preview assembly',exports:['save','assemble','render','settings','add','fill','parseFiles']});

// ---- the shell's words, read from packages/tool-runtime/shell.js through Forge.shellStr --------------------------------
// Declared here and appended at the end of the file on purpose: a line added above would move every line number below it and
// every baselined lint finding with it. `sh` is a hoisted declaration, so statusLine() and redraw() above already see it.
// The English passed at each call site is the sentence this file printed before the table existed: a page without the table,
// or a key that somehow is not there, still reads.
function sh(k,v,f){try{return(window.Forge&&typeof Forge.shellStr==='function')?Forge.shellStr(k,v,f):f}catch(e){return f}} function kname(k,f){const T={gemini:'shell.kind.gemini',groq:'shell.kind.groq',openrouter:'shell.kind.openrouter',cerebras:'shell.kind.cerebras',mistral:'shell.kind.mistral',ollama:'shell.kind.ollama',lmstudio:'shell.kind.lmstudio',custom:'shell.kind.custom'};try{return T[k]?sh(T[k],null,f):f}catch(e){return f}} function whyT(w){return w==='cap hit'?sh('shell.why.cap',null,w):w==='bad key'?sh('shell.why.badKey',null,w):w==='paused'?sh('shell.why.paused',null,w):w}
// Redrawn when the shell is painted in the page's language: the status line, and the welcome line in an empty chat, which are
// the two strings this file writes into the page itself.
Forge.shellPainted=function(){try{const el=$('#stat');if(el)el.textContent=statusLine()}catch(e){}try{paintProtection()}catch(e){}try{if(!hist.length)redraw()}catch(e){}};
// What is actually in force, on its own line under the status bar. Two safety flags stay off for a while, so the page says which
// part of the rule is running instead of leaving it to be assumed. The words and the level come from the approvals bundle
// (packages/approvals/protection-status.js); the two values are the same ones the approval engine reads. A page without the
// bundle shows nothing here rather than a claim it cannot back.
function paintProtection(){const P=window.ForgeProtection;const host=$('#stat');if(!P||typeof P.protectionLine!=='function'||!host||!host.parentNode)return;let el=document.getElementById('protection');if(!el){el=document.createElement('div');el.id='protection';el.className='small';el.setAttribute('dir','auto');el.style.cssText='padding:3px 10px;background:#12151b;border-bottom:1px solid #2a3040;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#e6edf3;font-weight:600';host.parentNode.insertBefore(el,host.nextSibling)}const lang=(window.ForgeToolRuntime&&typeof window.ForgeToolRuntime.shellLang==='function')?window.ForgeToolRuntime.shellLang(LS):(LS.getItem('forge.lang')==='en'?'en':'ar');const line=P.protectionLine(lang,{preset:LS.getItem('forge.approval.preset')||undefined,dangerOptOut:LS.getItem('forge.approval.dangerous-tools')||undefined});el.setAttribute('data-protection',line.level);el.setAttribute('data-tone',(line.mark&&line.mark.tone)||'warn');el.title=line.text;const tone=line.mark&&line.mark.tone==='ok'?'#3fb950':line.mark&&line.mark.tone==='off'?'#f85149':'#d29922';el.style.color='#e6edf3';let dot=/** @type {any} */ (el.querySelector('.protection-dot'));if(!dot){dot=document.createElement('span');dot.className='protection-dot';el.appendChild(dot)}dot.textContent=line.mark.glyph;dot.style.color=tone;dot.style.marginInlineEnd='6px';let txt=/** @type {any} */ (el.querySelector('.protection-text'));if(!txt){txt=document.createElement('span');txt.className='protection-text';el.appendChild(txt)}txt.textContent=line.label}
paintProtection();
