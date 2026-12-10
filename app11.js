// app11: spec -> plan -> tasks -> converge stages with a project rules file (pattern from GitHub's spec-kit, MIT; own implementation and prompts).
// New mode "Spec / plan / tasks". Each message advances one stage and writes one markdown file: RULES.md, spec.md, plan.md, tasks.md, then CONVERGE.md.
const SPEC_STAGES={
 rules:{file:'RULES.md',ins:`STAGE 1 of 5: PROJECT RULES. Write RULES.md: the standing rules for this project (language and stack, style, what is forbidden, testing expectations, security rules, who the users are, Arabic/English needs). Base it on the user's request and on the project memory above, if any. Keep it under 40 lines. Output only the file block and one line of explanation.`},
 spec:{file:'spec.md',ins:`STAGE 2 of 5: SPEC. Write spec.md: WHAT to build and why, not how. Sections: Goal, Users, User stories, Requirements (numbered, each testable), Out of scope, Open questions. Mark anything unclear as [NEEDS CLARIFICATION] instead of guessing. Follow RULES.md. Output only the file block and one line of explanation.`},
 plan:{file:'plan.md',ins:`STAGE 3 of 5: PLAN. Write plan.md: HOW to build it. Sections: Architecture and file layout, Data model, Key decisions with reasons, Risks, How each requirement in spec.md will be met and tested. Follow RULES.md. Output only the file block and one line of explanation.`},
 tasks:{file:'tasks.md',ins:`STAGE 4 of 5: TASKS. Write tasks.md: an ordered checklist of small build tasks, each as one line "- [ ] T1: <task> (files: ...)". Every task must be doable in one build step and testable. Cover every requirement in spec.md. Output only the file block and one line of explanation.`},
 converge:{file:'CONVERGE.md',ins:`STAGE 5 of 5: CONVERGE. Compare the built project files against spec.md, plan.md and tasks.md. Write CONVERGE.md: for each requirement say MET, PARTIAL or MISSING with the file that proves it, then list the next 3 tasks to do. Be strict; do not claim MET without pointing to code. Output only the file block and one line of explanation.`}};
function specStage(text){const m=(text||'').trim().match(/^\/(rules|spec|plan|tasks|converge)\b/i);if(m)return m[1].toLowerCase();
 for(const k of['rules','spec','plan','tasks'])if(!files[SPEC_STAGES[k].file])return k;return'converge'}
function parseTasks(md){return(md||'').split('\n').map(l=>l.match(/^\s*-\s*\[ \]\s*(?:T\d+:?\s*)?(.+)$/)).filter(Boolean).map(m=>m[1].trim())}
(function(){const s=$('#mode');if(![...s.options].some(o=>o.value==='spec'))s.appendChild(new Option('Spec / plan / tasks','spec'))})();
// D3, TD-01: spec mode was a reassignment of the ask global; it is the named step "spec-mode" now, registered by this file in
// load order, so it sits inside the steps that load after it exactly as the old wrapper did.
// This is also the first file in load order that binds ask, so it registers the base: what ask was when this file ran, which is
// app8's and app9's wrappers over the original. When app9 and app8 are moved, the base moves to the earliest of them and this
// core() call goes with it; registering it twice is refused by name rather than becoming a loop.
Forge.ai.pipeline.core('ask',ask);
Forge.ai.pipeline.use('ask','spec-mode',async function(args,next){const msgs=args[0],d=args[1],opt=args[2];
 const main=msgs&&msgs[0]&&typeof msgs[0].content==='string'&&msgs[0].content.startsWith(SYS.slice(0,60));
 if(!main||(opt&&opt.list)||$('#mode').value!=='spec')return next(args);
 const li=msgs.length-1;const raw=msgs[li].content.replace(/^\[MODE[^\]]*\]\s*/,'');const st=specStage(raw);const S=SPEC_STAGES[st];
 const um=raw.replace(/^\/(rules|spec|plan|tasks|converge)\b\s*/i,'')||'(continue with this stage)';
 const m2=msgs.slice();m2[0]={role:'system',content:SYS+'\n\n'+S.ins+ctx()};
 m2[li]={role:'user',content:`[SPEC MODE, stage "${st}", write ${S.file}]\n`+um};
 add('sys','📐 Spec mode: stage "'+st+'" → '+S.file+'. Tip: start a message with /rules, /spec, /plan, /tasks or /converge to redo a stage.');
 return next([m2,d,opt])});
ask=Forge.ai.bind('ask');
// markdown stage files need no code review
const _pc11=postChecks;postChecks=async function(fs,mode,auto){if($('#mode').value==='spec')return;return _pc11(fs,mode,auto)};
// tasks.md -> step queue
Forge.ui.registerSettingsPanel('spec-queue-import',25,()=>{
 const q=$('#qbox');if(!q||!$('#qrun')||$('#qimp'))return;
 const b=document.createElement('button');b.id='qimp';b.textContent=sh('shell.set.tasks.import',null,'Import tasks.md');
 b.onclick=()=>{const t=parseTasks(files['tasks.md']);if(!t.length){alert(sh('shell.set.tasks.none',null,'No open tasks found in tasks.md. Use Spec mode to create it.'));return}const n=qadd(t);alert(sh('shell.set.tasks.added',{n:n},n+' task(s) added to the queue.'))};
 $('#qrun').parentNode.appendChild(b);
});

Forge.workflow.specStage=specStage;Forge.workflow.parseTasks=parseTasks;
Forge.modules.register('app11',{layer:'workflow',responsibility:'Spec-driven development stages (RULES/spec/plan/tasks/CONVERGE) and task import',exports:['specStage','parseTasks','SPEC_STAGES']});

/* global sh */
