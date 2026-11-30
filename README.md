<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/e7fda47b-564f-40c4-8c70-9f0a0ce75995

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. No `.env` file is needed. The app is static and does not read `GEMINI_API_KEY`; enter model provider keys yourself in **Settings** inside Forge.
3. Run the app:
   `npm run dev` (serves on http://127.0.0.1:3000)
4. To use the desktop helper with this local server, start the helper with `--origin http://127.0.0.1:3000` (see DESKTOP-TOOLS.md).

## Forge desktop development preview

The additive desktop helper, Tools panel, specialist roles, game starter templates and Skills UI are documented in [DESKTOP-TOOLS.md](DESKTOP-TOOLS.md). These additions are a development preview, not a verified Windows release. The guide separates registered tools from paths tested with real programs, covers pairing and approvals, and explains the security limits.
