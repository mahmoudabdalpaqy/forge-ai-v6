# Which cloud model names answer

Probed on 2026-12-10 against a live free-tier key (`generativelanguage.googleapis.com/v1beta`), because the app's
default name had stopped working and nothing said so.

| Name | Result on 2026-12-10 |
|---|---|
| `gemini-2.0-flash` | **HTTP 404** - "This model models/gemini-2.0-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite." |
| `gemini-2.5-flash` | **HTTP 404** - "no longer available to new users" |
| `gemini-flash-latest` | HTTP 503 - "This model is currently experiencing high demand" |
| `gemini-3.5-flash` | HTTP 200, answered |
| `gemini-3.5-flash-lite` | HTTP 200, answered |
| `gemini-3.1-flash-lite` | listed as usable by the models endpoint; not probed with a completion |

The key listed 50 models that support `generateContent`. `gemini-3.8-flash` and `gemini-3.6-flash`, which the app's own
preference list (`app6.js`) names first, did not appear in the first 25 names returned; they were not probed, so they are
unverified rather than known dead.

What this changed:
- `packages/model/online-adapters.js`: `DEFAULT_ONLINE_MODEL` is now `gemini-3.5-flash`, and a 404 (or the provider's
  "no longer available to new users" sentence) is reported as "this model name is dead for this key" instead of as a
  connection problem.
- `scripts/agent/cloud.mjs`: `CLOUD_MODELS` is an ordered list tried in order - `gemini-3.5-flash`,
  `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` - a run reports the name that actually answered, and when every name
  is dead the error names each one with the provider's sentence and the names that answered on the date above. The rows
  (`file-row.mjs`, `game-row.mjs`) use that list unless `--cloud-model` or `FORGE_CLOUD_MODEL` names one.

Re-probe before trusting this table: names are retired without notice, and the date above is the only thing that makes
the table a measurement rather than a memory.
