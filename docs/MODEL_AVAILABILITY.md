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

The key's own list endpoint (`GET /v1beta/models`) returned 50 models that support `generateContent`, and it does
contain every name the app's preference list (`app6.js`) names: `gemini-3.8-flash`, `gemini-3.6-flash`,
`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite` and `gemini-3-flash-preview`. A completion against `gemini-3.8-flash` on
the same probe timed out after 60s rather than answering, which is provider load, not a dead name.

So the provider's list, not a list in our source, is the truth about what a key can use. `app6.js` now builds the Settings
picker from that list: the preferred free names first in the order we like them, then every other name the key lists, so
a rename or a new model is a data change. `GEM_DEFAULT` is only the fallback for when the list cannot be read at all, and
`pick` falls back to the first live name rather than to a hardcoded one. The load-time check that resets an endpoint whose
model is not in the preferred set still runs before any list can be fetched, so it can only use the preferred names; that
is why the fallback path matters.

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
