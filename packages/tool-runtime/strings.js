// P7 slice 10(d): the strings the tool panel, the badge and the notice use, in Arabic and English. Both languages ship and
// Arabic is the default, per the product decision recorded in the project's own notes (2026-12-01, message
// wamid.HBgMMjAxMTMxNTc5NDYzFQIAEhggQUNGRDQxOTBCRDVGOEI3NjYxRjRDNEQwRjUyM0M1QjAA), so every key exists in both and a key
// that exists in one language only fails the test.
//
// Register: the interface is Fusha. The chat with the user is Egyptian Arabic; the product's own voice is not, and the register
// test at the bottom of tests/tool-runtime/strings.test.js fails on the colloquial markers that had slipped in here.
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
    'badge.online': 'الرد من {provider} عبر الإنترنت',
    'panel.close': 'إغلاق',
    'fixloop.title': 'محاولات الإصلاح',
    'fixloop.attempt': 'المحاولة {n} من {max}',
    'fixloop.progress.check': 'نفحص المشروع الآن (المحاولة {n} من {max})',
    'fixloop.progress.propose': 'نطلب إصلاحًا من النموذج (المحاولة {n} من {max})',
    'fixloop.progress.apply': 'نكتب الإصلاح في المشروع (المحاولة {n} من {max})',
    'fixloop.progress.waiting': 'بانتظار إذنك لكتابة إصلاح المحاولة {n} من {max}. اضغط زر السماح في هذه اللوحة.',
    'fixloop.progress.elapsed': 'مرّت {s} ثانية',
    'fixloop.stopped.pass': 'نجح',
    'fixloop.stopped.max': 'توقّفنا بعد {max} محاولات والمشكلة قائمة',
    'fixloop.stopped.repeated': 'تكرّر الخطأ نفسه، فتوقّفنا',
    'fixloop.stopped.budget': 'انتهى الوقت المخصّص للمحاولات',
    'fixloop.stopped.inconclusive': 'تعذّر قياس النتيجة، فتوقّفنا',
    'fixloop.refused.noModel': 'لا يوجد نموذج متاح لاقتراح إصلاح',
    'fixloop.refused.timeout': 'انتهى وقت محاولة الإصلاح قبل أن يجيب النموذج، فلم نكتب إصلاحًا. جرّب مرة أخرى.',
    'fixloop.stopped.needsApproval': 'الإصلاح يحتاج إذنك قبل أن يُكتب. اضغط زر السماح في هذه اللوحة، ثم جرّب مرة أخرى.',
    'fixloop.stillFailing': 'ما زال فاشلًا: {ids}',
    'fixloop.changes.kept': 'التعديلات التي أُجريت حتى الآن ما زالت في مكانها',
        'fixloop.offer': 'هل أحاول إصلاحها؟ حتى {max} محاولات، وكل محاولة تُشغّل المشروع للتأكد',
    'fixloop.offerAction': 'أصلحها',
    'fixloop.attemptLine': 'المحاولة {n} من {max}: كُتب {files}. قال الفحص: {said}',
    'fixloop.attemptLine.wroteNothing': 'المحاولة {n} من {max}: لم يُكتب شيء. قال الفحص: {said}',
    // Run #25: the applier's own refusal was wrapped in this Arabic line and left in English inside it. A person who pressed
    // Refuse gets one sentence, in the language of the panel, and it says what did not happen.
    'fixloop.refused.inPanel': 'رفضتَ كتابة الإصلاح في لوحة الموافقات، فلم يُكتب شيء. المشروع كما هو.',
    'fixloop.refused.withReason': 'رُفض الإصلاح: {reason}',
    'fixloop.unavailable': 'الإصلاح التلقائي غير جاهز هنا: {why}',
    'snap.step': 'نسخة قبل الخطوة {n}',
    'snap.restore.files': 'استرجاع الملفات',
    'snap.restore.conversation': 'استرجاع المحادثة',
    'snap.restore.both': 'استرجاع الملفات والمحادثة',
    'snap.refused.changed': 'تغيّر بعد أخذ النسخة، فلم نلمسه',
    'snap.refused.deleted': 'حُذف بعد أخذ النسخة، فلن نعيده',
    'snap.refused.created': 'أُنشئ داخل الخطوة نفسها، فلم نلمسه',
    'snap.removed': 'تم حذف {count} ملفًا أنشأته الخطوة',
    'snap.removed.one': 'تم حذف ملف واحد أنشأته الخطوة',
    'snap.removed.two': 'تم حذف ملفين أنشأتهما الخطوة',
    'snap.removed.few': 'تم حذف {count} ملفات أنشأتها الخطوة',
    'snap.incomplete': 'هذه النسخة غير كاملة: {paths}',
    'snap.dropped': 'تم حذف {count} رسالة من المحادثة',
    'snap.dropped.one': 'تم حذف رسالة واحدة من المحادثة',
    'snap.dropped.two': 'تم حذف رسالتين من المحادثة',
    'snap.dropped.few': 'تم حذف {count} رسائل من المحادثة',
    'snap.returned': 'تمت إعادة {count} رسالة إلى مكانها',
    'snap.returned.one': 'تمت إعادة رسالة واحدة إلى مكانها',
    'snap.returned.two': 'تمت إعادة رسالتين إلى مكانهما',
    'snap.returned.few': 'تمت إعادة {count} رسائل إلى مكانها',
    'snap.title': 'الرجوع إلى نسخة الخطوة',
    'snap.undo': 'إلغاء الإرجاع',
    'snap.done.restored': 'تم إرجاع {count} ملفًا',
    'snap.done.restored.one': 'تم إرجاع ملف واحد',
    'snap.done.restored.two': 'تم إرجاع ملفين',
    'snap.done.restored.few': 'تم إرجاع {count} ملفات',
    'snap.done.nothing': 'لم يتغيّر شيء',
    'snap.failed': 'لم يتم الإرجاع',
    'snap.refusedLine': 'الملف {path}: {why}',
    'snap.none': 'لا توجد خطوة مسجّلة بعد',
    'snap.unavailable': 'النسخ غير متاح في هذا المتصفح',
    'snap.refused.noSnapshot': 'لا توجد نسخة محفوظة لهذه الخطوة',
    'snap.refused.sealed': 'نُقل سجلّ الخطوات إلى مكان جديد أو يجري نقله، فلا يمكن الإرجاع من السجلّ القديم. لم يتغيّر شيء.',
    'snap.storeFailed': 'تعذّر حفظ نسخة لهذه الخطوة. مشروعك نفسه لم يتغيّر.',
    'snap.kept': 'سجلّ الخطوات مخزَّن في مكان أحدث لا يستطيع هذا الإصدار قراءته، فلا تُحفظ الخطوات هنا. مشروعك نفسه لم يتغيّر.',
    'snap.moved': 'تغيّر سجلّ الخطوات في نافذة أخرى، فتوقّف حفظ الخطوات في هذه النافذة. أعد فتح التطبيق لتعود الخطوات تُحفظ. مشروعك نفسه لم يتغيّر.',
    'snap.refused.sealedBegin': 'نُقل سجلّ الخطوات إلى مكان جديد أو يجري نقله، فلم تُحفظ نسخة لهذه الخطوة. مشروعك نفسه لم يتغيّر.',
    'snap.refused.notCaptured': 'هذه النسخة غير كاملة، وهذا الملف غير موجود فيها',
    'snap.refused.inFlight': 'هناك خطوة قيد التنفيذ الآن، انتظر حتى تنتهي',
    'snap.refused.noBoundary': 'موضع المحادثة عند أخذ النسخة غير معروف',
    'snap.refused.boundaryMissing': 'الرسالة التي بدأت عندها الخطوة لم تعد في المحادثة',
    'snap.refused.noConversation': 'هذه النسخة لا تحتفظ بالرسائل المحذوفة، فلا يمكن إرجاع المحادثة',
    'snap.refused.notRecorded': 'لم تُسجَّل ملفات هذه الخطوة، فلن نلمس شيئًا',
    'preset.title': 'إذن الأدوات',
    'preset.current': 'الإذن الحالي: {name}',
    'preset.askAll': 'يسأل قبل أن يعمل',
    'preset.safeAuto': 'يعمل وحده داخل المشروع',
    'preset.fullAuto': 'يعمل في كل شيء',
    'preset.denyDangerous': 'يرفض أدوات جهازك',
    'preset.what.denyDangerous': 'يعمل وحده في كل ما تسمح به الأداة نفسها، ويرفض الأدوات التي تشغّل برنامجًا أو تغيّر ملفات على جهازك حتى تسمح بها بنفسك.',
    'preset.what.askAll': 'كل شيء يسأل قبل أن يعمل، ما عدا قراءة ملفات المشروع داخل التطبيق. ويرفض الأدوات التي تشغّل برنامجًا أو تغيّر ملفات على جهازك حتى تسمح بها بنفسك.',
    'preset.what.safeAuto': 'يعمل وحده داخل المشروع في القراءة والكتابة، ويسأل قبل القراءة أو الكتابة خارجه، وقبل أوامر جهازك، وقبل أي اتصال بالشبكة.',
    'preset.what.fullAuto': 'يعمل وحده في كل ما تسمح به الأداة نفسها، ولا يعمل أي أمر على جهازك دون موافقة.',
    'preset.moneyLine': 'ما يصرف مالًا لا يُنفَّذ مهما كان الاختيار.',
    'preset.pendingTitle': 'الموافقات',
    'preset.dangerousLabel': 'السماح بأدوات الجهاز',
    'preset.dangerousHint': 'عند التشغيل، تستطيع الأدوات التي تشغّل برامج أو تغيّر ملفات على جهازك أن تعمل. اتركه مغلقًا إلا إذا كنت تعرف ما ستشغّله.',
    'preset.pendingNone': 'لا شيء في الانتظار',
    'preset.grant': 'وافق على هذه المرة',
    'preset.refuse': 'ارفض',
    'preset.granted': 'تم التنفيذ بعد موافقتك',
    'preset.grantedFailed': 'نُفِّذ بعد موافقتك، والأداة أبلغت عن خطأ',
    'preset.refusedByUser': 'لم يُنفَّذ: رفضته',
    'preset.denied': 'لم يُشغَّل: {reason}',
    'preset.pending': 'يحتاج موافقتك — {reason}',
    'preset.why.spends': 'هذه الأداة تصرف مالًا، فلن تُشغَّل',
    'preset.why.spends-host': 'هذا العنوان مدفوع، فلن يُشغَّل',
    'preset.why.bad-hosts': 'قائمة العناوين في هذا الطلب غير مفهومة',
    'preset.why.host-not-in-record': 'هذه الأداة غير مسموح لها بهذا العنوان',
    'preset.why.switched-off': 'هذه الأداة متوقفة',
    'preset.why.no-record': 'التطبيق لا يعرف هذه الأداة',
    'preset.why.unresolvable': 'المسار غير مفهوم',
    'preset.why.outside-project': 'المسار خارج المشروع',
    'preset.why.outside-helper-root': 'المسار خارج المجلد المسموح على جهازك',
    'preset.why.helper-asks': 'هذا يعمل على جهازك، فيُسأل قبل التنفيذ',
    'preset.why.helper-read': 'قراءة ملف على جهازك داخل المشروع',
    'preset.why.helper-full-auto': 'الإذن الحالي: يعمل في كل شيء على جهازك',
    'preset.why.ask-all': 'الإذن الحالي: «يسألني قبل أي شيء»',
    'preset.why.egress': 'هذه الأداة تتصل بالشبكة',
    'preset.why.run': 'هذه الأداة تشغّل أمرًا',
    'preset.why.read-local': 'قراءة محلية',
    'preset.why.project-write': 'كتابة داخل المشروع',
    'preset.why.full-auto': 'الإذن الحالي: يعمل في كل شيء',
    'preset.why.not-dangerous': 'ليست من الأدوات التي تعمل على جهازك',
    'preset.why.dangerous-tool': 'هذه الأداة تشغّل برنامجًا أو تغيّر ملفات على جهازك، وهي متوقفة حتى تسمح بها بنفسك من الإعدادات',

    'notice.close': 'إغلاق',
    'notice.title': 'هذا الرد يأتي من خارج جهازك',
    'notice.cause.down': 'النموذج المحلي غير مشغّل الآن، فتحوّل التطبيق إلى الرد عبر الإنترنت.',
    'notice.cause.onlineOnly': 'التطبيق مضبوط على الرد عبر الإنترنت دائمًا.',
    'notice.body': '{cause} هذا الرد يأتي من {provider} عبر الإنترنت.\n\nما يُرسل: كلامك، والمحادثة كاملة حتى الآن، ومحتوى الملفات ومساراتها التي قرأتها هذه المهمة، ووصف الأدوات التي رآها النموذج.\n\nما لا يُرسل: مفاتيح الـ API، ولا أي بيانات دخول، ولا أي شيء خارج هذه المحادثة.\n\nالنسخة المجانية: قد يستخدم المزوّد ما ترسله لتحسين خدماته.',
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
    'fixloop.progress.check': 'checking the project now (attempt {n} of {max})',
    'fixloop.progress.propose': 'asking the model for a fix (attempt {n} of {max})',
    'fixloop.progress.apply': 'writing the fix into the project (attempt {n} of {max})',
    'fixloop.progress.waiting': 'waiting for your permission to write the fix for attempt {n} of {max}; press Allow in this panel',
    'fixloop.progress.elapsed': '{s} seconds so far',
    'fixloop.stopped.pass': 'passed',
    'fixloop.stopped.max': 'stopped after {max} attempts, still failing',
    'fixloop.stopped.repeated': 'the same failure came back, so we stopped',
    'fixloop.stopped.budget': 'the time set aside for attempts ran out',
    'fixloop.stopped.inconclusive': 'the result could not be measured, so we stopped',
    'fixloop.refused.noModel': 'no model available to propose a fix',
    'fixloop.refused.timeout': 'the fix attempt ran out of time before the model answered, so no fix was written; try again',
    'fixloop.stopped.needsApproval': 'the fix needs your permission before it is written; press Allow in this panel, then try again',
    'fixloop.stillFailing': 'still failing: {ids}',
    'fixloop.changes.kept': 'the changes made so far are still in place',
        'fixloop.offer': 'Shall I try to fix it? Up to {max} attempts, and each one runs the project to check it.',
    'fixloop.offerAction': 'Fix it',
    'fixloop.attemptLine': 'Attempt {n} of {max}: wrote {files}. The check said: {said}',
    'fixloop.attemptLine.wroteNothing': 'Attempt {n} of {max}: nothing was written. The check said: {said}',
    'fixloop.refused.inPanel': 'you refused the fix in the approval panel, so nothing was written; the project is unchanged',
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
    'snap.refused.sealed': 'The step history was moved or is being moved to a new place, so a step cannot be restored from the old history. Nothing was changed.',
    'snap.storeFailed': 'A copy for this step could not be saved. Your project itself did not change.',
    'snap.kept': 'The step history is stored in a newer place that this version cannot read, so steps are not saved here. Your project itself was not changed.',
    'snap.moved': 'The step history changed in another window, so this window stopped saving steps. Reopen the app and steps are saved again. Your project itself was not changed.',
    'snap.refused.sealedBegin': 'The step history was moved or is being moved to a new place, so no copy was saved for this step. Your project itself was not changed.',
    'snap.refused.notCaptured': 'this copy is incomplete, so that file is not in it',
    'snap.refused.inFlight': 'a step is running right now, wait for it to finish',
    'snap.refused.noBoundary': 'the conversation position at the copy is not known',
    'snap.refused.boundaryMissing': 'the message the step started at is no longer in the conversation',
    'snap.refused.noConversation': 'this copy does not hold the messages that were removed, so the conversation cannot be restored',
    'snap.refused.notRecorded': 'what this step wrote was never recorded, so nothing is touched',
    'preset.title': 'Tool permissions',
    'preset.current': 'Current permission: {name}',
    'preset.askAll': 'Asks before it acts',
    'preset.safeAuto': 'Runs on its own inside the project',
    'preset.fullAuto': 'Runs on everything',
    'preset.denyDangerous': 'Refuse the tools on my computer',
    'preset.what.denyDangerous': 'Works on its own for everything these tools permit, and refuses the tools that run a program or change files on your computer until you allow them yourself.',
    'preset.what.askAll': 'Everything asks before it runs, except reading the project\'s files inside the app. It refuses the tools that run a program or change files on your computer until you allow them yourself.',
    'preset.what.safeAuto': 'Works on its own inside the project, reading and writing, and asks before reading or writing outside it, before commands on your computer, and before any network call.',
    'preset.what.fullAuto': 'Works on its own for everything the tool itself permits, and no command on your computer runs without an approval.',
    'preset.moneyLine': 'Anything that spends money does not run, whatever is chosen.',
    'preset.pendingTitle': 'Approvals',
    'preset.dangerousLabel': 'Allow tools on this computer',
    'preset.dangerousHint': 'When on, tools that run programs or change files on this computer can run. Leave it off unless you know what you are running.',
    'preset.pendingNone': 'Nothing is waiting',
    'preset.grant': 'Allow this once',
    'preset.refuse': 'Refuse',
    'preset.granted': 'ran after your approval',
    'preset.grantedFailed': 'ran after your approval, and the tool reported a failure',
    'preset.refusedByUser': 'not run: you refused it',
    'preset.denied': 'not run: {reason}',
    'preset.pending': 'needs your approval — {reason}',
    'preset.why.spends': 'this tool spends money, so it will not run',
    'preset.why.spends-host': 'that host costs money, so it will not run',
    'preset.why.bad-hosts': 'the host list on this call cannot be read',
    'preset.why.host-not-in-record': 'this tool is not allowed to reach that host',
    'preset.why.switched-off': 'this tool is switched off',
    'preset.why.no-record': 'the app has no record of this tool',
    'preset.why.unresolvable': 'that path cannot be read',
    'preset.why.outside-project': 'that path is outside the project',
    'preset.why.outside-helper-root': 'that path is outside the folder allowed on your computer',
    'preset.why.helper-asks': 'this runs on your computer, so it asks first',
    'preset.why.helper-read': 'a file read on your computer, inside the project',
    'preset.why.helper-full-auto': 'the current setting allows anything the app can do on your computer',
    'preset.why.ask-all': 'the current setting: "ask me before anything"',
    'preset.why.egress': 'this tool uses the network',
    'preset.why.run': 'this tool runs a command',
    'preset.why.read-local': 'a local read',
    'preset.why.project-write': 'a write inside the project',
    'preset.why.full-auto': 'the current setting allows everything the app can do',
    'preset.why.not-dangerous': 'not one of the tools that run on your computer',
    'preset.why.dangerous-tool': 'this tool runs a program or changes files on your own computer, and it stays off until you allow it yourself in Settings',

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
/**
 * The page's language: the stored preference if it is one of ours, otherwise the browser's, otherwise the default. The browser
 * step exists for the case where storage is unreadable - a blocked store, or the import banner's own situation - because an
 * English user in that state would otherwise get Arabic for the one sentence that is still honest.
 */
export function readLang(store) {
  let value = '';
  let readable = false;
  try {
    const raw = store && typeof store.getItem === 'function' ? store.getItem(LANG_KEY) : null;
    value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    readable = typeof raw === 'string';
  } catch { readable = false; value = ''; }
  if (LANGS.includes(value)) return value;
  // A preference that is readable but is not one of ours is the user's answer and stays authoritative, exactly as it did before
  // this function learned about the browser. Only an unreadable one - missing, or a store that threw - asks the browser.
  if (readable && value) return DEFAULT_LANG;
  return browserLang();
}

/** The browser's own preference, reduced to the languages this page has. */
function browserLang() {
  try {
    // Only a real page has a reader whose language means anything; a test process that happens to expose `navigator` does not,
    // and making the default depend on it would make the same code answer differently in two places.
    const g = /** @type {any} */ (globalThis);
    const inPage = typeof g.window !== 'undefined' && g.window && g.window.navigator === g.navigator;
    const tag = inPage && g.navigator && typeof g.navigator.language === 'string' ? g.navigator.language.toLowerCase() : '';
    if (tag) return tag.startsWith('ar') ? 'ar' : 'en';
  } catch { /* no navigator is the default */ }
  return DEFAULT_LANG;
}

/**
 * One string from a table shaped like MESSAGES, formatted. An unknown key is an ERROR rather than the key echoed to a person: a
 * missing string is a bug, and a page that shows "panel.enabled" to the user hides it.
 *
 * Exported so the shell's own table (shell.js) is formatted by exactly this code: one formatter, one set of rules about a
 * missing value, and no second copy of them to drift.
 * @param {{ar: Record<string,string>, en: Record<string,string>}} table @param {string} lang @param {string} key
 * @param {Record<string, unknown>} [params] @returns {string}
 */
export function fromTable(table, lang, key, params) {
  const lang2 = LANGS.includes(lang) ? lang : DEFAULT_LANG;
  const text = table[lang2][key];
  if (typeof text !== 'string') throw new Error(`strings: ${JSON.stringify(key)} is not a key in ${lang2}`);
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

/**
 * One string from the panel's table.
 * @param {string} lang @param {string} key @param {Record<string, unknown>} [params] @returns {string}
 */
export function t(lang, key, params) {
  return fromTable(MESSAGES, lang, key, params);
}

/** Every key in both languages, sorted: what a panel builds its labels from. */
export function keys() {
  return Object.freeze(Object.keys(MESSAGES[DEFAULT_LANG]).sort());
}

/** The direction to draw a language in. */
export function direction(lang) {
  return DIRECTION[LANGS.includes(lang) ? lang : DEFAULT_LANG];
}

/**
 * What each preset's sentence PROMISES, clause by clause: the calls it is about, and what it says happens to them. The panel
 * draws `preset.what.<preset>`; this table is that same sentence broken into its claims, and
 * `tests/approvals/sentences-vs-engine.test.js` runs every claim through `decide()`. A clause that promises a run the engine
 * asks about, or an ask the engine does not make, fails that test - so the row cannot drift away from the rule again.
 *
 * `expect` is the APP's own decision: 'run' (allow), 'ask', or 'refuse' (deny). `by: 'helper'` marks the one ask that is not the
 * app's: the helper window asks before it runs a command, and this layer allows the call. Every sentence must be exactly its
 * clauses joined by a space, and a test holds the drawn string to that.
 */
export const PRESET_SENTENCES = Object.freeze({
  ar: {
    'deny-dangerous': [
      { behs: ['readLocal', 'readInside', 'writeInside', 'writeOutside', 'readOutside', 'run', 'egress'], expect: 'run', text: 'يعمل وحده في كل ما تسمح به الأداة نفسها،' },
      { behs: ['writeInsideHelper'], expect: 'refuse', text: 'ويرفض الأدوات التي تشغّل برنامجًا أو تغيّر ملفات على جهازك حتى تسمح بها بنفسك.' },
    ],
    'ask-all': [
      { behs: ['readInside', 'writeInside', 'writeOutside', 'readOutside', 'run', 'egress'], expect: 'ask', text: 'كل شيء يسأل قبل أن يعمل،' },
      { behs: ['readLocal'], expect: 'run', text: 'ما عدا قراءة ملفات المشروع داخل التطبيق.' },
      { behs: ['writeInsideHelper'], expect: 'refuse', text: 'ويرفض الأدوات التي تشغّل برنامجًا أو تغيّر ملفات على جهازك حتى تسمح بها بنفسك.' },
    ],
    'safe-auto': [
      { behs: ['readLocal', 'readInside', 'writeInside', 'writeInsideHelper'], expect: 'run', text: 'يعمل وحده داخل المشروع في القراءة والكتابة،' },
      { behs: ['writeOutside', 'readOutside'], expect: 'ask', text: 'ويسأل قبل القراءة أو الكتابة خارجه،' },
      { behs: ['run'], expect: 'ask', text: 'وقبل أوامر جهازك،' },
      { behs: ['egress'], expect: 'ask', text: 'وقبل أي اتصال بالشبكة.' },
    ],
    'full-auto': [
      { behs: ['readLocal', 'readInside', 'writeInside', 'writeInsideHelper', 'writeOutside', 'readOutside', 'egress'], expect: 'run', text: 'يعمل وحده في كل ما تسمح به الأداة نفسها،' },
      { behs: ['run'], expect: 'run', text: 'ولا يعمل أي أمر على جهازك دون موافقة.' },
    ],
  },
  en: {
    'deny-dangerous': [
      { behs: ['readLocal', 'readInside', 'writeInside', 'writeOutside', 'readOutside', 'run', 'egress'], expect: 'run', text: 'Works on its own for everything these tools permit,' },
      { behs: ['writeInsideHelper'], expect: 'refuse', text: 'and refuses the tools that run a program or change files on your computer until you allow them yourself.' },
    ],
    'ask-all': [
      { behs: ['readInside', 'writeInside', 'writeOutside', 'readOutside', 'run', 'egress'], expect: 'ask', text: 'Everything asks before it runs,' },
      { behs: ['readLocal'], expect: 'run', text: "except reading the project's files inside the app." },
      { behs: ['writeInsideHelper'], expect: 'refuse', text: 'It refuses the tools that run a program or change files on your computer until you allow them yourself.' },
    ],
    'safe-auto': [
      { behs: ['readLocal', 'readInside', 'writeInside', 'writeInsideHelper'], expect: 'run', text: 'Works on its own inside the project, reading and writing,' },
      { behs: ['writeOutside', 'readOutside'], expect: 'ask', text: 'and asks before reading or writing outside it,' },
      { behs: ['run'], expect: 'ask', text: 'before commands on your computer,' },
      { behs: ['egress'], expect: 'ask', text: 'and before any network call.' },
    ],
    'full-auto': [
      { behs: ['readLocal', 'readInside', 'writeInside', 'writeInsideHelper', 'writeOutside', 'readOutside', 'egress'], expect: 'run', text: 'Works on its own for everything the tool itself permits,' },
      { behs: ['run'], expect: 'run', text: 'and no command on your computer runs without an approval.' },
    ],
  },
});
