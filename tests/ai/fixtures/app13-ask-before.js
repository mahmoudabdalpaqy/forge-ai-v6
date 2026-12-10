// The app13 ask wrapper exactly as it shipped before the D3 move, taken from git history (4b436f8:app13.js, lines 12-22).
// It is a fixture rather than a string in the test so the equivalence claim is against the code that ran, byte for byte.
const base=ask;
ask=async function(msgs,d,opt){
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 const last=main?msgs[msgs.length-1].content.replace(/^\[MODE[^\]]*\]\s*/,''):'';
 if(!main||(opt&&opt.list)||$('#mode').value!=='spec'||!/^\s*\/review\b/i.test(last))return base(msgs,d,opt);
 const docs=['RULES.md','spec.md','plan.md','tasks.md'].filter(f=>files[f]).map(f=>`--- ${f} ---\n${files[f]}`).join('\n\n');
 if(!files['spec.md']){d.textContent='No spec.md yet. Write the spec first in Spec mode, then use /review.';return{out:'No spec.md yet. Write the spec first, then use /review.',ok:true,stopped:false}}
 add('sys','🐟 Goldfish review: a reviewer who has not seen this chat reads only the documents'+(typeof lastWho!=='undefined'&&lastWho?' (avoiding '+lastWho.label+' if another model is available)':'')+'.');
 const m=[{role:'system',content:GOLDFISH_SYS},{role:'user',content:docs.slice(0,60000)}];
 avoidKey=(typeof lastWho!=='undefined'&&lastWho&&lastWho.key)||'';
 try{return await base(m,d,opt)}finally{avoidKey=''}};
