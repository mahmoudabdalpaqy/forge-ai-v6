// packages/persistence/strings.js
// The persistence layer's user-facing words, in both languages. Fusha Arabic, per the register pass: the product UI speaks
// Fusha, and a state the user can see is written here rather than inline at the place that renders it.
//
// The two-language shape is deliberate (ADR-P8-08 §3): the second-instance state is the one string a user must be able to act
// on, and it has to read correctly whichever language the app is in.

export const STRINGS = {
  secondInstanceAr: 'هذا التطبيق مفتوح في نافذة أخرى',
  secondInstanceEn: 'the app is open in another window',
  secondInstanceHintAr: 'ستصبح هذه النافذة جاهزة للكتابة عندما تُغلق النافذة الأخرى.',
  secondInstanceHintEn: 'this window becomes writable when the other window closes.',
  notSavedAr: 'تعذّر حفظ العمل على الجهاز',
  notSavedEn: 'the work could not be saved to this device',
  tooSmallAr: 'التخزين ممتلئ أو غير كافٍ لهذا المشروع',
  tooSmallEn: 'storage is full or too small for this project',
};

/** The named second-instance state, as the surface needs it. */
export function secondInstanceState() {
  return {
    ar: STRINGS.secondInstanceAr,
    en: STRINGS.secondInstanceEn,
    hintAr: STRINGS.secondInstanceHintAr,
    hintEn: STRINGS.secondInstanceHintEn,
  };
}
