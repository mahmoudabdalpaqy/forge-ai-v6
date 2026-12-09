// D1: the line the person can see. Two of the safety flags stay off for a while yet (the approval floor for ordinary calls and
// the broker), and a flag that is off in the code and unstated in the interface is the worst of both: nothing enforces, and
// nobody knows. So the page states what is actually in force, in one line, all the time.
//
// The rule is a function of two stored values and nothing else: the preset name and the dangerous-tools opt-out. No document, no
// store, no network, so the wording can be tested without a browser. `mountProtectionStatus` draws it and keeps it current.
import { PRESETS, DEFAULT_PRESET, DANGER_OPT_OUT } from './preset.js';

/** The three states the line can report. */
export const LEVELS = Object.freeze(['on', 'partial', 'off']);

const TEXT = {
  on: {
    label: { en: 'Protection: on', ar: 'الحماية: مفعّلة' },
    detail: { en: 'every tool call asks before it runs', ar: 'كل أداة تطلب الإذن قبل أن تعمل' },
  },
  partial: {
    label: { en: 'Protection: partly on', ar: 'الحماية: مفعّلة جزئياً' },
    detail: {
      en: 'tools that run programs or change files on this computer are refused; the rest still run without asking',
      ar: 'الأدوات التي تشغّل برامج أو تغيّر ملفات على هذا الجهاز مرفوضة، والباقي يعمل دون سؤال',
    },
  },
  off: {
    label: { en: 'Protection: off', ar: 'الحماية: متوقفة' },
    detail: { en: 'tool calls run without asking', ar: 'الأدوات تعمل دون سؤال' },
  },
};

/**
 * A visible mark per level, so the three states differ by shape and not only by words: a full circle for on, a half circle for
 * partial, an empty one for off. Shape survives greyscale, a colour blindness, and a screenshot pasted into a chat. The tone is
 * for colour where colour is available; nothing depends on it.
 */
export const MARKS = Object.freeze({
  on: { glyph: '\u25CF', tone: 'ok' },
  partial: { glyph: '\u25D0', tone: 'warn' },
  off: { glyph: '\u25CB', tone: 'off' },
});

/** The mark for one level. An unknown level gets the partial mark: the middle claim, never the reassuring one. */
export function protectionMark(level) {
  return MARKS[level] || MARKS.partial;
}

/**
 * What is actually in force, from the two stored values.
 * `ask-all` is the only preset that asks for every call, so it is the only `on`. `deny-dangerous` (the default) refuses the
 * tools that run programs or change files and lets the rest through, and `safe-auto` is looser still, so both are `partial`.
 * `full-auto` is `off` unless the dangerous tools are still refused, which is the one case where a loose preset is not the whole
 * story: with no opt-out, those tools are refused under every preset, so the line says `partial` rather than `off`.
 * @param {{preset?: string, dangerOptOut?: string}} [stored]
 * @returns {{level: 'on'|'partial'|'off', preset: string, dangerRefused: boolean, label: string, detail: string, text: string}}
 */
export function protectionState(stored = {}) {
  const preset = PRESETS.includes(stored.preset) ? stored.preset : DEFAULT_PRESET;
  const dangerRefused = stored.dangerOptOut !== DANGER_OPT_OUT;
  let level;
  if (preset === 'ask-all') level = 'on';
  else if (preset === 'full-auto' && !dangerRefused) level = 'off';
  else level = 'partial';
  return { level, preset, dangerRefused, label: '', detail: '', text: '' };
}

/**
 * The same state with its words filled in for one language.
 * @param {string} lang
 * @param {{preset?: string, dangerOptOut?: string}} [stored]
 * @returns {{level: 'on'|'partial'|'off', preset: string, dangerRefused: boolean, label: string, detail: string, text: string, mark: {glyph: string, tone: string}}}
 */
export function protectionLine(lang, stored = {}) {
  const state = protectionState(stored);
  const l = lang === 'en' ? 'en' : 'ar';
  const words = TEXT[state.level];
  const label = words.label[l];
  const detail = words.detail[l];
  const mark = protectionMark(state.level);
  return { ...state, label, detail, text: label + ' - ' + detail, mark };
}

/**
 * Draw the line into a root element and keep it there. `read` returns the two stored values each time it is called, so the line
 * follows a settings change without the caller wiring anything.
 * @param {{doc?: any, root: any, read: () => {preset?: string, dangerOptOut?: string}, lang?: string | (() => string)}} input
 * @returns {{draw: () => any}}
 */
export function mountProtectionStatus(input) {
  const { root } = input;
  const lang = () => ((typeof input.lang === 'function' ? input.lang() : input.lang) === 'en' ? 'en' : 'ar');
  const read = () => {
    try {
      const v = typeof input.read === 'function' ? input.read() : input.read;
      return v && typeof v === 'object' ? v : {};
    } catch { return {}; }
  };
  function draw() {
    const line = protectionLine(lang(), read());
    root.setAttribute('data-protection', line.level);
    root.setAttribute('data-tone', line.mark.tone);
    root.setAttribute('dir', 'auto');
    root.setAttribute('title', line.text);
    root.textContent = line.mark.glyph + ' ' + line.label;
    return line;
  }
  return { draw };
}
