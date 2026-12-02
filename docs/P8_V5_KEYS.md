# V5 `forge.*` keys: every literal in the shipped surface, its class, its access shape, and the P8 decision

What this is: the measurement the P8 import is written against. `docs/V5_FEATURE_INVENTORY.md` lists six keys and calls
itself incomplete; this page replaces "incomplete" with a list, a class, an access shape and a decision per entry, and a scan
that can be re-run.

## Method (re-runnable, and every number below comes from it)

Scope: every `.js`/`.mjs` under `core/`, `tools/`, `editor/`, `brain/`, `packages/` and the root `app*.js`/`visuals.js`
files. Excluded: `dist/`, `node_modules/`, `.git/`, `tests/`, `scripts/`, `docs/`, and `*.bundle.js` (generated - a bundle
carries a copy of a key, never a new one: a diff of every `forge.*` string in the bundles against the sources adds nothing).

Two scans, because either alone lies:

1. **Every `forge.<literal>`**, quoted or not, with the expression at its first site, so the accessor is visible instead of
   guessed. Result: **58 literals**, of which **9 are not storage keys** (each proven below by its own line),
   leaving **49 key entries = 44 single keys + 5 prefix families**.
2. **Every key passed directly as a literal to an accessor** - `getItem`, `setItem`, `removeItem`, `readJson`, `writeJson`,
   `readText`, `writeText`, `J()`, `S()` - with no variable in between. Result: **19 keys**, which reproduces the reviewer's
   own measurement exactly.

Both numbers are true and they answer different questions: the first says what the import has to know about, the second says
how much of it a repository seam can sit in front of without moving a call site. A migration written against either one alone
would miss keys: the literal scan alone says nothing about access shape, and the accessor scan alone misses the 25 single
keys reached through a `const`, a raw `localStorage` call or an injected store, plus the 5 prefix families.

The earlier dispute about a 51st entry is settled: the reviewer withdrew it and confirmed this table is a superset of its own
scan, and the arithmetic above is the one that adds up (58 = 9 non-keys + 44 singles + 5 families).

## The columns

- **class** - what the value is: `data` (the import carries it), `setting` (a preference), `secret` (never migrated, never
  read), `flag` (a device kill switch), or `not a key`.
- **access shape** - how the key is reached, which decides whether a repository can serve it at all: `literal` (a literal
  passed to an accessor: the seam sits in front of it), `via const` (a module constant passed to an accessor: covered when the
  seam is at the accessor), `raw` (reached through `root.localStorage` with no helper: the seam cannot sit in front of it),
  `injected store` (the module takes a store object: a repository-backed store can be injected at the call site without
  touching the reader), `family` (built at runtime).
- **P8 decision** - `carried`, `carried, dual-written + test`, `stays put` with the reason, `not migrated` with the reason, or
  `never migrate`.

## Every literal, with all four

| key | class | access shape | P8 decision | sites | the expression at the first site |
|---|---|---|---|---|---|
| `forge.addons` | flag | literal | stays put | app14.js:6 +3 | `// kill switch: localStorage forge.addons = 'off' leaves the app exactly as i...` |
| `forge.agent` | flag | literal | stays put | app16.js:3 +2 | `// forge.agent=on turns the tool loop on (default: off). forge.toolmode=act a...` |
| `forge.approval.preset` | setting (P7) | via const | stays put (P7 setting, raw reader) | packages/approvals/preset.js:16 | `export const PRESET_KEY = 'forge.approval.preset';` |
| `forge.auto` | flag | literal | stays put | app14.js:9 +2 | `var autoOn = LS.getItem('forge.auto') !== 'off';` |
| `forge.brain.definition` | not a key: a schema id | n/a | n/a | brain/brain-factory.js:1570 | `schema: 'forge.brain.definition/v1',` |
| `forge.brain.factory.templates` | data | via const | carried | brain/brain-factory.js:14 | `const TEMPLATES_STORAGE_KEY = 'forge.brain.factory.templates';` |
| `forge.brain.factory.versions` | data | via const | carried | brain/brain-factory.js:15 | `const VERSIONS_STORAGE_KEY = 'forge.brain.factory.versions';` |
| `forge.brain.mem.` | data | family | carried (enumerated from the brain registry) | brain/brain-memory.js:10 | `const STORAGE_PREFIX = 'forge.brain.mem.';` |
| `forge.brain.metadata` | data | via const | carried | brain/capability-system.js:178 | `const METADATA_STORAGE_KEY = 'forge.brain.metadata';` |
| `forge.brains` | not a key: a decider identity string | n/a | n/a | core/forge-handoff.js:13 | `var DECIDER = 'forge.brains';       // the identity the guard decides for on ...` |
| `forge.brains.registry` | data | via const | carried | brain/brain-registry.js:10 | `const STORAGE_KEY = 'forge.brains.registry';` |
| `forge.brains.registry.checksums` | data | raw | carried, dual-written + test | core/forge-brains.js:11 | `var CHECKSUM_KEY = 'forge.brains.registry.checksums';` |
| `forge.broker.enforce` | flag | via const | stays put | core/forge-broker.js:4 +1 | `// tool module. Off by default (localStorage flag forge.broker.enforce), and ...` |
| `forge.broker.grant.lifecycle` | flag | raw | stays put | core/forge-broker.js:110 | `var LIFECYCLE_KEY = 'forge.broker.grant.lifecycle';` |
| `forge.cfg` | setting | literal | carried | app.js:13 +4 | `let cfg=J('forge.cfg',null);` |
| `forge.cps` | data | via const | carried | app9.js:4 | `let cpN=0;const CPK='forge.cps';` |
| `forge.files` | data | literal | carried (one record per file + a manifest) | app.js:17 +1 | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('for...` |
| `forge.fixloop.guarded-apply` | not a key: a Symbol.for registry key | n/a | n/a | packages/fixloop/loop.js:32 | `export const GUARDED_APPLY = Symbol.for('forge.fixloop.guarded-apply');` |
| `forge.fx` | setting | literal | stays put (raw reader) | visuals.js:88 +3 | `// Quality tiers. Start from device hints (or ?fx= / localStorage forge.fx), ...` |
| `forge.gate` | flag | literal | stays put | app9.js:47 +1 | `if(!main\|\|(opt&&opt.list)\|\|!r\|\|!r.ok\|\|r.stopped\|\|$('#mode').value!=...` |
| `forge.hard.` | flag | family | stays put | app15.js:2 +1 | `// Every part has its own kill switch: localStorage 'forge.hard.<name>' = 'of...` |
| `forge.helper.estop` | data (device state) | raw | not migrated (it stays in localStorage: leaving it out of the import changes nothing, and carrying it would duplicate a safety state whose reader is raw) | core/forge-helper-trust.js:25 | `var ESTOP = 'forge.helper.estop'; // timestamp string while the emergency-sto...` |
| `forge.helper.token` | secret | via const | never migrate | core/forge-helper-client.js:5 | `var KT = 'forge.helper.token', KU = 'forge.helper.url', DEF = 'http://127.0.0...` |
| `forge.helper.trust` | flag | via const | stays put | core/forge-helper-trust.js:5 +1 | `// behind localStorage flag forge.helper.trust (off by default; off = V5 pass...` |
| `forge.helper.url` | setting | raw | stays put (raw reader) | core/forge-helper-client.js:5 | `var KT = 'forge.helper.token', KU = 'forge.helper.url', DEF = 'http://127.0.0...` |
| `forge.hist` | data | literal | carried | app.js:17 +1 | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('for...` |
| `forge.ide.prefs` | setting | via const | carried | editor/editor-state.js:8 | `const PREFS_KEY = 'forge.ide.prefs';` |
| `forge.mem` | data | literal | carried, dual-written + test | app4.js:2 +5 | `let mem=Forge.storage.readText('forge.mem','');` |
| `forge.model.enforce` | flag | via const | stays put | core/forge-brains.js:67 +2 | `// P7 slice 5: the model hook is read at call time, so nothing changes when i...` |
| `forge.model.mode` | setting (P7) | injected store | stays put (P7 setting, raw reader) | core/forge-model-port.js:6 +2 | `// Slice 9c: the port also reads the model MODE (forge.model.mode). local-onl...` |
| `forge.model.onlineKey` | secret | via const | never migrate | core/forge-model-port.js:17 | `var KEY_NAME = 'forge.model.onlineKey';` |
| `forge.model.onlineMaxOutput` | setting (P7) | via const | stays put (P7 setting, raw reader) | core/forge-model-port.js:20 | `var OUTPUT_NAME = 'forge.model.onlineMaxOutput';` |
| `forge.model.onlineModel` | setting (P7) | via const | stays put (P7 setting, raw reader) | core/forge-model-port.js:18 | `var MODEL_NAME = 'forge.model.onlineModel';` |
| `forge.model.onlineWindow` | setting (P7) | via const | stays put (P7 setting, raw reader) | core/forge-model-port.js:19 | `var WINDOW_NAME = 'forge.model.onlineWindow';` |
| `forge.mstats` | data | via const | carried | app12.js:4 | `let routeHint='';const MSK='forge.mstats';` |
| `forge.policy.enforce` | flag | via const | stays put | core/forge-policy.js:4 +1 | `// client and window.fetch; no V5 file is edited. Everything is behind localS...` |
| `forge.queue` | data | via const | carried | app7.js:2 | `const QK='forge.queue';` |
| `forge.role.` | flag | family | stays put | app16.js:204 +1 | `R.list().forEach(function (r) { roles.appendChild(el('div', { className: 'too...` |
| `forge.roles` | setting | literal on a store object | stays put (raw reader) | core/forge-roles.js:14 | `function enabled(id) { var s = store(); if (!roles[id]) return false; if (s.g...` |
| `forge.run` | data (transient) | via const | carried | app5.js:2 | `const RUNK='forge.run';let run=null,pendingCarry='',tick=null;` |
| `forge.seen` | flag | literal | stays put | app4.js:18 +1 | `$('#howx').onclick=()=>{o.style.display='none';LS.setItem('forge.seen','1')};` |
| `forge.skillpackage` | not a key: a schema name | n/a | n/a | brain/skill-registry.js:395 +1 | `return { schema: 'forge.skillpackage', schemaVersion: 1, exportedAt: Date.now...` |
| `forge.skillpackage.` | not a key: the tail of a sentence | n/a | n/a | brain/skill-registry.js:401 | `report.error = 'Not a forge.skillpackage.';` |
| `forge.skills.registry` | data | via const | carried | brain/skill-registry.js:17 | `const STORAGE_KEY = 'forge.skills.registry';` |
| `forge.skillsui` | flag | literal | stays put | brain/skills-ui.js:5 +1 | `// JSON skill packages (never code). Kill switch: localStorage forge.skillsui...` |
| `forge.snaps` | data | literal | carried | app.js:17 +1 | `let files=sanitizeFilesMap(J('forge.files',{})), hist=sanitizeHistList(J('for...` |
| `forge.split` | flag | literal | stays put | app8.js:34 | `if(!main\|\|(opt&&opt.list)\|\|$('#mode').value!=='build'\|\|!Object.keys(fil...` |
| `forge.state` | not a key: an object property | n/a | n/a | packages/core/facade.js:337 | `const handle = logOwnedState(createOwnedState({ state: forge.state, ownership...` |
| `forge.tool.` | flag | family | stays put | app16.js:177 +2 | `d.appendChild(el('div', { className: 'tool', title: t.desc }, [el('span', { c...` |
| `forge.toolmode` | flag | literal | stays put | app16.js:3 +2 | `// forge.agent=on turns the tool loop on (default: off). forge.toolmode=act a...` |
| `forge.toolruntime.enforce` | flag | via const | stays put | packages/tool-runtime/page-wiring.js:14 | `export const FLAG = 'forge.toolruntime.enforce';` |
| `forge.tools` | flag | literal | stays put | app16.js:2 +5 | `// Switches (localStorage): forge.tools=off hides the Tools button and turns ...` |
| `forge.tools.` | flag | family | stays put | app16.js:174 +2 | `d.appendChild(el('div', { className: 'row', style: 'margin:8px 0' }, [el('spa...` |
| `forge.ui.lang` | setting | injected store | stays put (raw reader) | core/forge-model-port.js:114 +2 | `try { var raw = readSetting('forge.ui.lang'); return raw === 'en' \|\| raw ==...` |
| `forge.v6` | not a key: the facade namespace | n/a | n/a | core/forge-v6-loader.js:2 +4 | `// Installs the V6 compatibility facade (forge.v6) on the live V5 namespace.` |
| `forge.v6.installedAt` | not a key: a property read inside an error detail | n/a | n/a | packages/core/facade.js:400 | `throw new ForgeError(ERROR_CODES.CONFLICT, 'forge.v6 is already installed; th...` |
| `forge.v6.ownerFor` | not a key: a facade property named in a comment | n/a | n/a | core/forge-v6-loader.js:6 | `// owned handles (forge.v6.ownerFor) reached by Forge.v6write.` |
| `forge.v6.planning` | data | injected store | carried, dual-written + test | core/forge-v6-planning-ui.js:3 +1 | `// Additive only: it renders into its own tab, writes only its own storage ke...` |

## The 9 literals that are not keys

Each one is here because a scan for `forge.*` finds it and an import written from that scan would try to carry it.

| literal | why it is not a storage key |
|---|---|
| `forge.brain.definition` | a schema id in a value: `schema: 'forge.brain.definition/v1'` (`brain/brain-factory.js:1570`) |
| `forge.v6` | the facade namespace, not a key (`core/forge-v6-loader.js:2`, `packages/core/facade.js:389`) |
| `forge.v6.ownerFor` | a facade property named in a comment (`core/forge-v6-loader.js:6`) |
| `forge.v6.installedAt` | a property read inside an error's `details` (`packages/core/facade.js:400`) |
| `forge.fixloop.guarded-apply` | a `Symbol.for()` registry key (`packages/fixloop/loop.js:32`) |
| `forge.state` | an object property passed to `createOwnedState` (`packages/core/facade.js:337`) |
| `forge.brains` | a decider identity string (`core/forge-handoff.js:13`); the keys are `forge.brains.registry*` |
| `forge.skillpackage` | a schema name in an export and an import check (`brain/skill-registry.js:395,400`) |
| `forge.skillpackage.` | the tail of the sentence `'Not a forge.skillpackage.'` (`brain/skill-registry.js:401`) |

`forge.hard.<name>`, which appears in the same comment as the `forge.hard.` family (`app15.js:2`), is a placeholder inside that
sentence and not an entry: the family row below covers it.

## Prefix families: five, each with the registry that enumerates it

A prefix family cannot be enumerated by scanning for literals. The import lists its members from the registry the app already
reads and reports the family as `enumerated-from:<registry>`, so a member added later is carried without editing this page.

| prefix | built at | members come from | class | P8 decision |
|---|---|---|---|---|
| `forge.brain.mem.` | `brain/brain-memory.js:10` (`STORAGE_PREFIX`) | `Forge.brains.registry` ids | data | carried |
| `forge.hard.` | `app15.js:7` (`'forge.hard.' + n`) | the hardening switches the page registers | flag | stays put |
| `forge.role.` | `core/forge-roles.js:14`, `app16.js:204` | `Forge.roles.list()` | flag | stays put |
| `forge.tool.` | `core/forge-tools.js:26` | the tool registry's ids | flag | stays put |
| `forge.tools.` | `core/forge-tools.js:25` | the tool registry's group names | flag | stays put |

## The eight keys the facade seam cannot reach, and the treatment each one gets

This is the review's first condition, as data rather than prose. Of the 28 non-flag, non-secret entries (the population the
import chooses from), **eight are not reached through the facade at all** - and the shape column reads that as exactly eight:
four `raw`, three `injected store`, and `forge.roles` as a `literal on a store object`. Each has the treatment `forge.fx` and
`forge.mem` already had:

| key | how it is reached | decision |
|---|---|---|
| `forge.brains.registry.checksums` | `root.localStorage` directly (`core/forge-brains.js:25,30`) | **carried, dual-written + test** - it is the pair of the facade-path `forge.brains.registry`, so "both or neither" would leave half the pair unreachable; the import writes the repository and keeps the raw write, and a test asserts a raw write is visible in the store |
| `forge.v6.planning` | an injected store (`packages/planning-ui/controller.js:44,56`) | **carried, dual-written + test** - same treatment, because the panel's injected store is the only writer |
| `forge.broker.grant.lifecycle` | `root.localStorage` directly (`core/forge-broker.js:178,197`) | stays put - the value is `on`/`off`, a grant switch, not data; migrating a flag its reader still reads raw is two sources of truth |
| `forge.helper.estop` | `root.localStorage` directly (`core/forge-helper-trust.js:42,184`) | not migrated - it stays in `localStorage`, so leaving it out of the import changes nothing, and carrying it would duplicate a safety state whose reader is raw (nothing re-derives it: it is set at `:184` and lifted at `:203`) |
| `forge.helper.url` | `root.localStorage` directly (`core/forge-helper-client.js:9`) | stays put - a loopback URL for this device |
| `forge.roles` | a literal on a store object (`core/forge-roles.js:14`) | stays put - a setting; the seam could serve it, but its reader would still read raw |
| `forge.model.mode` | an injected store (`packages/model/fallback.js:47`) | stays put - a P7 setting, same rule as `forge.approval.preset` |
| `forge.ui.lang` | an injected store (`packages/tool-runtime/strings.js:274`) | stays put - a setting |

So the import carries **18 entries** (17 single keys plus the `forge.brain.mem.` family), **3 of them
dual-written with a test** (`forge.mem`, `forge.brains.registry.checksums`, `forge.v6.planning`), leaves **25 single keys**
in place with a reason each, and never touches the **2 credentials**.

## The 19 keys reached through an accessor with a literal

Reproduced by scan 2, matching the reviewer's count. This is the set a repository seam can cover without moving a call site.

`forge.addons` (`app14.js:7`, `app15.js:5`) · `forge.agent` (`app16.js:10`) · `forge.auto` (`app14.js:9,26,27`) ·
`forge.cfg` (`app.js:13,16,29`) · `forge.files` (`app.js:17,29`) · `forge.fx` (`visuals.js:92,514,516`) ·
`forge.gate` (`app9.js:47`) · `forge.hard.` (`app15.js:7`) · `forge.hist` (`app.js:17,29`) · `forge.mem`
(`app4.js:2,30,34`, `app6.js:20`) · `forge.model.mode` (`packages/tool-runtime/egress.js:74`) · `forge.role.`
(`core/forge-roles.js:14`) · `forge.roles` (`core/forge-roles.js:14`) · `forge.seen` (`app4.js:18,20`) ·
`forge.skillsui` (`brain/skills-ui.js:428`) · `forge.snaps` (`app.js:17,29`) · `forge.split` (`app8.js:34`) ·
`forge.toolmode` (`app16.js:11,233`) · `forge.tools` (`app16.js:6`)

`forge.roles` is one of these nineteen, and the shape column labels it `literal on a store object` rather than `literal`
because the accessor it is passed to is the page's own store object rather than a `localStorage`-shaped helper. That is the same
label the section above uses, so the column's eight and the section's eight are the same eight.

## Decisions this enumeration forces

**Never migrate - credentials.** `forge.helper.token` (`core/forge-helper-client.js:5`) and `forge.model.onlineKey`
(`core/forge-model-port.js:17`), plus anything the key vault holds. The import reports them `never-migrate` and never reads
them; copying a credential into a second store would contradict the design's non-goal and outlive the memory-only vault.

**`forge.approval.preset` is a P7 setting and stays where it is.** `packages/approvals/preset.js:16` declares
`PRESET_KEY = 'forge.approval.preset'`, read through `store.getItem` at `:127` and shipped in
`core/forge-v6-tools.bundle.js:136`. It holds the approvals preset P7 shipped with its own panel, labels and tests. P8 does
not migrate it: a migrated setting whose reader still reads it raw is two sources of truth for one switch, and this phase
does not rewrite that reader.

**The pair moves together.** `forge.brains.registry` and `forge.brains.registry.checksums` are one unit: the import carries
both or neither, and because the second is reached raw, it is dual-written until its reader moves. A pair where one half is in
the store and the other is only in `localStorage` is exactly the half-migrated state the read path's `source` field exists to
make visible.

**Flags are settings, not data.** The `flag` class: device-local switches a person set. They migrate only if a slice needs
them to; the default is to leave them where they are and say so.

## What this changes in the design

- The import's input is this page's `carried` rows plus the `forge.brain.mem.` family: **18 entries**, not the
  six keys in the inventory doc, not the 58-literal scan, and not the flag families (four of the five families are flags
  and stay put).
- Three entries are dual-written with a test each (`forge.mem`, `forge.brains.registry.checksums`, `forge.v6.planning`);
  25 single keys are left in place with a named reason; two credentials are never read.
- The slice 3 gate names the fake IndexedDB adapter, uses the real key names from this page, and includes the enumeration test:
  every `carried` row here must appear in the import's own report, so a V5 key added without this page being updated fails a
  test rather than disappearing.
