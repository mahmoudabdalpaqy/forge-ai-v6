# Tool broker (P4 slices 5-6)

Off by default. V5 behaviour is unchanged until you turn it on.

On (browser console on the app page): `Forge.broker.enable()`. Off: `Forge.broker.disable()`. State is the localStorage key `forge.broker.enforce` (`on` / `off`). `Forge.broker.status()` shows how many of the registered tools the current grants allow.

When on, every tool call is refused unless the guard has granted the matching permission to the identity `forge.tools`: `file.read` for read tools, `file.write` for write tools, `terminal.execute` for run tools. Grant with `Forge.broker.grant('file.read')`. Nothing is granted by default, so on-mode starts at 0 allowed. Only these three permissions can be granted through this path.

The check sits inside each tool's own `run`, wrapped when the tool registers, so `Forge.tools.run`, `Forge.tools.get(id).run` and a `run` reference captured earlier all reach it.

## What this is and is not

This is a **policy tripwire, not a security boundary**. Everything runs in the same page: any code in the page (including a script the app loads, or anyone at the console) can call `Forge.broker.grant(...)`, `Forge.broker.enable()`, `Forge.broker.disable()`, or write the `forge.broker.enforce` flag directly. The broker makes a tool call visible and refusable under a policy; it cannot stop code that is determined to go around it. It is worth having because it puts one decision point in front of the registry and makes bypasses testable, not because it isolates anything.

## Limits

- The grant is per risk class, not per tool: `file.read` admits every tool with `risk: 'read'`, including network reads such as `github.*`, `wiki.*` and `npm.info`, which are not file reads at all. Granting `file.read` to use one local read tool also opens those.
- A tool registered before `core/forge-broker.js` loads would not be wrapped (none today; index.html loads the broker first).
- There is no UI for the flag.
- The wired-on case is tested with a probe tool and a real V5 tool in the test runtime. **No real tool backend has been exercised under the broker** - no network call, no helper call, no file actually written.
