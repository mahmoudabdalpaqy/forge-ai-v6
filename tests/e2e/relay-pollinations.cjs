// Localhost OpenAI-compatible relay to a free keyless public endpoint (Pollinations). Test harness only.
const http=require('http');
http.createServer(async(q,r)=>{r.setHeader('Access-Control-Allow-Origin','*');r.setHeader('Access-Control-Allow-Headers','*');r.setHeader('Access-Control-Allow-Methods','*');
 if(q.method==='OPTIONS'){r.writeHead(204);return r.end()}
 if(q.url.endsWith('/models')){r.setHeader('Content-Type','application/json');return r.end(JSON.stringify({data:[{id:'openai'}]}))}
 let b='';q.on('data',d=>b+=d);q.on('end',async()=>{try{const j=JSON.parse(b);const wantStream=!!j.stream;j.model='openai';delete j.stream;delete j.stream_options;
  const x=await fetch('https://text.pollinations.ai/openai',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(j)});
  const t=await x.text();if(wantStream&&x.ok){const c=(JSON.parse(t).choices[0].message.content)||'';r.writeHead(200,{'Content-Type':'text/event-stream'});r.write('data: '+JSON.stringify({choices:[{delta:{content:c}}]})+'\n\n');r.write('data: [DONE]\n\n');r.end()}else{r.writeHead(x.status,{'Content-Type':'application/json'});r.end(t)}}catch(e){r.writeHead(502);r.end(String(e))}})
}).listen(8181,'127.0.0.1');
