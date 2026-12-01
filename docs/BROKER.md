# Tool broker (P4 slices 5-6)

Off by default. V5 behaviour is unchanged until you turn it on.

On (browser console on the app page): `Forge.broker.enable()`. Off: `Forge.broker.disable()`. State is the localStorage key `forge.broker.enforce` (`on` / `off`). `Forge.broker.status()` shows how many of the registered tools the current grants allow.

When on, every tool call is refused unless the guard has granted the matching permission to the identity `forge.tools`: `file.read` for read tools, `file.write` for write tools, `terminal.execute` for run tools. Grant with `Forge.broker.grant('file.read')`. Nothing is granted by default, so on-mode starts at 0 allowed. Only these three permissions can be granted through this path.

The check sits inside each tool's own `run`, wrapped when the tool registers, so `Forge.tools.run`, `Forge.tools.get(id).run` and a `run` reference captured earlier all reach it.

Limits: the grant is per risk class, not per tool. A tool registered before `core/forge-broker.js` loads would not be wrapped (none today; index.html loads the broker first). There is no UI for the flag. The wired-on case is tested with a probe tool and a real V5 tool; it has not been exercised against the live tool backends.
