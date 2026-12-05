# Forge desktop helper and Tools panel

Development preview. Not yet tested on Mahmoud's Windows laptop. No paid service or API key is needed for the helper itself. Model providers have their own limits and privacy terms.

## Start on Windows

1. Extract the Forge package to a folder you own, then double-click `launcher\Forge-Start.cmd`. It prepares Node.js for your user if it is missing (no admin), asks before any large download, lets you pick the project folder in a dialog and starts the helper. No terminal commands are needed.
2. Pick the project folder in the dialog that opens (create a new empty one, for example `forge-projects`).
3. Developers only: the launcher runs `node helper/forge-helper.cjs --root <folder>`; you can run that yourself from a source checkout.

4. Keep the helper window open. It prints a six-digit pairing code. Open Forge, choose **Tools > Computer**, and enter that code. Do not share it.
5. The Computer page shows the allowed folder and detected programs. A detected program is not proof that a whole project builds successfully.
6. Start with a disposable demo. Commands are approved in the helper's own terminal window by default: read the program, arguments and working folder there before answering. If you started the helper with `--approve ui` (weaker, see below), review and answer in **Tools > Approvals** instead. Close the terminal to stop the helper.

The default port is 8765. The helper listens on `127.0.0.1`, not the LAN. Its allowed browser origin is restricted. For a local Forge preview on a different origin, explicitly add that origin when starting the helper:

```powershell
node helper/forge-helper.cjs --root "C:\forge-projects" --origin "http://127.0.0.1:3000"
```

Use only origins you control. An origin is the scheme and host plus optional port, not a full page path.

## What is built

- Browser tools for text, code, JSON, SVG and small utilities.
- Computer presets for files, Git, Python, Node, C/C++, C#, Rust, Go and Godot. Their programs must be installed separately.
- Four deterministic game starter templates: browser canvas, Godot 4, pygame and CMake C++. They are templates, not evidence of an AI model building a game autonomously.
- A tool loop and 14 specialist roles. These are different prompts and allowed tools, often using the same model. They are not 14 independent expert systems. Each role can use model quota.
- A Skills tab for registry entries, dependencies, proficiency evidence, a simple local-model text-check lab and JSON packages. A text match is not proof of programming ability. Session lab test definitions are not persisted.

There are 82 registered tools in this development tree. Registration is not end-to-end verification. Availability depends on browser permissions, installed programs, model settings and the project.

## Ask and Act

The tool loop is off by default. Enable it in **Tools > Settings** only after pairing and testing the helper. Ask mode permits reads; Act mode also permits write/run tools. A command still needs approval. Reads and file writes are not individually command-approved. Only grant a project folder whose contents you are comfortable exposing to Forge and the selected model.

Files written through the helper have backups and can be undone from **Files changed**. Backups do not cover every possible effect of an approved program: a compiler, test, Git command or script may create, alter, upload or delete files. An approved program runs with your account's permissions. The folder jail is not an operating-system sandbox for child processes. Use a separate non-admin account or container for untrusted projects. Denying shells and sensitive filenames reduces risk but does not make arbitrary code safe.

The helper's operation log is under the user's `.forge-helper` directory. It masks common secret patterns, but masking is not a guarantee. Do not put secrets into commands, source, prompts or screenshots.

## Phone access

On a phone, `localhost` means the phone, not the laptop. Phone-to-laptop access has not been tested. Do not expose the helper directly to the internet or forward its port. A private HTTPS connection such as a carefully configured Tailscale Serve setup is a separate advanced step. It requires an account the owner creates, access controls, the correct allowed origin and explicit host configuration. No account is created by Forge.

The client accepts loopback URLs or HTTPS `*.ts.net` URLs. That allowlist alone does not prove the remote machine is trusted. Pair only with your own laptop. Browser local-network permission or mixed-content rules can still block access.

## Review notes (2026-11-30)

Fixed after a code review, each with a regression test in `tests/helper/helper-fixes.test.js`:

- Files whose names start with `..` (for example `..notes.txt`) were refused as if they escaped the folder.
- A missing path outside the allowed folders answered 404 while an existing one answered 403, which let a caller probe for files. Both answer 403 now.
- Writing anything inside `.git` is blocked. Before, a written `.git/hooks/pre-commit` would run later when you approved a harmless-looking `git commit`.
- Command arguments starting with a backslash or `\\server\share`, and values such as `--require=/etc/passwd`, were not checked against the allowed folders.
- The log could silently drop a line when a field looked like a secret. Values are masked first now.
- Windows: `npm` and `npx` are `.cmd` launchers that cannot be started without a shell. The helper now runs the bundled `npm-cli.js` with `node.exe`. This is not tested on a real Windows machine.
- `cargo check`, `cargo clippy` and `npm audit` were labelled read-only. They run project build scripts or use the network, so they now need Act mode.

Approval happens in the helper terminal window by default. The optional `--approve ui` mode moves approval into the Forge page, but it is weaker: the page holds the same token that approves, so any script running in the page could approve its own command. Use ui mode only for the disposable demo, never for projects you do not fully trust. ui mode is a convenience, not a security boundary.

Git safety: the helper refuses to run git in a repository whose own config can execute code (aliases that redefine the command, core.fsmonitor, core.pager, diff textconv, filter drivers, core.hooksPath, include/includeIf chains, rewritten network settings for remote commands), and it neutralizes core.fsmonitor and core.pager through environment config when spawning git. `git -c`/`--config`/`--git-dir`/`--work-tree` style options are refused. Repositories with active hook files get a visible warning at approval time. This covers repository-shipped config; it does not make running approved programs in an untrusted project safe in general.

Wrong tokens only get a plain 401 and never lock the helper; only repeated wrong pairing codes lock it (restart to pair again).

## Review notes (2026-11-30, round 2)

Fixed after a second code review, each with a regression test in `tests/helper/helper-safety.test.js`:

- Two commands waiting for approval each opened their own prompt on the same terminal input, so one typed `y` approved both. Terminal approval now admits one waiting command at a time (a second one is refused until you answer), prompts are shown strictly one after another, and a command cancelled while waiting can never be run by a late answer. Unanswered approvals expire after 15 minutes. Only one command runs at a time in every mode; a second start is reported as "not started" instead of running side by side.
- Commands that run project-defined code (`npm test`/`npm run`, `make`, `cargo build`/`run`/`test`/`check`, `dotnet build`/`run`/`test`, `pytest`) now carry a visible warning at approval time, because the AI may have edited the project files they execute. The warning cannot be skipped by `--allow`.
- A command that echoes text from earlier tool output, or runs a file the AI wrote in this session, is flagged as "requested because of text found in a page or file". This provenance flag is a heuristic hint for the person approving, not a security boundary: it can miss disguised requests and it never blocks by itself.
- On Windows, names with a trailing dot or space resolve to the same file (`config.` is `config`). Protected-name checks now compare names the way Windows resolves them, and reserved device names (CON, NUL, COM1 and friends) are refused. Not yet verified on a real Windows machine.
- The Vite dev server now binds to `127.0.0.1` instead of all network interfaces.

## Kill switches

These are local browser settings. Set them through Tools where available, or via the browser console for testing:

- `forge.tools=off`: disables all tools and hides the panel after reload.
- `forge.tools.<group>=off`: disables a group.
- `forge.tool.<id>=off`: disables a specific tool.
- `forge.agent=off`: disables the model tool loop (default).
- `forge.skillsui=off`: hides the Skills tab after reload.

Closing the helper is the fastest way to stop new computer operations. It does not undo effects of commands already run.

## Tests and remaining limits

At this preview: 131 Node tests pass, including security/path/approval checks and Skills UI tests. Two browser/helper integration suites pass: 15 checks for the optional in-page approval mode and 13 for the default terminal approval mode. The C++ starter was configured, built, tested with CTest and played on Linux; Python starter files compiled and their logic tests ran with a small pygame stand-in; JavaScript syntax and the canvas game's movement/score were checked in real Chrome.

Not verified: Windows/MSVC, real Godot or pygame rendering, every installed-program preset, phone-to-laptop access, a real AI model driving the new tool loop or specialist team, or the Skills lab with a real local model. Mock tests are not evidence that those paths work on your machine.

Run locally:

```sh
npm test
node scripts/check-syntax.mjs
# Optional, after installing playwright-core in your test environment:
node tests/browser-optional/tools-e2e.cjs
```

## Optional Aider companion

The separate Windows package is an optional terminal coding tool, not a replacement for Forge and not behind Forge's approval guard. Its Gemini launcher uses an explicitly named model and asks for a key locally on every run. Its optional FreeLLMAPI launcher talks only to a user-installed loopback server and lets the user select a fixed ready model. Never enter a provider key in a chat. Do not enable billing or attach a card for this free-only setup.

Official references checked November 30, 2026:

- Aider Gemini: https://aider.chat/docs/llms/gemini.html
- Aider OpenAI-compatible endpoints: https://aider.chat/docs/llms/openai-compat.html
- Aider options: https://aider.chat/docs/config/options.html
- Gemini pricing: https://ai.google.dev/gemini-api/docs/pricing
- Gemini billing: https://ai.google.dev/gemini-api/docs/billing
- Gemini deprecations: https://ai.google.dev/gemini-api/docs/deprecations
- FreeLLMAPI (personal experiments, not production): https://github.com/tashfeenahmed/freellmapi
