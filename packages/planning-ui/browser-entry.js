// @ts-check
// Forge V6 planning UI - browser entry. Bundled by scripts/build-v6-core.mjs into core/forge-v6-planning.bundle.js
// (global ForgeV6Planning) so a plain <script> can load the ESM planning packages, including under file://.
import { sha256 } from './sha256.js';
import { createPlanningController } from './controller.js';
import { createPlanningPanel } from './panel.js';

import { scaffoldSite } from '../planning/site-scaffold.js';
import { buildSitePrompt, parseSiteAnswer, modelNameOf } from '../planning/model-site.js';

export { sha256, createPlanningController, createPlanningPanel, scaffoldSite, buildSitePrompt, parseSiteAnswer, modelNameOf };

/**
 * Mount the planning panel into the host element the app provides (#plan-host, falling back to the #t-plan tab).
 * Storage is localStorage when it is usable, otherwise an in-memory map (private mode / blocked storage) - the panel
 * keeps working, it just does not survive a reload. hashOf hashes the editor's in-memory files, so a run's recorded
 * output hashes are real hashes of what Forge holds, not fabricated values.
 * @param {{ window: any, document: any, Forge: any }} deps
 * @returns {{ controller: any, panel: any } | null} null when the app has no plan host (V5 untouched)
 */
export function mountPlanningPanel({ window: win, document: doc, Forge }) {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  const host = doc.querySelector('#plan-host') || doc.querySelector('#t-plan');
  if (!host) return null;

  let storage;
  try {
    const ls = win && win.localStorage;
    if (ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function') {
      storage = { getItem: (/** @type {string} */ k) => ls.getItem(k), setItem: (/** @type {string} */ k, /** @type {string} */ v) => ls.setItem(k, v) };
    }
  } catch { storage = undefined; }
  if (!storage) {
    /** @type {Map<string, string>} */
    const mem = new Map();
    storage = { getItem: (/** @type {string} */ k) => (mem.has(k) ? mem.get(k) : null), setItem: (/** @type {string} */ k, /** @type {string} */ v) => { mem.set(k, String(v)); } };
  }

  const filesOf = () => {
    try {
      const files = Forge && Forge.state && Forge.state.files;
      return files && typeof files === 'object' ? files : {};
    } catch { return {}; }
  };
  // Plan state is a project key: its writes go through the one writer so the saved copy catches up, and a write that does not land
  // throws, as the raw setItem would, because the controller words its own "not saved" line from that.
  const writer = Forge && Forge.storage && typeof Forge.storage.writeText === 'function' ? Forge.storage : null;
  const routed = writer && storage
    ? { getItem: (/** @type {string} */ k) => storage.getItem(k), setItem: (/** @type {string} */ k, /** @type {string} */ v) => { if (writer.writeText(k, v) !== true) throw new Error('the write did not land'); } }
    : storage;
  const controller = createPlanningController({
    storage: routed,
    hash: sha256,
    hashOf: (/** @type {string} */ p) => {
      const files = filesOf();
      return Object.prototype.hasOwnProperty.call(files, p) ? sha256(String(files[p])) : null;
    },
  });
  const panel = createPlanningPanel({ doc, controller });
  panel.mount(host);
  return { controller, panel };
}
