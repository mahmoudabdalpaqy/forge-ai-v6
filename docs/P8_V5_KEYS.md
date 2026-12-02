# V5 `forge.*` keys: every literal in the shipped surface, classified (P8, before slice 3)

What this is: the measurement the P8 import is written against. `docs/V5_FEATURE_INVENTORY.md` lists six keys and calls
itself incomplete; this page replaces "incomplete" with a list, a class per entry, and a scan that can be re-run.

## Method (re-runnable, and the numbers below come from it)

Scope: every `.js`/`.mjs` under `core/`, `tools/`, `editor/`, `brain/`, `packages/` and the root `app*.js`/`visuals.js`
files. Excluded: `dist/`, `node_modules/`, `.git/`, `tests/`, `scripts/`, `docs/`, and `*.bundle.js` (generated - a bundle
carries a copy of a key, never a new one: a diff of every `forge.*` string in `core/*.bundle.js` against the sources adds
nothing, checked in this revision).

Two scans, because either alone lies:

1. **Every `forge.<literal>`**, quoted or not, with the expression at its first site, so the accessor is visible instead of
   guessed. Result: **58 literals**, of which **9 are not storage keys** (each proven below by its own line).
2. **Every key passed directly as a literal to an accessor** - `getItem`, `setItem`, `removeItem`, `readJson`, `writeJson`,
   `readText`, `writeText`, `J()`, `S()` - with no variable in between. Result: **19 keys**. This reproduces the reviewer's
   own measurement of 19 exactly, which is the check that the two scans are looking at the same tree.

Both numbers are true and they answer different questions: the first says what the import has to know about, the second says
how much of it is reachable through a call site a repository seam can sit in front of. A migration written against either one
alone would miss keys: the literal scan alone misses nothing that exists but says nothing about access shape, and the accessor
scan alone misses the 32 keys reached through a `const` or a prefix.

**The count I can defend: 44 single keys + 5 prefix families = 49 key entries**, out of 58 literals. The reviewer's number is
51. The two-entry gap is reproducible and it is a classification difference, not a missed key: counting `forge.skillpackage`
(a schema name, `brain/skill-registry.js:395`), `forge.skillpackage.` (the tail of the sentence `'Not a forge.skillpackage.'`
at `:401`) and `forge.hard.<name>` (a placeholder inside a comment, `app15.js:2`) as entries lands on 51. I list all three in
the table with their class so the disagreement is checkable rather than asserted; nothing in the import depends on the total,
only on the per-entry class.

## Every literal, its class, and its first site

Class vocabulary: **data** (the import carries it), **setting** (a preference; carried only where a slice names it),
**secret** (never migrated, never read), **flag** (a device kill switch; stays where it is), **prefix family** (a key built at
runtime, so no literal exists for its members), **not a key** (the literal exists but nothing stores under it).

| key | class | sites | the expression at the first site |
|---|---|---|---|
| `forge.addons` | flag | app14.js:6 +3 | `// kill switch: localStorage forge.addons = 'off' leaves the app exactly as it was before th...` |
| `forge.agent` | flag | app16.js:3 +2 | `// forge.agent=on turns the tool loop on (default: off). forge.toolmode=act allows write/run...` |
| `forge.approval.preset` | setting (P7, stays put) | packages/approvals/preset.js:16 | `export const PRESET_KEY = 'forge.approval.preset';` |
| `forge.auto` | flag | app14.js:9 +2 | `var autoOn = LS.getItem('forge.auto') !== 'off';` |
| `forge.brain.definition` | not a key: schema id | brain/brain-factory.js:1570 | `schema: 'forge.brain.definition/v1',` |
| `forge.brain.factory.templates` | data | brain/brain-factory.js:14 | `const TEMPLATES_STORAGE_KEY = 'forge.brain.factory.templates';` |
| `forge.brain.factory.versions` | data | brain/brain-factory.js:15 | `const VERSIONS_STORAGE_KEY = 'forge.brain.factory.versions';` |
| `forge.brain.mem.` | prefix family (data) | brain/brain-memory.js:10 | `const STORAGE_PREFIX = 'forge.brain.mem.';` |
| `forge.brain.metadata` | data | brain/capability-system.js:178 | `const METADATA_STORAGE_KEY = 'forge.brain.metadata';` |
| `forge.brains` | not a key: a decider identity string | core/forge-handoff.js:13 | `var DECIDER = 'forge.brains';       // the identity the guard decides for on behalf of an in...` |
| `forge.brains.registry` | data | brain/brain-registry.js:10 | `const STORAGE_KEY = 'forge.brains.registry';` |
| `forge.brains.registry.checksums` | data (paired with the registry) | core/forge-brains.js:11 | `var CHECKSUM_KEY = 'forge.brains.registry.checksums';` |
| `forge.broker.enforce` | flag | core/forge-broker.js:4 +1 | `// tool module. Off by default (localStorage flag forge.broker.enforce), and off means the w...` |
| `forge.broker.grant.lifecycle` | data | core/forge-broker.js:110 | `var LIFECYCLE_KEY = 'forge.broker.grant.lifecycle';` |
| `forge.cfg` | setting | app.js:13 +4 | `let cfg=J('forge.cfg',null);` |
| `forge.cps` | data | app9.js:4 | `let cpN=0;const CPK='forge.cps';` |
| `forge.files` | data (per-file rows) | app.js:17 +1 | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('forge.hist',[])), ...` |
| `forge.fixloop.guarded-apply` | not a key: a Symbol.for registry key | packages/fixloop/loop.js:32 | `export const GUARDED_APPLY = Symbol.for('forge.fixloop.guarded-apply');` |
| `forge.fx` | setting, raw-read (not migrated) | visuals.js:88 +3 | `// Quality tiers. Start from device hints (or ?fx= / localStorage forge.fx), then step down ...` |
| `forge.gate` | flag | app9.js:47 +1 | `if(!main\|\|(opt&&opt.list)\|\|!r\|\|!r.ok\|\|r.stopped\|\|$('#mode').value!=='build'\|\|LS....` |
| `forge.hard.` | prefix family (flags) | app15.js:2 +1 | `// Every part has its own kill switch: localStorage 'forge.hard.<name>' = 'off' (or 'forge.a...` |
| `forge.helper.estop` | data (device state) | core/forge-helper-trust.js:25 | `var ESTOP = 'forge.helper.estop'; // timestamp string while the emergency-stop state is active` |
| `forge.helper.token` | secret (never migrate) | core/forge-helper-client.js:5 | `var KT = 'forge.helper.token', KU = 'forge.helper.url', DEF = 'http://127.0.0.1:8765';` |
| `forge.helper.trust` | flag | core/forge-helper-trust.js:5 +1 | `// behind localStorage flag forge.helper.trust (off by default; off = V5 pass-through). Page...` |
| `forge.helper.url` | setting | core/forge-helper-client.js:5 | `var KT = 'forge.helper.token', KU = 'forge.helper.url', DEF = 'http://127.0.0.1:8765';` |
| `forge.hist` | data | app.js:17 +1 | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('forge.hist',[])), ...` |
| `forge.ide.prefs` | setting | editor/editor-state.js:8 | `const PREFS_KEY = 'forge.ide.prefs';` |
| `forge.mem` | data (dual-written) | app4.js:2 +5 | `let mem=Forge.storage.readText('forge.mem','');` |
| `forge.model.enforce` | flag | core/forge-brains.js:67 +2 | `// P7 slice 5: the model hook is read at call time, so nothing changes when it is absent (fo...` |
| `forge.model.mode` | setting (P7) | core/forge-model-port.js:6 +2 | `// Slice 9c: the port also reads the model MODE (forge.model.mode). local-only (the default)...` |
| `forge.model.onlineKey` | secret (never migrate) | core/forge-model-port.js:17 | `var KEY_NAME = 'forge.model.onlineKey';` |
| `forge.model.onlineMaxOutput` | setting (P7) | core/forge-model-port.js:20 | `var OUTPUT_NAME = 'forge.model.onlineMaxOutput';` |
| `forge.model.onlineModel` | setting (P7) | core/forge-model-port.js:18 | `var MODEL_NAME = 'forge.model.onlineModel';` |
| `forge.model.onlineWindow` | setting (P7) | core/forge-model-port.js:19 | `var WINDOW_NAME = 'forge.model.onlineWindow';` |
| `forge.mstats` | data | app12.js:4 | `let routeHint='';const MSK='forge.mstats';` |
| `forge.policy.enforce` | flag | core/forge-policy.js:4 +1 | `// client and window.fetch; no V5 file is edited. Everything is behind localStorage flag for...` |
| `forge.queue` | data | app7.js:2 | `const QK='forge.queue';` |
| `forge.role.` | prefix family (flags) | app16.js:204 +1 | `R.list().forEach(function (r) { roles.appendChild(el('div', { className: 'tool' }, [el('div'...` |
| `forge.roles` | setting | core/forge-roles.js:14 | `function enabled(id) { var s = store(); if (!roles[id]) return false; if (s.getItem('forge.r...` |
| `forge.run` | data (transient) | app5.js:2 | `const RUNK='forge.run';let run=null,pendingCarry='',tick=null;` |
| `forge.seen` | flag | app4.js:18 +1 | `$('#howx').onclick=()=>{o.style.display='none';LS.setItem('forge.seen','1')};` |
| `forge.skillpackage` | not a key: a schema name | brain/skill-registry.js:395 +1 | `return { schema: 'forge.skillpackage', schemaVersion: 1, exportedAt: Date.now(), skills: ent...` |
| `forge.skillpackage.` | not a key: the tail of a sentence | brain/skill-registry.js:401 | `report.error = 'Not a forge.skillpackage.';` |
| `forge.skills.registry` | data | brain/skill-registry.js:17 | `const STORAGE_KEY = 'forge.skills.registry';` |
| `forge.skillsui` | flag | brain/skills-ui.js:5 +1 | `// JSON skill packages (never code). Kill switch: localStorage forge.skillsui=off hides the ...` |
| `forge.snaps` | data | app.js:17 +1 | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('forge.hist',[])), ...` |
| `forge.split` | flag | app8.js:34 | `if(!main\|\|(opt&&opt.list)\|\|$('#mode').value!=='build'\|\|!Object.keys(files).length\|\|t...` |
| `forge.state` | not a key: an object property | packages/core/facade.js:337 | `const handle = logOwnedState(createOwnedState({ state: forge.state, ownership, owner: name }));` |
| `forge.tool.` | prefix family (flags) | app16.js:177 +2 | `d.appendChild(el('div', { className: 'tool', title: t.desc }, [el('span', { className: 'dot ...` |
| `forge.toolmode` | flag | app16.js:3 +2 | `// forge.agent=on turns the tool loop on (default: off). forge.toolmode=act allows write/run...` |
| `forge.toolruntime.enforce` | flag | packages/tool-runtime/page-wiring.js:14 | `export const FLAG = 'forge.toolruntime.enforce';` |
| `forge.tools` | flag | app16.js:2 +5 | `// Switches (localStorage): forge.tools=off hides the Tools button and turns every tool off.` |
| `forge.tools.` | prefix family (flags) | app16.js:174 +2 | `d.appendChild(el('div', { className: 'row', style: 'margin:8px 0' }, [el('span', { className...` |
| `forge.ui.lang` | setting | core/forge-model-port.js:114 +2 | `try { var raw = readSetting('forge.ui.lang'); return raw === 'en' \|\| raw === 'ar' ? raw : ...` |
| `forge.v6` | not a key: the facade namespace | core/forge-v6-loader.js:2 +4 | `// Installs the V6 compatibility facade (forge.v6) on the live V5 namespace.` |
| `forge.v6.installedAt` | not a key: a property read inside an error detail | packages/core/facade.js:400 | `throw new ForgeError(ERROR_CODES.CONFLICT, 'forge.v6 is already installed; the facade bounda...` |
| `forge.v6.ownerFor` | not a key: a facade property, named in a comment | core/forge-v6-loader.js:6 | `// owned handles (forge.v6.ownerFor) reached by Forge.v6write.` |
| `forge.v6.planning` | data | core/forge-v6-planning-ui.js:3 +1 | `// Additive only: it renders into its own tab, writes only its own storage key (forge.v6.pla...` |

## The nine literals that are not keys

Each one is here because a scan for `forge.*` finds it and an import written from that scan would try to carry it.

| literal | why it is not a storage key |
|---|---|
| `forge.brain.definition` | a schema id in a value: `schema: 'forge.brain.definition/v1'` (`brain/brain-factory.js:1570`) |
| `forge.v6` | the facade namespace, not a key (`core/forge-v6-loader.js:2`, `packages/core/facade.js:389`) |
| `forge.v6.ownerFor` | a facade property named in a comment (`core/forge-v6-loader.js:6`) |
| `forge.v6.installedAt` | a property read inside an error's `details` (`packages/core/facade.js:400`) |
| `forge.fixloop.guarded-apply` | a `Symbol.for()` registry key (`packages/fixloop/loop.js:32`) |
| `forge.state` | an object property passed to `createOwnedState` (`packages/core/facade.js:337`) |
| `forge.brains` | a decider identity string (`core/forge-handoff.js:13`), not a key; the keys are `forge.brains.registry*` |
| `forge.skillpackage` | a schema name in an export and an import check (`brain/skill-registry.js:395,400`) |
| `forge.skillpackage.` | the tail of the sentence `'Not a forge.skillpackage.'` (`brain/skill-registry.js:401`) |
| `forge.hard.<name>` | a placeholder inside a comment (`app15.js:2`); the real key is the family `forge.hard.*` |

## Prefix families: five, each with the registry that enumerates it

A prefix family cannot be enumerated by scanning for literals. The import lists its members from the registry the app already
reads, and reports the family as `enumerated-from:<registry>` so a member added later is carried without editing a list here.

| prefix | built at | members come from | class |
|---|---|---|---|
| `forge.brain.mem.` | `brain/brain-memory.js:10` (`STORAGE_PREFIX`) | `Forge.brains.registry` ids | data |
| `forge.hard.` | `app15.js:7` (`'forge.hard.' + n`) | the hardening switches the page registers | flag |
| `forge.role.` | `core/forge-roles.js:14`, `app16.js:204` | `Forge.roles.list()` | flag |
| `forge.tool.` | `core/forge-tools.js:26` | the tool registry's ids | flag |
| `forge.tools.` | `core/forge-tools.js:25` | the tool registry's group names | flag |

## The 19 keys reached through an accessor with a literal

Reproduced by scan 2; the reviewer's count matches. This is the set a repository seam can cover without moving a call site,
which is why it is listed separately from the full inventory.

`forge.addons` (`app14.js:7`, `app15.js:5`) · `forge.agent` (`app16.js:10`) · `forge.auto` (`app14.js:9,26,27`) ·
`forge.cfg` (`app.js:13,16,29`) · `forge.files` (`app.js:17,29`) · `forge.fx` (`visuals.js:92,514,516`) ·
`forge.gate` (`app9.js:47`) · `forge.hard.` (`app15.js:7`) · `forge.hist` (`app.js:17,29`) · `forge.mem`
(`app4.js:2,30,34`, `app6.js:20`) · `forge.model.mode` (`packages/tool-runtime/egress.js:74`) · `forge.role.`
(`core/forge-roles.js:14`) · `forge.roles` (`core/forge-roles.js:14`) · `forge.seen` (`app4.js:18,20`) ·
`forge.skillsui` (`brain/skills-ui.js:428`) · `forge.snaps` (`app.js:17,29`) · `forge.split` (`app8.js:34`) ·
`forge.toolmode` (`app16.js:11,233`) · `forge.tools` (`app16.js:6`)

## Decisions this enumeration forces

**Never migrate - credentials.** `forge.helper.token` (`core/forge-helper-client.js:5`) and `forge.model.onlineKey`
(`core/forge-model-port.js:17`) are excluded by name, and so is any key whose value the key vault holds. Copying either into
IndexedDB would put a credential in a second store, contradict the design's own non-goal, and outlive the memory-only vault.
The import reports them `never-migrate` and never reads them.

**`forge.approval.preset` is a P7 setting and stays where it is.** `packages/approvals/preset.js:16` declares
`PRESET_KEY = 'forge.approval.preset'`, read through `store.getItem` at `:127` and shipped in
`core/forge-v6-tools.bundle.js:136`. It holds the approvals preset (ask-all / safe-auto / full-auto) that P7 shipped with its
own panel, its own labels and its own tests. P8 does not migrate it: a migrated setting whose reader still reads it raw is
two sources of truth for one switch, and this phase does not rewrite that reader. Class `setting (P7, stays put)`.

**Raw-only - stays excluded until its call sites move.** `forge.fx` is a preference (quality tiers, read by `visuals.js`
through `localStorage` directly at `:92,514,516`), not a cache. It is listed `setting, raw-read (not migrated)` with that
reason: the phase does not rewrite V5 call sites, so a key read raw stays raw until a later slice moves the reader.

**Mixed - dual-write during the transition, with a test.** `forge.mem` is reached through `J()/S()` (`app4.js:2,30,34`,
`app6.js:20`) and through `Forge.storage.writeText`, so a repository installed behind one path can miss the other. The design
chooses dual-write (repository first, then the raw write) and the test that a write through the raw path is visible to the
store is named in slice 3.

**Flags are settings, not data.** The `flag` class above: device-local switches a person set. They migrate only if a slice
needs them to; the default is to leave them where they are and say so, because a migrated flag the V5 reader still reads raw
would be two sources of truth for one switch. The four flag families are the same rule with more members.

**`forge.brains.registry.checksums`** is written raw by `core/forge-brains.js:11` and listed in no other inventory. It pairs
with `forge.brains.registry`, so the import treats the pair as one unit: both or neither, checked together.

## What this changes in the design

- The import's input is this page's `data` and `setting` rows plus the five families, not the six keys in the inventory doc,
  and not the 58-literal scan alone.
- Four classes carry named exclusions: two credentials (`never-migrate`), one raw-read setting (`not-migrated`), one
  dual-written key (`forge.mem`), and the flags (leave them). `forge.approval.preset` joins the raw-read list as a P7 setting
  that stays put.
- The slice 3 gate names the fake IndexedDB adapter and uses the real key names from this page; the enumeration test asserts
  that every `data` row in this table appears in the import's own report, so a key added to V5 without this page being updated
  fails a test rather than disappearing.
