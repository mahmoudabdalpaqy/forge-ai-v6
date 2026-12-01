// P7 slice 10(d): the strings the tool panel, the badge and the notice use, in Arabic and English. The user's answer
// (2026-12-01 18:14, +201131579463): "عربي وانجليزي حسب الاختيار" - Arabic and English, by choice - so every key exists in both,
// Arabic is the default, and a key that exists in one language only fails the test.
//
// These are PLAIN TEXT. Set them with textContent, never innerHTML: the values filled in are untrusted (a host name, a provider
// or model name, a tool description), and a string table is not a place to hand anyone an HTML parser.
//
// The shell has no language mechanism to reuse: index.html is lang="en" and its strings are English literals. This module is the
// smallest thing that can carry both languages: a flat key table, a reader for the stored choice, and a formatter. It draws
// nothing and touches no DOM.

/** The languages, in the order a picker shows them. */
export const LANGS = Object.freeze(['ar', 'en']);
/** Arabic first: the app is Arabic-first and the user reads both. */
export const DEFAULT_LANG = 'ar';
/** The stored choice. Read the same way the model port reads its mode: one key, one place. */
export const LANG_KEY = 'forge.ui.lang';

/** Writing direction per language, for whatever draws the panel. */
export const DIRECTION = Object.freeze({ ar: 'rtl', en: 'ltr' });

/**
 * Every user-visible string. Plain words in both languages: no internal codes, no jargon, nothing a person would have to be
 * told how to read. `{name}` marks a value filled in at render time.
 */
export const MESSAGES = Object.freeze({
  ar: Object.freeze({
    'panel.title': 'الأدوات',
    'panel.tab': 'قائمة الأدوات',
    'panel.enabled': '{enabled} من {total} أداة مفعّلة',
    'panel.tier': 'النوع',
    'panel.tier.builtin': 'مدمجة',
    'panel.tier.imported': 'مضافة',
    'panel.risk': 'الخطورة',
    'panel.risk.read': 'قراءة',
    'panel.risk.write': 'كتابة',
    'panel.risk.run': 'تشغيل',
    'panel.network': 'الشبكة',
    'panel.network.hosts': 'تتصل بـ {hosts}',
    'panel.network.none': 'بدون شبكة',
    'panel.whatWasSent': 'ما أُرسل للنموذج',
    'panel.sentCount': 'عدد الأدوات المُرسلة: {count}',
    'panel.notSent.limit': '{id} - لم تُرسل: الحد الأقصى {max}',
    'panel.notSent.budget': '{id} - لم تُرسل: المساحة لا تكفي',
    'panel.notSent.notRelevant': '{id} - لم تُرسل: لا علاقة لها بالطلب',
    'panel.attempts': 'محاولات الشبكة',
    'panel.attempt.allowed': 'تم الاتصال',
    'panel.attempt.denied': 'مرفوض',
    'badge.online': 'الرد جاي من {provider} أونلاين',
    'panel.close': 'إغلاق',
    'fixloop.title': 'محاولات الإصلاح',
    'fixloop.attempt': 'المحاولة {n} من {max}',
    'fixloop.stopped.pass': 'نجح',
    'fixloop.stopped.max': 'وصلنا {max} محاولات والمشكلة لسه موجودة',
    'fixloop.stopped.repeated': 'نفس المشكلة رجعت، فوقفنا',
    'fixloop.stopped.budget': 'خلص الوقت المخصص للمحاولات',
    'fixloop.stopped.inconclusive': 'مش عارفين نقيس النتيجة، فوقفنا',
    'fixloop.refused.noModel': 'مفيش موديل متاح يقترح إصلاح',
    'fixloop.stillFailing': 'لسه فاشل: {ids}',
    'fixloop.changes.kept': 'التعديلات اللي اتعملت لحد دلوقتي لسه في مكانها',
    'fixloop.offer': 'أحاول أصلحها؟ ده هيشغّل المشروع عشان يتأكد',
    'fixloop.offerAction': 'أصلحها',
    'fixloop.refused.withReason': 'الإصلاح اترفض: {reason}',
    'fixloop.unavailable': 'الإصلاح التلقائي مش جاهز هنا: {why}',
    'snap.step': 'نسخة قبل الخطوة {n}',
    'snap.restore.files': 'رجّع الملفات',
    'snap.restore.conversation': 'رجّع المحادثة',
    'snap.restore.both': 'رجّع الاتنين',
    'snap.refused.changed': 'الملف ده اتغيّر بعد النسخة، فسِبناه',
    'snap.refused.deleted': 'الملف ده اتمسح بعد النسخة، فمش هنجيبه تاني',
    'snap.refused.created': 'الملف ده اتعمل جوه الخطوة نفسها، فسِبناه',
    'snap.removed': 'اتشال {count} ملف كانت الخطوة عملتهم',
    'snap.removed.one': 'اتشال ملف واحد كانت الخطوة عملته',
    'snap.removed.two': 'اتشالوا ملفين كانت الخطوة عملتهم',
    'snap.removed.few': 'اتشالوا {count} ملفات كانت الخطوة عملتهم',
    'snap.incomplete': 'النسخة دي مش كاملة: {paths}',
    'snap.dropped': 'اتشال من المحادثة {count} رسالة',
    'snap.dropped.one': 'اتشالت رسالة واحدة من المحادثة',
    'snap.dropped.two': 'اتشالت رسالتين من المحادثة',
    'snap.dropped.few': 'اتشالت {count} رسايل من المحادثة',
    'snap.returned': 'رجعت {count} رسالة لمكانها',
    'snap.returned.one': 'رجعت رسالة واحدة لمكانها',
    'snap.returned.two': 'رجعت رسالتين لمكانهم',
    'snap.returned.few': 'رجعت {count} رسايل لمكانهم',
    'snap.title': 'الرجوع لنسخة خطوة',
    'snap.undo': 'تراجع عن الترجيع',
    'snap.done.restored': 'اترجّع {count} ملف',
    'snap.done.restored.one': 'اترجّع ملف واحد',
    'snap.done.restored.two': 'اترجّعوا ملفين',
    'snap.done.restored.few': 'اترجّعت {count} ملفات',
    'snap.done.nothing': 'مفيش حاجة اتغيّرت',
    'snap.failed': 'الترجيع ماحصلش',
    'snap.refusedLine': 'الملف {path}: {why}',
    'snap.none': 'مفيش خطوة متسجلة لسه',
    'snap.unavailable': 'النسخ مش متاح في المتصفح ده',
    'snap.refused.noSnapshot': 'مفيش نسخة محفوظة للخطوة دي',
    'snap.refused.notCaptured': 'النسخة دي مش كاملة، فالملف ده مش فيها',
    'snap.refused.inFlight': 'في خطوة شغالة دلوقتي، استنى تخلص',
    'snap.refused.noBoundary': 'مش عارفين المحادثة كانت واقفة فين وقت النسخة',
    'snap.refused.boundaryMissing': 'الرسالة اللي كانت بداية الخطوة مش موجودة في المحادثة',
    'snap.refused.noConversation': 'النسخة دي مش فيها رسايل المحادثة، فمش هنقدر نرجّعها',
    'snap.refused.notRecorded': 'الخطوة دي ماحدناش فيها الملفات اللي كتبتها، فمش هنلمس حاجة',

    'notice.close': 'إغلاق',
    'notice.title': 'الرد ده جاي من برّه جهازك',
    'notice.cause.down': 'الموديل المحلي مش شغال دلوقتي، فالتطبيق حوّل للرد أونلاين.',
    'notice.cause.onlineOnly': 'التطبيق متظبط إنه يجاوب أونلاين على طول.',
    'notice.body': '{cause} الرد ده جاي من {provider} أونلاين.\n\nاللي بيتبعت: كلامك، والمحادثة كلها لحد دلوقتي، ومحتوى ومسارات الملفات اللي المهمة دي قرأتها، ووصف الأدوات اللي النموذج شافها.\n\nاللي مش بيتبعت: مفاتيح الـ API، ولا أي بيانات دخول، ولا أي حاجة برّه المحادثة دي.\n\nالنسخة المجانية: ممكن المزوّد يستخدم اللي بتبعته لتحسين خدماته.',
  }),
  en: Object.freeze({
    'panel.title': 'Tools',
    'panel.tab': 'Tool list',
    'panel.enabled': '{enabled} of {total} enabled',
    'panel.tier': 'Type',
    'panel.tier.builtin': 'built in',
    'panel.tier.imported': 'added',
    'panel.risk': 'Risk',
    'panel.risk.read': 'read',
    'panel.risk.write': 'write',
    'panel.risk.run': 'run',
    'panel.network': 'Network',
    'panel.network.hosts': 'reaches {hosts}',
    'panel.network.none': 'no network',
    'panel.whatWasSent': 'What was sent to the model',
    'panel.sentCount': 'Tools sent: {count}',
    'panel.notSent.limit': '{id} - Not sent: the limit is {max}',
    'panel.notSent.budget': '{id} - Not sent: no room left',
    'panel.notSent.notRelevant': '{id} - Not sent: not related to the request',
    'panel.attempts': 'Network attempts',
    'panel.attempt.allowed': 'connected',
    'panel.attempt.denied': 'refused',
    'badge.online': 'Answered online by {provider}',
    'panel.close': 'Close',
    'fixloop.title': 'Fix attempts',
    'fixloop.attempt': 'Attempt {n} of {max}',
    'fixloop.stopped.pass': 'passed',
    'fixloop.stopped.max': 'stopped after {max} attempts, still failing',
    'fixloop.stopped.repeated': 'the same failure came back, so we stopped',
    'fixloop.stopped.budget': 'the time set aside for attempts ran out',
    'fixloop.stopped.inconclusive': 'the result could not be measured, so we stopped',
    'fixloop.refused.noModel': 'no model available to propose a fix',
    'fixloop.stillFailing': 'still failing: {ids}',
    'fixloop.changes.kept': 'the changes made so far are still in place',
    'fixloop.offer': 'Shall I try to fix it? This runs the project to check it.',
    'fixloop.offerAction': 'Fix it',
    'fixloop.refused.withReason': 'the fix was refused: {reason}',
    'fixloop.unavailable': 'the fix loop is not ready here: {why}',
    'snap.step': 'Copy before step {n}',
    'snap.restore.files': 'Restore the files',
    'snap.restore.conversation': 'Restore the conversation',
    'snap.restore.both': 'Restore both',
    'snap.refused.changed': 'this file changed after the copy, so it was left alone',
    'snap.refused.deleted': 'this file was deleted after the copy, so it is not being brought back',
    'snap.refused.created': 'this file was created by the step itself, so it was left alone',
    'snap.removed': '{count} files the step created were removed',
    'snap.removed.one': '1 file the step created was removed',
    'snap.removed.two': '{count} files the step created were removed',
    'snap.removed.few': '{count} files the step created were removed',
    'snap.incomplete': 'this copy is incomplete: {paths}',
    'snap.dropped': '{count} messages were removed from the conversation',
    'snap.dropped.one': '1 message was removed from the conversation',
    'snap.dropped.two': '{count} messages were removed from the conversation',
    'snap.dropped.few': '{count} messages were removed from the conversation',
    'snap.returned': '{count} messages came back to where they were',
    'snap.returned.one': '1 message came back to where it was',
    'snap.returned.two': '{count} messages came back to where they were',
    'snap.returned.few': '{count} messages came back to where they were',
    'snap.title': 'Go back to a step',
    'snap.undo': 'Undo the restore',
    'snap.done.restored': '{count} files restored',
    'snap.done.restored.one': '1 file restored',
    'snap.done.restored.two': '{count} files restored',
    'snap.done.restored.few': '{count} files restored',
    'snap.done.nothing': 'nothing changed',
    'snap.failed': 'the restore did not happen',
    'snap.refusedLine': 'the file {path}: {why}',
    'snap.none': 'no step has been recorded yet',
    'snap.unavailable': 'copies are not available in this browser',
    'snap.refused.noSnapshot': 'there is no saved copy for this step',
    'snap.refused.notCaptured': 'this copy is incomplete, so that file is not in it',
    'snap.refused.inFlight': 'a step is running right now, wait for it to finish',
    'snap.refused.noBoundary': 'the conversation position at the copy is not known',
    'snap.refused.boundaryMissing': 'the message the step started at is no longer in the conversation',
    'snap.refused.noConversation': 'this copy does not hold the messages that were removed, so the conversation cannot be restored',
    'snap.refused.notRecorded': 'what this step wrote was never recorded, so nothing is touched',

    'notice.close': 'Close',
    'notice.title': 'This reply came from outside your machine',
    'notice.cause.down': 'The local model is not usable right now, so the app fell back to answering online.',
    'notice.cause.onlineOnly': 'The app is set to answer online only.',
    'notice.body': '{cause} This reply came from {provider} online.\n\nWhat is sent: your words, the whole conversation so far, the contents and paths of the files this task has read, and the descriptions of the tools the model looked at.\n\nWhat is NOT sent: API keys, credentials, or anything outside this conversation.\n\nFree tier: the provider may use what you send to improve its products.',
  }),
});

/**
 * The language the user picked, or the default. Anything unrecognised is the default, exactly like the model mode: a typo cannot
 * silently produce a half-translated page.
 * @param {any} store @returns {string}
 */
export function readLang(store) {
  try {
    const raw = store && typeof store.getItem === 'function' ? store.getItem(LANG_KEY) : null;
    const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    return LANGS.includes(value) ? value : DEFAULT_LANG;
  } catch {
    return DEFAULT_LANG;
  }
}

/**
 * One string, formatted. An unknown key is an ERROR rather than the key echoed to a person: a missing string is a bug, and a
 * page that shows "panel.enabled" to the user hides it.
 * @param {string} lang @param {string} key @param {Record<string, unknown>} [params] @returns {string}
 */
export function t(lang, key, params) {
  const table = MESSAGES[LANGS.includes(lang) ? lang : DEFAULT_LANG];
  const text = table[key];
  if (typeof text !== 'string') throw new Error(`strings: ${JSON.stringify(key)} is not a key in ${LANGS.includes(lang) ? lang : DEFAULT_LANG}`);
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return whole;
    const value = /** @type {any} */ (params)[name];
    // A missing value is left visible, never printed: "reaches undefined" and "reaches [object Object]" are worse than a
    // placeholder a person can see is wrong. Only a value that can be shown as it is gets shown.
    if (value === null || value === undefined) return whole;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
    throw new Error(`strings: ${JSON.stringify(name)} for ${JSON.stringify(key)} is ${typeof value}, which is not text`);
  });
}

/** Every key in both languages, sorted: what a panel builds its labels from. */
export function keys() {
  return Object.freeze(Object.keys(MESSAGES[DEFAULT_LANG]).sort());
}

/** The direction to draw a language in. */
export function direction(lang) {
  return DIRECTION[LANGS.includes(lang) ? lang : DEFAULT_LANG];
}
