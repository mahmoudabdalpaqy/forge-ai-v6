# ADR-P9-01: the desktop shell is a portable folder the user double-clicks, with no installer and no admin rights

Status: **ACCEPTED** 2026-12-10, decided by the builder on the main agent's instruction (the user's "finish" of 20:02 and his
earlier "do the right thing"), under the constraints it was given: nothing to install, nothing that needs administrator rights
on his domain-joined work PC, opened by a double-click, browser-based, free.

## Context

P9 is Windows productization, and its first item was the desktop-shell decision. The machine it has to run on is an HP
ProDesk 400 G7 on a corporate domain, reporting itself as monitored (`docs/LOCAL_MACHINE.md`). Anything that needs elevation,
a machine-wide install, a code-signing certificate, or a hosted origin is out: the user decided on 2026-12-10 that no local
model is installed there, and the same reasoning applies to a desktop runtime.

## Decision

**A portable folder. No installer, no service, no registry, no admin.** The user copies the folder anywhere he can write (his
Documents, a USB stick, a network share he can read) and double-clicks `index.html`. The app opens in his own browser and runs
there, which is what it is built to do: the same `dist/` the browser tests already load over http, loaded from a `file://` URL.

An optional `Forge.cmd` in the same folder does nothing but `start "" "%~dp0index.html"`, so a user who prefers a named icon
gets one without any script host, policy surface or runtime being involved.

### Why not the alternatives

- **An Electron-style portable .exe**: a large unsigned binary, a SmartScreen reputation prompt on first run, its own copy of
  the browser engine, and a second place for the app's storage. It buys nothing here that the browser the machine already has
  does not give.
- **A PWA install into the browser profile**: no admin needed, but it requires a served https origin, which means hosting and
  publishing - excluded by the user's own spec - and the install still lives inside the browser profile.
- **An MSI or any per-machine installer**: needs elevation or writes outside the user's profile, and the user ruled out
  installing software on that PC.
- **A local static server started by a script**: it would give an `http://localhost` origin, which is better for storage, but it
  needs a runtime the machine may not have and a script host its domain policy may block. It stays available as a fallback for
  a machine where the `file://` route fails, and it is not the default.

## What was measured, and on what

`tests/browser/portable-file-url.playwright.mjs` loads the built `dist/index.html` from a `file://` URL in real Chrome, with no
server and without the file-access flag. Measured 2026-12-10 on the Linux test box:

- the page boots: title "Forge - free AI engineer", the nav drew 9 buttons, the chat log drew its first line, `localStorage`
  is available, and there was no uncaught page error;
- one request failed, `vendor/monaco/vs/loader.js`, which the dist check already records as absent by design (the editor falls
  back to a textarea);
- a `fetch` from that `file://` page to a local http origin returned 200, so the browser permits a cross-origin request from a
  file page when the other side allows it;
- the welcome dialog the user sees says what the decision says: the app runs in the browser, with no server and no cost, and
  reaches a free AI model with the user's own key.

## The folder, built

`scripts/portable-folder.mjs` copies `dist/` into `build/Forge-portable/` and writes two text files next to it: `Forge.cmd`
(two lines, `@echo off` then `start "" "%~dp0index.html"`) and `README.txt` (how to run, what it needs, where the work is
kept, how to update, how to remove it, and what to do if a managed PC blocks a local file). Built 2026-12-10: 79 files,
3.5 MB. `tests/portable/portable-folder.test.js` pins the launcher byte for byte and refuses a line that could elevate,
schedule anything, reach the network or name a script host, because "no installer, no admin" is only true while nobody adds
one. The `file://` probe was then run against the built folder itself, not only against `dist/`: same result - it boots,
draws its nav, and the only failed request is the Monaco loader that is absent by design. It was also run from a path holding
both a space and an Arabic folder name (`مساحة عمل/Forge portable`), which is what a user on an Arabic Windows install is
likely to have: it boots the same way, so the folder can live under any name.

## Offline

`tests/browser/portable-offline.playwright.mjs` puts the browser offline before the first navigation and then opens the built
folder. Measured 2026-12-10: the page drew itself in 478 ms with the nav and its first chat line, no uncaught error, and its
status line said "no provider set up (enter keys in Settings)". So the folder opens on a locked-down or disconnected machine
and says something true; it cannot answer a model there, and nothing in the app claims it can.

## Consequences

- **Storage backend.** OPFS is refused from `file://` (measured in `tests/browser/recovery-faults.playwright.mjs` as a
  `SecurityError`, which that probe treats as a supported answer), so a user on the portable route gets the IndexedDB backend.
  The durability work still applies - the flush, the prefix assertion, the loss window - but the OPFS path is not the one a
  `file://` user gets, and no sentence may claim it is.
- **Updates** are replacing the folder. **Uninstalling** is deleting it. Nothing is left behind outside the browser profile.
  Measured (`tests/browser/portable-move.playwright.mjs`): work written in one copy of the folder reads back from the same
  content at a different path with the same browser profile, and reads back empty in a fresh profile - so "your work stays when
  you replace the folder" and "clearing the browser data removes it" are both true. The procedure is in
  `docs/P9_UPDATE_AND_REMOVAL.md`.
- **Diagnostics** are the app's own error records, not OS-level logs. There is no crash reporter and no background process.
- **No signature, no SmartScreen prompt, no execution policy**: no binary and no script is run.

## What is not verified, and where it would fail first

1. **A real cloud call from a `file://` origin.** The local echo proves the browser allows the request; the provider must also
   answer with permissive CORS and accept a `null` origin. Unverified until one real call is made from a file page. If it fails,
   the fallback is the optional localhost route above, not a change to the app.
2. **Windows browsers.** Every measurement here is Linux Chrome. Chrome and Edge on Windows are expected to behave the same;
   that is an expectation, not a measurement.
3. **His domain policy.** Some corporate policies block opening a local `.html` file from disk, or restrict which browser may be
   the default. Only his machine can answer that, and it is the first thing to try there.

## Requirements note (P9's written requirements)

- Windows 10 22H2 or newer, Home or Pro, 64-bit. No GPU needed. No runtime to install: the browser is the runtime.
- Disk: the `dist/` folder as built. RAM: a browser tab.
- Network: the free provider's endpoint only. No CDN, no local server, no telemetry.
- The local-model path stays optional and off (`ADR-P7-10`); it is not a prerequisite for anything P9 ships.
