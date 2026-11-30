// Fake OpenAI-compatible model server for the optional browser tests. Usage: node mock-model.cjs (listens on 127.0.0.1:8181)
const http=require('http');const F='```';
http.createServer((q,r)=>{r.setHeader('Access-Control-Allow-Origin','*');r.setHeader('Access-Control-Allow-Headers','*');r.setHeader('Access-Control-Allow-Methods','*');if(q.method==='OPTIONS'){r.writeHead(204);return r.end()}let b='';q.on('data',d=>b+=d);q.on('end',()=>{
 if(q.url.includes('/models')){r.writeHead(200,{'content-type':'application/json'});return r.end(JSON.stringify({data:[{id:'openai'}]}))}
 let j={};try{j=JSON.parse(b)}catch{}
 const last=(j.messages||[]).slice(-1)[0]||{};const c=String(last.content||'');
 const mode=(c.match(/\[MODE: (\w+)/)||[])[1];let out;
 if(/TOOLRESULTS|TOOL RESULTS/.test(c)) out='TOOLDONE: '+c.slice(c.indexOf('TOOL RESULTS')).replace(/\s+/g,' ').slice(0,300);
 else if(/TOOLTEST2/.test(c)) out='Running it.\n'+F+'forge-tool\n{"tool":"node.run","args":{"file":"hello.js"}}\n'+F;
 else if(/TOOLTEST/.test(c)) out='Let me look.\n'+F+'forge-tool\n{"tool":"fs.list","args":{}}\n'+F;
 else if(/EVIL PATH/.test(c)) out='Files.\n'+F+'file:../../evil.sh\nrm -rf x\nmore\n'+F+'\n'+F+'file:app/ok.py\nprint("ok")\nprint("fine")\n'+F;
 else if(/start writing|ابدأ اكتب/.test(c)) out='OK, writing the files.\n'+F+'file:server.py\nimport socket\nprint("server")\nprint("listening")\n'+F+'\n'+F+'file:client.py\nimport socket\nprint("client")\nprint("connecting")\nprint("more lines that were cut';
 else if(mode==='BUILD') out='Here is the code.\n'+F+'python\nimport socket\nprint("hello")\nprint("world")\n'+F+'\nRun it with python.';
 else out='Plan: 1) a server 2) a client 3) a config. I chose Python and WireGuard config files. Do you want to start building?';
 if(j.stream){r.writeHead(200,{'content-type':'text/event-stream'});const parts=out.match(/[\s\S]{1,40}/g);for(const p of parts)r.write('data: '+JSON.stringify({choices:[{delta:{content:p}}]})+'\n\n');r.write('data: [DONE]\n\n');r.end()}
 else{r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({choices:[{message:{content:out},finish_reason:'stop'}]}))}
})}).listen(8181,'127.0.0.1');
