// The page's entry to the tool runtime: one bundle, two globals.
//   window.ForgeToolStrings - the string table (t, readLang, keys, direction, MESSAGES), so the model port can translate its
//   notice and badge without importing ESM from a classic script.
//   window.ForgeToolRuntime - installToolRuntime and renderPanel, for the mount script.
// Nothing here draws, reads the network, or runs a tool.
import { installToolRuntime, FLAG } from './page-wiring.js';
import { renderPanel, panelText } from './panel.js';
import { t, readLang, keys, direction, MESSAGES, LANGS, DEFAULT_LANG, LANG_KEY } from './strings.js';
import { TOOL_RECORDS } from './records.generated.js';

const root = /** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : {});

root.ForgeToolStrings = Object.freeze({ t, readLang, keys, direction, MESSAGES, LANGS, DEFAULT_LANG, LANG_KEY });
root.ForgeToolRuntime = Object.freeze({ installToolRuntime, renderPanel, panelText, FLAG, LANG_KEY, TOOL_RECORDS });

export { installToolRuntime, renderPanel, panelText, t, readLang, keys, direction, MESSAGES, LANGS, DEFAULT_LANG, LANG_KEY, FLAG, TOOL_RECORDS };
