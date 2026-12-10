// The app11 ask wrapper exactly as it shipped before the D3 move, taken from git history (4b436f8:app11.js, lines 13-22),
// with _ask11 renamed to base so it can wrap a stub. Byte for byte otherwise.
const base=ask;
ask=async function(msgs,d,opt){
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 if(!main||(opt&&opt.list)||$('#mode').value!=='spec')return base(msgs,d,opt);
 const li=msgs.length-1;const raw=msgs[li].content.replace(/^\[MODE[^\]]*\]\s*/,'');const st=specStage(raw);const S=SPEC_STAGES[st];
 const um=raw.replace(/^\/(rules|spec|plan|tasks|converge)\b\s*/i,'')||'(continue with this stage)';
 const m2=msgs.slice();m2[0]={role:'system',content:SYS+'\n\n'+S.ins+ctx()};
 m2[li]={role:'user',content:`[SPEC MODE, stage "${st}", write ${S.file}]\n`+um};
 add('sys','📐 Spec mode: stage "'+st+'" → '+S.file+'. Tip: start a message with /rules, /spec, /plan, /tasks or /converge to redo a stage.');
 return base(m2,d,opt)};
