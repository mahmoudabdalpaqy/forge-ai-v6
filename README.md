<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Forge AI V6

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/e7fda47b-564f-40c4-8c70-9f0a0ce75995

## Run Locally

**Prerequisites:** none to install by hand. `launcher\Forge-Start.cmd` (double-click) installs what is missing for the current user only, with no admin rights: a pinned Node.js, and on request Ollama and a local model. Every download is checked against a SHA-256 pinned in the script, and any download over 1 GB (Ollama about 1.7 GB, models about 1.9 or 4.7 GB) is announced first and can be declined.

Honest status of that launcher: it was run on a windows-latest runner with Node and Git removed from PATH (bootstrap-windows workflow). That runner account is an administrator, so "works without admin" is by design in the code (writes only under %LOCALAPPDATA%\Forge and %TEMP%, zip files not installers), not shown by a test. Dialogs, a proxy or blocked download, antivirus and a real laptop are not exercised.

Developers working on the source use `npm install` and `npm run dev` below.


1. Install dependencies:
   `npm install`
2. No `.env` file is needed. The app is static and does not read `GEMINI_API_KEY`; enter model provider keys yourself in **Settings** inside Forge.
3. Run the app:
   `npm run dev` (serves on http://127.0.0.1:3000)
4. To use the desktop helper with this local server, start the helper with `--origin http://127.0.0.1:3000` (see DESKTOP-TOOLS.md).

## Opening `index.html` straight from disk (`file://`)

Double-clicking `index.html` opens the app from a `file://` page. The editor and the cloud providers you reach over HTTPS work that way. Two things do not, and no setting in Forge changes it, because the limit is the browser and the other program, not this app:

- **Ollama (and LM Studio) refuse the request.** A `file://` page sends `Origin: null`, and Ollama accepts cross-origin requests only from `127.0.0.1` and `0.0.0.0` unless it is started with extra origins allowed through `OLLAMA_ORIGINS`. So the local model has to be told to accept that origin, for example by setting `OLLAMA_ORIGINS` before `ollama serve`. `OLLAMA_ORIGINS=*` accepts every origin, which is wider than this needs. Without it Ollama rejects the call and Forge reports a connection failure; that refusal comes from Ollama.
- **The desktop helper and `/machine` cannot work.** The helper is a local server the page talks to over HTTP with a paired token. A `file://` page has no origin to pair with and no served address to call, so the Tools panel and everything that runs on the PC stay unavailable.

To use the helper, the toolchains or a local model without changing Ollama's settings, serve the folder instead: `npm run dev` (http://127.0.0.1:3000), and start the helper with `--origin http://127.0.0.1:3000`. That is the supported way to use them today.

## Forge desktop development preview

The additive desktop helper, Tools panel, specialist roles, game starter templates and Skills UI are documented in [DESKTOP-TOOLS.md](DESKTOP-TOOLS.md). These additions are a development preview, not a verified Windows release. The guide separates registered tools from paths tested with real programs, covers pairing and approvals, and explains the security limits.

## Node version

Everything here runs on Node 22: `package.json` declares `engines.node >= 22.13`, every workflow under `.github/workflows` uses `node-version: 22`, and the Windows launcher installs its own pinned Node. One version everywhere on purpose. The suite starts child processes and real HTTP servers, so a version difference between a laptop and CI turns into timing or availability failures that read like code bugs.

The `>= 22.13` floor is the version this repo already declared, and it is the version npm enforces. Nothing here has been run on Node 20 or lower, so 22 is the supported version and anything below it is untested, not known to work.
