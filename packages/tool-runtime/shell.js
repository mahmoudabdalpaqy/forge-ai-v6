// The shell's own words: the header, the status line, the tab names, the chat box and the run light.
//
// The rule is the panel's rule: every visible string lives in a table here, in both languages, and the page carries only the
// key on the element plus the English sentence as a no-script fallback. A translation is then a table entry, not a hunt
// through index.html and fifteen app files.
//
// Register: Fusha, like the panel. The chat with the user is Egyptian Arabic; the product's own voice is not, and the register
// test (tests/tool-runtime/shell-strings.test.js) fails on the colloquial markers that slipped into the panel's table.
//
// Kept in Latin on purpose: the product name Forge, the two concept tabs Brains and Factory (the user's own names for his own
// ideas - they are not translated without his word), every tool id, and every technical token.
//
// These are PLAIN TEXT, set with textContent: a provider name and a model name are untrusted text, and a string table is not a
// place to hand anyone an HTML parser.

import { fromTable, LANGS, DEFAULT_LANG, readLang } from './strings.js';

/** Every string the shell draws. `{name}` marks a value filled in at render time. */
export const SHELL_STRINGS = Object.freeze({
  ar: Object.freeze({
    'shell.title': 'Forge - مهندس برمجيات مجاني',
    'shell.mode.discuss': 'مناقشة وتخطيط',
    'shell.mode.architect': 'تصميم خطوة بخطوة',
    'shell.mode.build': 'بناء',
    'shell.new': 'جديد',
    'shell.new.title': 'مشروع جديد',
    'shell.nav.chat': 'محادثة',
    'shell.nav.prev': 'معاينة',
    'shell.nav.code': 'ملفات',
    'shell.nav.brains': 'Brains',
    'shell.nav.factory': 'Factory',
    'shell.nav.skills': 'مهارات',
    'shell.nav.plan': 'خطة',
    'shell.nav.set': 'إعدادات',
    'shell.placeholder': 'أريد موقعًا أو لعبة أو تطبيقًا...',
    'shell.send': 'إرسال',
    'shell.stop': 'إيقاف',
    'shell.providers.available': '{n} من {m} مزوّد متاح',
    'shell.providers.capped': ' · محدود: {list}',
    'shell.providers.until': '{name} حتى {time}',
    'shell.providers.none': 'لا يوجد مزوّد مُعدّ (أدخل المفتاح في الإعدادات)',
    'shell.run': 'التشغيل: {state}',
    'shell.run.working': '🟡 يعمل',
    'shell.run.blocked': '🟠 متوقف بانتظار مزوّد',
    'shell.run.idle': '🟢 خامل',
    'shell.run.interrupted': '🔴 متوقف',
    'shell.auto.on': 'تلقائي: مفعّل',
    'shell.auto.off': 'تلقائي: متوقف',
    'shell.auto.title.on': 'Forge يختار الوضع من كلامك. اضغط للتحويل إلى الاختيار اليدوي.',
    'shell.auto.title.off': 'الاختيار يدوي. اضغط ليدع Forge يختار الوضع.',
    'shell.auto.prefix': 'تلقائي · ',
    'shell.manual.prefix': 'يدوي · ',
    'shell.auto.why': 'السبب: {reason}',
    'shell.auto.why.hand': 'اخترته بنفسك',
    'shell.mode.planning': 'تخطيط',
    'shell.mode.stepByStep': 'خطوة بخطوة',
    'shell.mode.building': 'بناء',
    'shell.mode.spec': 'مواصفة',
    'shell.welcome': 'قل لي ما تريد بناءه. في وضع «المناقشة» أخططه معك خطوة بخطوة، وفي وضع «البناء» أكتب الملفات. ووضع «التصميم» يرسم معك نظامًا أكبر ويعطيك قطعة كود واحدة في كل مرة لتجربتها في محررك. أضف مزوّدًا مجانيًا في الإعدادات أولًا.',
    'shell.chip.works': 'نجح ✓، القطعة التالية',
    'shell.chip.error': 'ظهر خطأ',
    'shell.chip.setup': 'سكربت التثبيت',
    'shell.chip.explain': 'اشرح ببساطة',
    'shell.chip.second': '🤝 رأي ثانٍ',
  }),
  en: Object.freeze({
    'shell.title': 'Forge - free AI engineer',
    'shell.mode.discuss': 'Discuss / plan',
    'shell.mode.architect': 'Architect / step-by-step',
    'shell.mode.build': 'Build',
    'shell.new': 'New',
    'shell.new.title': 'New project',
    'shell.nav.chat': 'Chat',
    'shell.nav.prev': 'Preview',
    'shell.nav.code': 'Files',
    'shell.nav.brains': 'Brains',
    'shell.nav.factory': 'Factory',
    'shell.nav.skills': 'Skills',
    'shell.nav.plan': 'Plan',
    'shell.nav.set': 'Settings',
    'shell.placeholder': 'I want a website / game / app...',
    'shell.send': 'Send',
    'shell.stop': 'Stop',
    'shell.providers.available': '{n} of {m} providers available',
    'shell.providers.capped': ' · capped: {list}',
    'shell.providers.until': '{name} until {time}',
    'shell.providers.none': 'no provider set up (enter keys in Settings)',
    'shell.run': 'Run: {state}',
    'shell.run.working': '🟡 working',
    'shell.run.blocked': '🟠 blocked (waiting for a provider)',
    'shell.run.idle': '🟢 idle',
    'shell.run.interrupted': '🔴 interrupted',
    'shell.auto.on': 'Auto: ON',
    'shell.auto.off': 'Auto: OFF',
    'shell.auto.title.on': 'Forge picks the mode from what you write. Tap to switch to manual.',
    'shell.auto.title.off': 'Manual mode. Tap to let Forge pick the mode.',
    'shell.auto.prefix': 'Auto · ',
    'shell.manual.prefix': 'Manual · ',
    'shell.auto.why': 'Why: {reason}',
    'shell.auto.why.hand': 'you chose it by hand',
    'shell.mode.planning': 'Planning',
    'shell.mode.stepByStep': 'Step by step',
    'shell.mode.building': 'Building',
    'shell.mode.spec': 'Spec',
    'shell.welcome': 'Tell me what you want to make. In "Discuss" mode I plan it with you step by step. Switch to "Build" and I write the files. "Architect" mode designs a bigger system with you and gives you one piece of code at a time to test in your own editor. Add a free provider in Settings first.',
    'shell.chip.works': 'It works ✓, next piece',
    'shell.chip.error': 'I got an error',
    'shell.chip.setup': 'Setup script',
    'shell.chip.explain': 'Explain simply',
    'shell.chip.second': '🤝 Second opinion',
  }),
});

/** Every key in both languages, sorted. */
export function shellKeys() {
  return Object.freeze(Object.keys(SHELL_STRINGS[DEFAULT_LANG]).sort());
}

/**
 * One shell string, formatted by the same code the panel's table uses. An unknown key throws, for the same reason: a key echoed
 * to a person hides the bug.
 * @param {string} lang @param {string} key @param {Record<string, unknown>} [params] @returns {string}
 */
export function shellT(lang, key, params) {
  return fromTable(SHELL_STRINGS, lang, key, params);
}

/**
 * Draw the shell in `lang`: every element carrying `data-i18n` gets the table's text, `data-i18n-placeholder` its placeholder and
 * `data-i18n-title` its title, and the document's own language attribute follows. The text already in the page is the English
 * sentence a page without this script still reads; once this runs, the table is the only source.
 *
 * `dir` is deliberately NOT touched: the shell's layout is left-to-right today, and mirroring the whole app is a layout change,
 * not a strings change. Arabic text inside a left-to-right page still reads correctly, because each run has its own direction.
 * @param {any} doc @param {string} [lang] @returns {{lang: string, filled: number}}
 */
export function applyShell(doc, lang) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.querySelectorAll !== 'function') throw new Error('shell: a document is required');
  const lg = LANGS.includes(String(lang)) ? String(lang) : DEFAULT_LANG;
  let filled = 0;
  const setText = (node, key) => {
    if (!node) return;
    const text = shellT(lg, key);
    if (node.textContent !== text) node.textContent = text;
    filled += 1;
  };
  for (const node of d.querySelectorAll('[data-i18n]')) setText(node, node.getAttribute('data-i18n'));
  for (const node of d.querySelectorAll('[data-i18n-placeholder]')) {
    if (typeof node.setAttribute === 'function') node.setAttribute('placeholder', shellT(lg, node.getAttribute('data-i18n-placeholder')));
    filled += 1;
  }
  for (const node of d.querySelectorAll('[data-i18n-title]')) {
    if (typeof node.setAttribute === 'function') node.setAttribute('title', shellT(lg, node.getAttribute('data-i18n-title')));
    filled += 1;
  }
  const root = d.documentElement;
  if (root && typeof root.setAttribute === 'function' && root.getAttribute('lang') !== lg) root.setAttribute('lang', lg);
  try { d.title = shellT(lg, 'shell.title'); } catch { /* a document without a title is not an error */ }
  return Object.freeze({ lang: lg, filled });
}

/** The language the page is set to, read from the one stored key. */
export function shellLang(store) {
  return readLang(store);
}
