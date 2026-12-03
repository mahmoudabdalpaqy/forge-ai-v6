// @ts-check
// The Steps-move panel: draws what the fold launcher says and decides nothing. One sentence is always on screen. A button exists only
// for an action the launcher's view listed AND gave a label for; an unknown state, a read error or a launcher that throws draws the
// sentence and no button. The warning and the backup cost are drawn above the buttons, before any move can be started. The page layout
// stays left-to-right; each text line carries dir="auto" so Arabic reads right to left inside its own line.
import { shellT } from '../tool-runtime/shell.js';

/** @param {string} lang @param {string} key */
const say = (lang, key) => { try { return shellT(lang === 'en' ? 'en' : 'ar', key); } catch { return ''; } };

/**
 * @param {{doc: Document, root: HTMLElement, launcher: any, lang?: string | (() => string), onChange?: () => void}} input
 * @returns {{draw: () => Promise<any>}}
 */
export function mountFoldPanel(input) {
  const { doc, root, launcher } = input;
  const lang = () => (typeof input.lang === 'function' ? input.lang() : input.lang) === 'en' ? 'en' : 'ar';
  let busy = false;
  /** @param {string} tag @param {string} cls @param {string} text */
  const line = (tag, cls, text) => { const el = doc.createElement(tag); el.className = cls; el.setAttribute('dir', 'auto'); el.textContent = text; return el; };

  async function draw(resultSentence) {
    let v = null;
    try { v = launcher ? await launcher.view() : null; } catch { v = null; }
    root.textContent = '';
    root.setAttribute('data-fold-panel', 'on');
    const sentence = v && typeof v.sentence === 'string' && v.sentence ? v.sentence : say(lang(), 'shell.steps.state.unreadable');
    root.appendChild(line('p', 'fold-sentence', sentence));
    root.setAttribute('data-state', v && v.state != null ? String(v.state) : 'none');
    if (v && v.warning) root.appendChild(line('p', 'fold-warning', v.warning));
    if (v && v.cost) root.appendChild(line('p', 'fold-cost', v.cost));
    const actions = v && Array.isArray(v.actions) ? v.actions : [];
    for (const name of actions) {
      const label = v.labels && typeof v.labels[name] === 'string' ? v.labels[name] : '';
      if (!label) continue; // no words, no button
      const b = doc.createElement('button'); b.type = 'button'; b.className = 'fold-action'; b.setAttribute('data-action', name); b.textContent = label;
      b.addEventListener('click', async () => {
        if (busy) return; busy = true; b.disabled = true;
        let said = '';
        try {
          const out = await launcher.act(name, { seenSum: v.seenSum });
          said = out && typeof out.sentence === 'string' ? out.sentence : '';
        } catch { said = say(lang(), 'shell.launcher.refuse.failed'); }
        busy = false;
        try { if (typeof input.onChange === 'function') input.onChange(); } catch { /* a redraw elsewhere must not lose this one */ }
        await draw(said);
      });
      root.appendChild(b);
    }
    if (resultSentence) root.appendChild(line('p', 'fold-result', resultSentence));
    return v;
  }
  return { draw };
}
