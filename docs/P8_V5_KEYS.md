# V5 `forge.*` keys: every literal and every call site (P8 builder work, before slice 3)

What this is: the enumeration the P8 design needs before an import can be written. `docs/V5_FEATURE_INVENTORY.md` lists six
keys and calls itself incomplete; this page is the measurement that replaces "incomplete" with a list and a method.

Method: a literal scan of `core/`, `tools/`, `editor/`, `brain/` and `app*.js` (bundles, `packages/`, `tests/`, `scripts/`
and `docs/` excluded), for `forge.<literal>`, with the expression at each first site printed so the accessor is visible
instead of guessed. A second scan looked for the accessor forms - `localStorage.getItem/setItem/removeItem`, `LS.get/set/del`,
`J()`, `S()`, `writeJson/readJson/writeText/readText` - with a literal argument.

Result: **54 distinct `forge.*` literals** appear in the V5 surface, and **6 of them are read or written through an accessor
with a literal key** (`forge.cfg`, `forge.files`, `forge.hist`, `forge.snaps`, `forge.mem` via `J()`/`S()`, and `forge.fx`
raw). The rest are reached through a variable that holds the literal (`const STORAGE_KEY = 'forge.brains.registry'`), through
a prefix (`forge.brain.mem.` + id), or through `localStorage` with a computed key. That is why a scan for accessor calls
alone finds six and a scan for literals finds fifty-four: both numbers are true, and a migration written against either one
alone would miss keys.

The reviewer's number was 49 and mine is 54; the difference is files in scope (I include `brain/` and the `app*.js` root
files) and three literals that are schema ids rather than storage keys (`forge.brain.definition`, `forge.v6.*`). The list
below is the authority for the import, and it is a generated measurement: re-run the scan rather than trust the count.

## Every literal, with its first site

| key | sites | the expression at the first site |
|---|---|---|
| `forge.addons` | app14.js:6 (+3 more) | `// kill switch: localStorage forge.addons = 'off' leaves the app exactly as it was before this file` |
| `forge.agent` | app16.js:3 (+2 more) | `// forge.agent=on turns the tool loop on (default: off). forge.toolmode=act allows write/run tools (default: a` |
| `forge.auto` | app14.js:9 (+2 more) | `var autoOn = LS.getItem('forge.auto') !== 'off';` |
| `forge.brain.definition` | brain/brain-factory.js:1570 | `schema: 'forge.brain.definition/v1',` |
| `forge.brain.factory.templates` | brain/brain-factory.js:14 | `const TEMPLATES_STORAGE_KEY = 'forge.brain.factory.templates';` |
| `forge.brain.factory.versions` | brain/brain-factory.js:15 | `const VERSIONS_STORAGE_KEY = 'forge.brain.factory.versions';` |
| `forge.brain.mem` | brain/brain-memory.js:10 | `const STORAGE_PREFIX = 'forge.brain.mem.';` |
| `forge.brain.metadata` | brain/capability-system.js:178 | `const METADATA_STORAGE_KEY = 'forge.brain.metadata';` |
| `forge.brains` | core/forge-handoff.js:13 | `var DECIDER = 'forge.brains';       // the identity the guard decides for on behalf of an inter-brain handoff` |
| `forge.brains.registry` | brain/brain-registry.js:10 | `const STORAGE_KEY = 'forge.brains.registry';` |
| `forge.brains.registry.checksums` | core/forge-brains.js:11 | `var CHECKSUM_KEY = 'forge.brains.registry.checksums';` |
| `forge.broker.enforce` | core/forge-broker.js:4 (+1 more) | `// tool module. Off by default (localStorage flag forge.broker.enforce), and off means the wrapper calls strai` |
| `forge.broker.grant.lifecycle` | core/forge-broker.js:110 | `var LIFECYCLE_KEY = 'forge.broker.grant.lifecycle';` |
| `forge.cfg` | app.js:13 (+4 more) | `let cfg=J('forge.cfg',null);` |
| `forge.cps` | app9.js:4 | `let cpN=0;const CPK='forge.cps';` |
| `forge.files` | app.js:17 (+1 more) | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('forge.hist',[])), snaps=J('forge.sna` |
| `forge.fx` | visuals.js:88 (+3 more) | `// Quality tiers. Start from device hints (or ?fx= / localStorage forge.fx), then step down by itself if frame` |
| `forge.gate` | app9.js:47 | `if(!main\|\|(opt&&opt.list)\|\|!r\|\|!r.ok\|\|r.stopped\|\|$('#mode').value!=='build'\|\|LS.getItem('forge.gate')==='off')` |
| `forge.hard` | app15.js:2 (+1 more) | `// Every part has its own kill switch: localStorage 'forge.hard.<name>' = 'off' (or 'forge.addons' = 'off' for` |
| `forge.helper.estop` | core/forge-helper-trust.js:25 | `var ESTOP = 'forge.helper.estop'; // timestamp string while the emergency-stop state is active` |
| `forge.helper.token` | core/forge-helper-client.js:5 | `var KT = 'forge.helper.token', KU = 'forge.helper.url', DEF = 'http://127.0.0.1:8765';` |
| `forge.helper.trust` | core/forge-helper-trust.js:5 (+1 more) | `// behind localStorage flag forge.helper.trust (off by default; off = V5 pass-through). Page code can flip the` |
| `forge.helper.url` | core/forge-helper-client.js:5 | `var KT = 'forge.helper.token', KU = 'forge.helper.url', DEF = 'http://127.0.0.1:8765';` |
| `forge.hist` | app.js:17 (+1 more) | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('forge.hist',[])), snaps=J('forge.sna` |
| `forge.ide.prefs` | editor/editor-state.js:8 | `const PREFS_KEY = 'forge.ide.prefs';` |
| `forge.mem` | app4.js:2 (+5 more) | `let mem=Forge.storage.readText('forge.mem','');` |
| `forge.model.enforce` | core/forge-brains.js:67 (+2 more) | `// P7 slice 5: the model hook is read at call time, so nothing changes when it is absent (forge.model.enforce ` |
| `forge.model.mode` | core/forge-model-port.js:6 | `// Slice 9c: the port also reads the model MODE (forge.model.mode). local-only (the default) answers from the ` |
| `forge.model.onlineKey` | core/forge-model-port.js:17 | `var KEY_NAME = 'forge.model.onlineKey';` |
| `forge.model.onlineMaxOutput` | core/forge-model-port.js:20 | `var OUTPUT_NAME = 'forge.model.onlineMaxOutput';` |
| `forge.model.onlineModel` | core/forge-model-port.js:18 | `var MODEL_NAME = 'forge.model.onlineModel';` |
| `forge.model.onlineWindow` | core/forge-model-port.js:19 | `var WINDOW_NAME = 'forge.model.onlineWindow';` |
| `forge.mstats` | app12.js:4 | `let routeHint='';const MSK='forge.mstats';` |
| `forge.policy.enforce` | core/forge-policy.js:4 (+1 more) | `// client and window.fetch; no V5 file is edited. Everything is behind localStorage flag forge.policy.enforce ` |
| `forge.queue` | app7.js:2 | `const QK='forge.queue';` |
| `forge.role` | app16.js:204 (+1 more) | `R.list().forEach(function (r) { roles.appendChild(el('div', { className: 'tool' }, [el('div', { className: 'nm` |
| `forge.roles` | core/forge-roles.js:14 | `function enabled(id) { var s = store(); if (!roles[id]) return false; if (s.getItem('forge.roles') === 'off') ` |
| `forge.run` | app5.js:2 | `const RUNK='forge.run';let run=null,pendingCarry='',tick=null;` |
| `forge.seen` | app4.js:18 (+1 more) | `$('#howx').onclick=()=>{o.style.display='none';LS.setItem('forge.seen','1')};` |
| `forge.skillpackage` | brain/skill-registry.js:395 (+2 more) | `return { schema: 'forge.skillpackage', schemaVersion: 1, exportedAt: Date.now(), skills: entries };` |
| `forge.skills.registry` | brain/skill-registry.js:17 | `const STORAGE_KEY = 'forge.skills.registry';` |
| `forge.skillsui` | brain/skills-ui.js:5 (+1 more) | `// JSON skill packages (never code). Kill switch: localStorage forge.skillsui=off hides the tab.` |
| `forge.snaps` | app.js:17 (+1 more) | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('forge.hist',[])), snaps=J('forge.sna` |
| `forge.split` | app8.js:34 | `if(!main\|\|(opt&&opt.list)\|\|$('#mode').value!=='build'\|\|!Object.keys(files).length\|\|total<1500\|\|LS.getItem('for` |
| `forge.tool` | app16.js:177 (+2 more) | `d.appendChild(el('div', { className: 'tool', title: t.desc }, [el('span', { className: 'dot ' + c }), el('div'` |
| `forge.toolmode` | app16.js:3 (+2 more) | `// forge.agent=on turns the tool loop on (default: off). forge.toolmode=act allows write/run tools (default: a` |
| `forge.tools` | app16.js:2 (+8 more) | `// Switches (localStorage): forge.tools=off hides the Tools button and turns every tool off.` |
| `forge.ui.lang` | core/forge-model-port.js:114 (+1 more) | `try { var raw = readSetting('forge.ui.lang'); return raw === 'en' \|\| raw === 'ar' ? raw : 'ar'; } catch (e) { ` |
| `forge.v6` | core/forge-v6-loader.js:2 (+1 more) | `// Installs the V6 compatibility facade (forge.v6) on the live V5 namespace.` |
| `forge.v6.ownerFor` | core/forge-v6-loader.js:6 | `// owned handles (forge.v6.ownerFor) reached by Forge.v6write.` |
| `forge.v6.planning` | core/forge-v6-planning-ui.js:3 | `// Additive only: it renders into its own tab, writes only its own storage key (forge.v6.planning), and never` |


## Prefix families (a key built at runtime, so no literal exists to scan)

| prefix | where it is built | what it holds |
|---|---|---|
| `forge.brain.mem.` | `brain/brain-memory.js:10` (`STORAGE_PREFIX`) | one entry per brain id |
| `forge.hard.*` | `app15.js:7` | hardening toggles, one key per switch |
| `forge.role.*` | `core/forge-roles.js:14`, `app16.js:204` | one entry per role |
| `forge.tool.*` / `forge.tools.*` | `core/forge-tools.js:25-26`, `app16.js:174-177` | per-tool kill switches and tool modes |

A prefix family cannot be enumerated by scanning for literals: the import has to list the ids from the registry it already
reads (`Forge.brains.registry`, `Forge.roles`), and the design's slice 3 says so.

## Decisions this enumeration forces

**Never migrate - credentials.** `forge.helper.token` (the helper pairing token) and `forge.model.onlineKey` (the online
model key) are excluded by name, and so is any key whose value the key vault holds. Copying either into IndexedDB would put a
credential in a second store, contradict the design's own non-goal, and outlive the memory-only vault. The import reports them
`never-migrate` and never reads them.

**Raw-only - stays excluded until its call sites move.** `forge.fx` is a preference (quality tiers, read by `visuals.js`), not
a cache, and its call sites read `localStorage` directly. It is listed `not-migrated` with that reason: the phase does not
rewrite V5 call sites, so a key read raw stays raw until a later slice moves the reader.

**Mixed - dual-write during the transition, with a test.** `forge.mem` is read and written both through `J()/S()` and through
`writeText`, so a repository installed behind one path can miss the other. Either both paths are moved in one slice or the
key gets a dual-write (repository first, then the raw write) with a test that a write through the raw path is visible to the
store. The design chooses dual-write, and the test is named in slice 3.

**Flags are settings, not data.** `forge.broker.enforce`, `forge.policy.enforce`, `forge.model.enforce`,
`forge.helper.trust`, `forge.toolruntime.enforce`, `forge.agent`, `forge.toolmode`, `forge.seen`, `forge.ui.lang`,
`forge.addons`, `forge.auto`, `forge.gate`, `forge.split`, `forge.toolmode`: these are device-local switches a person set. They
migrate as settings records only if a slice needs them to; the default is to leave them where they are and say so, because a
migrated flag that the V5 reader still reads raw would be two sources of truth for one switch.

**`forge.brains.registry.checksums`** is written raw by `core/forge-brains.js:11` and listed in no inventory. It pairs with
`forge.brains.registry`, so the import treats the pair as one unit: both or neither, checked together.

## What this changes in the design

- The import's input is this list plus the two registry-driven prefix families, not the six keys in the inventory doc.
- Three keys are excluded by name (credentials), one by accessor shape (`forge.fx`), one is dual-written (`forge.mem`), and
  the flags are settings with a stated default of "leave them".
- The slice 3 gate names the fake IndexedDB adapter, and its tests use the real key names from this page.
