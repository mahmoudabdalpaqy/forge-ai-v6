// app10: repo map for bigger projects (idea from Aider's repo map; own regex-based implementation, no parser library).
// Small projects are sent whole as before. Above 30,000 characters Forge sends a map of every file (symbols and signatures)
// plus the full text of the files most relevant to the current request, within a fixed budget.
const MAP_LIMIT=30000,MAP_BUDGET=24000;
function symbolsOf(p,c){const out=[];const add=s=>{s=s.trim().replace(/\s+/g,' ').slice(0,110);if(s&&!out.includes(s))out.push(s)};
 const lines=c.split('\n');
 if(/\.(js|jsx|ts|tsx|mjs)$/i.test(p)){for(const l of lines){let m;if(m=l.match(/^\s*(export\s+)?(default\s+)?(async\s+)?function\*?\s*([A-Za-z0-9_$]+)\s*\(([^)]*)/))add('function '+m[4]+'('+m[5]+')');else if(m=l.match(/^\s*(export\s+)?(abstract\s+)?class\s+([A-Za-z0-9_$]+)/))add('class '+m[3]);else if(m=l.match(/^\s*(export\s+)?(const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*(async\s*)?(\([^)]*\)|[A-Za-z0-9_$]+)\s*=>/))add('fn '+m[3]+m[5]);else if(m=l.match(/^\s*(export\s+)?(interface|type|enum)\s+([A-Za-z0-9_$]+)/))add(m[2]+' '+m[3])}}
 else if(/\.py$/i.test(p)){for(const l of lines){let m;if(m=l.match(/^(\s*)(async\s+)?def\s+([A-Za-z0-9_]+)\s*\(([^)]*)/))add((m[1]?'  ':'')+'def '+m[3]+'('+m[4]+')');else if(m=l.match(/^class\s+([A-Za-z0-9_]+)/))add('class '+m[1])}}
 else if(/\.(java|kt|cs|go|rs|php|cpp|c|h|hpp|swift)$/i.test(p)){for(const l of lines){let m;if(m=l.match(/^\s*(public|private|protected|internal|static|pub|fn|func|def|class|interface|struct|enum|impl|function)\b[^;{=]*[({]?/)){if(/\b(class|interface|struct|enum|impl|fn|func|function|def)\b|\(.*\)/.test(l))add(l)}}}
 else if(/\.html?$/i.test(p)){for(const m of c.matchAll(/<(script|link)[^>]*(src|href)="([^"]+)"/g))add(m[1]+' '+m[3]);for(const m of c.matchAll(/\sid="([^"]+)"/g))add('#'+m[1])}
 else if(/\.css$/i.test(p)){for(const l of lines){const m=l.match(/^([.#@][^{]+)\{/);if(m)add(m[1])}}
 else if(/\.json$/i.test(p)){try{const j=JSON.parse(c);add('keys: '+Object.keys(j).slice(0,12).join(', '))}catch{}}
 else if(/\.md$/i.test(p)){for(const l of lines)if(/^#{1,3}\s/.test(l))add(l)}
 return out.slice(0,40)}
function words(t){return(t.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu)||[])}
function relevance(p,c,syms,q){if(!q.size)return 0;let s=0;const pl=p.toLowerCase();const sl=syms.join(' ').toLowerCase();for(const w of q){if(pl.includes(w))s+=6;if(sl.includes(w))s+=3;if(c.length<60000&&c.toLowerCase().includes(w))s+=1}
 if(/(^|\/)(index\.html|main\.py|app\.(js|tsx?)|main\.(ts|tsx|js)|package\.json)$/i.test(p))s+=2;return s}
function repoMap(q){const ent=Object.entries(files);const info=ent.map(([p,c])=>{const sy=symbolsOf(p,c);return{p,c,sy,sc:relevance(p,c,sy,q)}}).sort((a,b)=>b.sc-a.sc||a.c.length-b.c.length);
 let map='';for(const f of info.slice().sort((a,b)=>a.p<b.p?-1:1)){map+=`${f.p} (${f.c.length} chars)\n`+f.sy.slice(0,14).map(x=>'  '+x).join('\n')+(f.sy.length?'\n':'')}
 if(map.length>9000)map=map.slice(0,9000)+'\n...(map truncated)\n';
 let used=0;const full=[],omit=[];for(const f of info){const piece=`\n--- ${f.p} ---\n${f.c}\n`;if(f.sc>0&&used+piece.length<=MAP_BUDGET){full.push(piece);used+=piece.length}else omit.push(f.p)}
 if(!full.length&&info.length){const f=info[0];const piece=`\n--- ${f.p} ---\n${f.c.slice(0,MAP_BUDGET)}\n`;full.push(piece);omit.splice(omit.indexOf(f.p),1)}
 return{map,full:full.join(''),omit}}
const _ctx10=ctx;
ctx=function(){const total=Object.values(files).reduce((a,c)=>a+c.length,0);if(total<=MAP_LIMIT)return _ctx10();
 const last=[...hist].reverse().find(m=>m.role==='user');const q=new Set(words(last?last.content:''));
 const r=repoMap(q);
 return `\n\nThis is a large project (${Object.keys(files).length} files, ${total} characters), so you get a REPO MAP of every file and the full text of only the most relevant files. Only edit files shown in full below, or create new files. If a change also needs a file that is only in the map, say which file in your answer so the user can include it. Never invent contents of files you cannot see.\n\nREPO MAP:\n${r.map}\n\nFiles shown in full:${r.full}\n${r.omit.length?'(Not shown in full: '+r.omit.slice(0,60).join(', ')+')':''}`};

Forge.ai.symbolsOf=symbolsOf;Forge.ai.repoMap=repoMap;
Forge.modules.register('app10',{layer:'ai-context',responsibility:'Symbol extraction and budget-aware repository map for large projects',exports:['symbolsOf','repoMap','relevance']});
