# Register inventory at 380, in Arabic: what still reads Latin, surface by surface

Measured on 2026-12-02 at commit `28b90a0` (tag `p8-register-r8`), in a real browser at 380x800, with the page in Arabic. This
file exists so the register work survives a restart and so the next slice starts from a measurement instead of a guess.

## How it was measured, and what it does not measure

`scripts/register-inventory.mjs` loads the built page (`dist`, or the repo root when there is no dist), sets
`forge.ui.lang=ar`, seeds the states that need state (a conversation with a user bubble, an assistant bubble and two file
cards; an error state with no provider configured; each of the seven overlay tabs), then walks the visible text nodes of each
surface and collects every line that still carries a Latin letter. It counts and lists; it does not decide.

- **Visible only.** A text node inside `display:none` or `visibility:hidden`, or an element with no box, is not counted.
  Attributes that a person reads (`placeholder`, `title`, `aria-label`) are counted, because they are words on the screen.
- **Latin lines, not words.** One line is one text node. A table row with a name and an id is one line.
- **What it cannot see.** A browser dialog (`confirm`, `alert`, `prompt`) is not a DOM node, so it is listed by hand below. A
  state that needs a working model to reach (a diff card, a review card with content) is not reachable in this build without a
  key, so those are listed from the source and marked as such.
- **"Reviewed"** in the table is my reading of the listed lines, not the script's arithmetic. The script flags a line as prose
  when any ordinary English word appears, which over-counts a line whose only word is a risk badge (`ffmpeg.convert [run]`).

Re-run: `node scripts/register-inventory.mjs --out /tmp/register.json` (exit 2 means no browser in that environment, which is
reported and never folded into a pass).

## What stays Latin, by the user's own rule

Forge, Brains, Factory, Architect, Build, Discuss; the model and product names (Gemini, Groq, OpenRouter, Ollama, LM Studio,
Wandbox, Tailscale, Godot, GitHub, Wikipedia, Stack Overflow, Hacker News, PyPI, Crossref, Openverse); language and toolchain
names (Python, JavaScript, TypeScript, Rust, Go, C, C++, C#, HTML, CSS, SQL, CMake, clang, gcc, g++, cargo, dotnet, npm,
ffmpeg, ripgrep, Markdown); every tool id (`github.repo`, `fs.write`, and `project.write` by explicit decision); and every
technical token (a path, a version, an env var, `Ctrl+S`, `#rrggbb`, `UTF-8`).

## The measurement

| # | Surface | Latin lines at 380 | Reviewed: prose that should be Fusha | Where it lives |
|---|---|---|---|---|
| 1 | Chat: header, nav, status line, composer | 4 | 0 | `index.html` + `app.js` (`shell.*`, already Arabic) |
| 2 | Chat: empty state (welcome) | 0 | 0 | `app.js` `shell.welcome` |
| 3 | Chat: message bubbles and file cards | 6 | 4 (Copy, Save on each card) | `app.js` `fill()` |
| 4 | Chat: error state, no provider | 0 | 0 | `app.js` `statusLine()` |
| 5 | Preview tab | 3 | 3 (Reload, Download .zip, Undo last build) | `index.html` `#t-prev` |
| 6 | Files tab (the IDE shell) | 48 | 46 | `editor/ide-shell.js`, `editor/diagnostics.js`, `editor/monaco-adapter.js` |
| 7 | Brains tab | 84 | ~76 | `brain/brains-ui.js` |
| 8 | Factory tab | 10 | 10 | `brain/factory-ui.js` |
| 9 | Skills tab | 9 | 9 | `brain/skills-ui.js` |
| 11 | Import blocked banner (`#import-blocked`, shown on open by the import gate for a state recovery could not repair) | 1 | 1 | `packages/tool-runtime/shell.js` `showImportBlocked`, `core/forge-persistence-boot.js` |
| 10 | Plan tab | 33 | 31 | `core/forge-v6-planning-ui.js` |
| 11 | Settings tab (keys, providers, memory, queue) | 86 | 82 | `app.js` `settings()` |
| 12 | Panel: how it works (`?`) | 4 | 0 | `app4.js` (`shell.how.*`, done in r7) |
| 13 | Overlay: Computer (connect) | 6 | 0 | `app16.js` (`shell.tools.helper.*`, done in r5) |
| 14 | Overlay: Approvals | 1 | 0 | `app16.js` |
| 15 | Overlay: Tools (the tool list) | 353 | **~170** (83 names + 83 descriptions + 20 group headings, 6 of which are language names) | `app16.js` `tabs.tools`, names from `packages/tool-runtime/labels.js` |
| 16 | Overlay: Team | 29 | 14 (the role names) | `app16.js` `tabs.team`, names from `core/forge-roles.js` |
| 17 | Overlay: Files changed | 2 | 0 | `app16.js` |
| 18 | Overlay: Log | 1 | 0 | `app16.js` |
| 19 | Overlay: Settings | 3 | 0 | `app16.js` |
| 20 | Browser dialogs (not DOM) | 5 | 5 | `app.js` (`Delete current chat and files?`, `Start a new project?...`), `editor/monaco-adapter.js` (`Go to line number:`), `brain/skills-ui.js` (two register/import confirms) |
| 21 | Review and diff cards (needs a model to reach) | not reachable | unknown, counted from source next time a key is available | `app.js` `fill()`, `core/forge-v6-planning-ui.js` |

Totals as measured: **687 Latin lines**, of which the script calls 601 prose. Reviewed, the prose that a register pass should
take is about 560, and one surface holds a third of it.

## The biggest block, and the defect inside it

**The Tools list inside the Tools overlay: 83 tool names, 83 one-line descriptions and 20 group headings.**

Half of it is already translated and simply not wired. `packages/tool-runtime/labels.js` holds an Arabic label for all 83 ids
and `packages/tool-runtime/panel.js` draws it, while `app16.js` draws the registry's English `title` and `desc` instead. So
the same tool reads Arabic in the tools panel and English in the overlay, which is the kind of inconsistency that reads as
carelessness rather than as a missing translation. Wiring the existing table is a defect fix, not a translation pass.

Order of the remaining work, by size: the tool list (~170), settings (82), brains (~76), files/IDE (46), plan (31), team (14),
factory (10), skills (9), chat cards (4), preview (3), dialogs (5).

## Notes that will save the next slice a day

- Every key family in this pass goes in `packages/tool-runtime/shell.js`, both languages, and is drawn through `S16()` in
  `app16.js` or `sh()` in the V5 files, with the English sentence as the no-script fallback. `tests/tool-runtime/shell-strings.test.js`
  requires: the same key set in both languages, Arabic letters in every `ar` value except the named Latin exceptions, no
  colloquial markers, and every key used in one of its listed source files (a dynamically built family needs its own pattern,
  the way `shell.chip.*` and `shell.how.*` have one).
- A repaint is only proven in the browser: `Forge.shellPainted` is what renames a panel that was built once, and the r6 round
  found a screen still calling the global `sh()` instead of app16's own `S16()`.
- Two numbers in one Arabic sentence reorder into nonsense. One clause per number, each with its own noun.
- Latin runs inside Arabic need bidi isolates or an arrow (`←`) instead of `>`; `labels.js` already wraps Latin runs in
  U+2066/U+2069 for exactly this reason.
- `scripts/gen-eslint-config.mjs` rewrites `scripts/script-globals.txt`, which the V5 manifest gate reads. Hand-edit that file
  when a top-level global changes, or the gate rejects the generated shape (ADR-P6-07).
