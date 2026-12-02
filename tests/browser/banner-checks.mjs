// tests/browser/banner-checks.mjs
// One set of checks for every banner in the page, because they share one shape and fail in the same ways: the lines run together,
// a line runs out of the card, the card leaves the viewport, the page scrolls sideways, the words are the layer's rather than the
// user's, or nothing is on screen at all.
//
// Every failure names the banner and the condition, so the next one tells us where to look without reading the probe. Each probe
// keeps its own reader (the state objects differ: one carries the backend, another the flush code) and passes the same shape here.
//
// state: { present?, visible, text, hint, box, children, scrollX, body? }
// opts:  { id, lang, width, expectedText, words?, forbid?, minHint?, requireText? }

/** The words of a sentence, punctuation removed, for the repeat check below. */
function words(text) {
  return String(text || '').toLowerCase().replace(/[.,;:!?،؛«»"']/g, ' ').split(/\s+/).filter(Boolean);
}

/** A phrase of more than a few words shared by the title and the hint: the user reads the same sentence twice and the fact
 *  arrives late. Three words is the threshold, in both languages. */
function repeatedPhrase(title, hint, size = 3) {
  const t = words(title);
  const h = words(hint).join(' ');
  for (let i = 0; i + size <= t.length; i += 1) {
    const gram = t.slice(i, i + size).join(' ');
    if (h.includes(gram)) return gram;
  }
  return null;
}

export function bannerFailures(state, opts) {
  const { id, lang, width, expectedText, words = [], forbid = [], minHint = 20, requireText = true } = opts;
  const at = `${id} (${lang})`;
  const out = [];
  const push = (m) => out.push(`${at}: ${m}`);
  if (!state) { push('no state was read at all'); return out; }
  if (state.present === false) { push('the node is not in the page'); return out; }
  if (!state.visible) { push('the state is set and nothing is on screen'); return out; }
  if (requireText && state.text !== expectedText) push(`the first line reads ${JSON.stringify(state.text)}; expected ${JSON.stringify(expectedText)}`);
  if (!state.hint || state.hint.length < minHint) push(`the hint line is ${JSON.stringify(state.hint)}`);
  for (const w of words) if (state.hint && !state.hint.includes(w)) push(`the hint does not contain ${JSON.stringify(w)}: ${JSON.stringify(state.hint)}`);
  if (state.body) for (const f of forbid) if (new RegExp(f, 'i').test(state.body)) push(`the page shows ${JSON.stringify(f)}, which is our word and not the user's`);
  const b = state.box;
  if (!b) push('the banner has no box at all');
  else {
    if (b.bottom - b.top < 40) push(`the banner has no real height (${Math.round(b.bottom - b.top)}px)`);
    if (b.left < 0 || b.right > width + 0.5) push(`the banner leaves the ${width}px viewport (${b.left}..${b.right})`);
    const kids = state.children || [];
    for (let i = 0; i < kids.length; i += 1) {
      const c = kids[i];
      if (c.top < b.top - 0.5 || c.bottom > b.bottom + 0.5) push(`line ${i + 1} runs out of the banner (${c.top}..${c.bottom} vs ${b.top}..${b.bottom})`);
      if (c.right > width + 0.5 || c.left < -0.5) push(`line ${i + 1} leaves the viewport (${c.left}..${c.right})`);
      if (i > 0 && kids[i - 1].bottom > c.top + 0.5) push(`lines ${i} and ${i + 1} run together instead of reading as two (${kids[i - 1].bottom} > ${c.top})`);
    }
  }
  const repeated = repeatedPhrase(state.text, state.hint);
  if (repeated) push(`the title and the hint repeat ${JSON.stringify(repeated)}, so the user reads it twice before the fact`);
  if (state.occluded) push('something is drawn over the banner, so the user cannot read it');
  if (state.scrollX > 0) push(`the page scrolls sideways by ${state.scrollX}px`);
  return out;
}

/** One line for the report when nothing failed, so a green run still says what was checked and how tall the banner was. */
export function bannerLine(state, opts) {
  const h = state && state.box ? Math.round(state.box.bottom - state.box.top) : 0;
  const n = state && state.children ? state.children.length : 0;
  return `${opts.id} (${opts.lang}): visible, ${n} separate line${n === 1 ? '' : 's'}, text and hint match, contained, no sideways scroll (${h}px)`;
}
