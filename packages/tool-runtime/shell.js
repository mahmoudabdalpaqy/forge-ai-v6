// The shell's own words: the header, the status line, the tab names, the chat box, the run light, and the Tools overlay
// (app16: its button, the "?" beside it, its seven tabs and every screen behind them).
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
    // The second-instance state (ADR-P8-08 §3). It is a sentence the user has to be able to act on, so it is a table entry in
    // both languages like every other visible string, not a literal at the place that renders it.
    'shell.secondInstance': 'هذا التطبيق مفتوح في نافذة أخرى',
    'shell.secondInstance.hint': 'ستصبح هذه النافذة جاهزة للكتابة عندما تُغلق النافذة الأخرى.',
    'shell.storageTooSmall': 'التخزين ممتلئ أو غير كافٍ لهذا المشروع',
    'shell.storageTooSmall.hint': 'عملك محفوظ في الملف الذي تفتحه بنفسك؛ لا يمكن حفظ التغييرات حتى تفرغ مساحة التخزين.',
    'shell.flushFailed': 'تعذّر حفظ العمل على الجهاز',
    'shell.flushFailed.hint': 'آخر تغيير لم يُحفظ. عملك ما زال في هذه الصفحة؛ نعيد المحاولة كل بضع ثوانٍ، ويمكنك تصدير الملف.',
    'shell.import.entry': 'استيراد مشروع من نسخة أقدم',
    'shell.import.title': 'ما الذي سيُستورد من المشروع الأقدم',
    // The counts carry Arabic number agreement: 3-10 takes the plural, 11-99 the singular accusative, and zero takes no numeral at
    // all. Five forms, chosen by the number in import-ui, so no line is written in a form that only fits one count.
    'shell.import.moves.zero': 'لن يُستورد أي عنصر',
    'shell.import.moves.one': 'سيُستورد عنصر واحد',
    'shell.import.moves.two': 'سيُستورد عنصران',
    'shell.import.moves.few': 'سيُستورد {n} عناصر',
    'shell.import.moves.many': 'سيُستورد {n} عنصرًا',
    'shell.import.refused.zero': 'لن يبقى أي عنصر خارج الاستيراد',
    'shell.import.refused.one': 'عنصر واحد لن يُستورد',
    'shell.import.refused.two': 'عنصران لن يُستوردا',
    'shell.import.refused.few': '{n} عناصر لن تُستورد',
    'shell.import.refused.many': '{n} عنصرًا لن يُستورد',
    'shell.import.absent.zero': 'كل العناصر موجودة في هذا المتصفح',
    'shell.import.absent.one': 'عنصر واحد غير موجود في هذا المتصفح',
    'shell.import.absent.two': 'عنصران غير موجودين في هذا المتصفح',
    'shell.import.absent.few': '{n} عناصر غير موجودة في هذا المتصفح',
    'shell.import.absent.many': '{n} عنصرًا غير موجود في هذا المتصفح',
    'shell.import.copyNote': 'سيُنسخ ما سبق إلى نسخة محفوظة في هذا المتصفح. مشروعك نفسه لا يتغيّر ولا يُعاد كتابته.',
    'shell.import.backupTick': 'معي نسخة من المشروع',
    'shell.import.export': 'احفظ نسخة من المشروع',
    'shell.import.start': 'ابدأ الاستيراد',
    'shell.import.start.needBackup': 'احفظ نسخة من المشروع أولًا، ثم يمكنك بدء الاستيراد.',
    'shell.import.backupTaken': 'حُفظت النسخة على جهازك. يمكنك الآن بدء الاستيراد.',
    'shell.import.start.ready': 'جاهز للبدء، ومشروعك نفسه لا يتغيّر.',
    'shell.import.stale': 'تغيّر المشروع منذ المعاينة. خُذ معاينة جديدة.',
    'shell.import.running': 'جارٍ نسخ المشروع إلى النسخة المحفوظة…',
    'shell.import.done.one': 'اكتمل الاستيراد: نُسخ عنصر واحد إلى النسخة المحفوظة وتحقّقنا منه. مشروعك نفسه لم يتغيّر.',
    'shell.import.done.two': 'اكتمل الاستيراد: نُسخ عنصران إلى النسخة المحفوظة وتحقّقنا منهما. مشروعك نفسه لم يتغيّر.',
    'shell.import.done.few': 'اكتمل الاستيراد: نُسخت {n} عناصر إلى النسخة المحفوظة وتحقّقنا منها. مشروعك نفسه لم يتغيّر.',
    'shell.import.done.many': 'اكتمل الاستيراد: نُسخ {n} عنصرًا إلى النسخة المحفوظة وتحقّقنا منها. مشروعك نفسه لم يتغيّر.',
    'shell.import.unmarked': 'حُفظت النسخة لكن تعذّر على هذا المتصفح تسجيل ذلك، فلا تُستخدم إلا إذا فُقد المشروع. مشروعك نفسه لم يتغيّر.',
    'shell.import.unavailable': 'لا يسمح هذا المتصفح بنسخة محفوظة هنا، فلم يُنسخ شيء. مشروعك نفسه لم يتغيّر.',
    'shell.import.refusedRun': 'لا يمكن الاستيراد لأن بعض العناصر المذكورة أعلاه لا تُقرأ كما هي، فلم يُنسخ شيء. مشروعك نفسه لم يتغيّر.',
    'shell.import.nothingWritten': 'لم يكتمل الاستيراد ولم يتغيّر شيء. النسخة المحفوظة السابقة كما هي، ومشروعك نفسه لم يتغيّر.',
    'shell.import.close': 'إغلاق',
    'shell.copy.title': 'النسخة المحفوظة من مشروعك',
    'shell.copy.ok': 'توجد نسخة متحقَّق منها بتاريخ {time}. تُعيد هذه النسخة مشروعك إذا فُقدت نسخة المتصفح.',
    'shell.copy.partial': 'توجد نسخة محفوظة، لكنها لا تُستخدم لأن في مشروعك الحالي جزءًا ناقصًا. تُركت النسخة المحفوظة كما هي، فلا يعود إليك شيء حذفتَه.',
    'shell.copy.bad': 'تعذّر التحقق من النسخة المحفوظة الآن، ولن تُستخدم لإعادة مشروعك.',
    'shell.copy.behind': 'النسخة المحفوظة أقدم من عملك الأخير، وتلحق به مع كل حفظ.',
    'shell.copy.source.app': 'آخر استعادة في هذه الجلسة كانت من النسخة التي يحتفظ بها التطبيق نفسه، بتاريخ {time}.',
    'shell.copy.source.appNoTime': 'آخر استعادة في هذه الجلسة كانت من النسخة التي يحتفظ بها التطبيق نفسه.',
    'shell.copy.source.late': 'تعذّر فحص النسخة المحفوظة في الوقت المناسب، فعاد المشروع من النسخة التي يحتفظ بها التطبيق نفسه، بتاريخ {time}.',
    'shell.copy.source.lateNoTime': 'تعذّر فحص النسخة المحفوظة في الوقت المناسب، فعاد المشروع من النسخة التي يحتفظ بها التطبيق نفسه.',
    'shell.gate.loading': 'بتحقّق من نسخة مشروعك المحفوظة',
    'shell.notes.title': 'ملاحظات',
    'shell.notes.limits': 'حدود الاستخدام المجاني تخصّ كل حساب أو مشروع وتتغيّر. إنشاء حسابات إضافية للتحايل على الحدود قد يخالف قواعد المزوّد، ولذلك لا يفعل Forge ذلك نيابةً عنك. وللعمل بلا سقف استخدم Ollama أو LM Studio على حاسوبك.',
    'shell.notes.local': 'Ollama وLM Studio: يجب أن يُسمح للمتصفح بالاتصال بحاسوبك من هذه الصفحة. في Ollama اضبط متغيّر البيئة OLLAMA_ORIGINS على عنوان هذا الموقع ثم أعد التشغيل. وفي LM Studio فعّل «Serve on local network» وCORS في إعدادات الخادم. يعمل هذا من متصفح على الحاسوب نفسه. أما من هاتفك فإن localhost هو الهاتف نفسه، ولا تستطيع صفحة https استدعاء عنوان http عادي لحاسوبك، فاستخدم نفقًا آمنًا (مثل Cloudflare Tunnel أو Tailscale Serve) إلى حاسوبك.',
    'shell.notes.security.label': 'الحدّ الأمني',
    'shell.notes.security.body': 'تبقى مفاتيح الواجهات البرمجية في الذاكرة فقط وتُمحى عند إعادة تحميل الصفحة. وعلى الأجهزة المشتركة أو عند خدمة عدة مستخدمين، استخدم لاحقًا وسيطًا خلفيًا اختياريًا حتى لا تدخل المفاتيح المتصفح أبدًا.',
    'shell.notes.selling.label': 'قبل أن تبيع ما تبنيه',
    'shell.notes.selling.body': 'يكتب Forge ملف THIRD_PARTY.md يسرد المكتبات وتراخيصها لكل بناء. راجعه. فضّل المكتبات بتراخيص MIT وApache وBSD. لا تُضمّن أعمالًا فنية أو موسيقى أو خطوطًا محمية بحقوق النشر، ولا أسماء علامات تجارية قد يقلّدها الذكاء الاصطناعي. استخدم موادّ أصلية أو CC0 أو مرخّصة ترخيصًا صحيحًا. اقرأ شروط كل مزوّد ذكاء اصطناعي بشأن الاستخدام التجاري للمخرجات واستخدام البيانات في الطبقة المجانية قبل أن تبيع. وقد لا تكون مخرجات الذكاء الاصطناعي محميّة بحقوق النشر في بعض البلدان. هذه قائمة تحقّق وليست استشارة قانونية.',
    'shell.notes.clear': 'مسح المحادثة والمشروع',
    'shell.copy.source.saved': 'آخر استعادة في هذه الجلسة كانت من النسخة المحفوظة، بتاريخ {time}.',
    'shell.restored': 'استُعيد مشروعك',
    'shell.restored.hint': 'هذه نسخة محفوظة بتاريخ {time}، وأي تغيير تجريه الآن يُحفظ كالمعتاد.',
    'shell.importBlocked': 'لم يكتمل استيراد المشروع',
    'shell.importBlocked.hint': 'لم نتمكن من إرجاع المشروع كما كان، ولم نكتب فوق عملك. صدّر الملف واحتفظ بنسختك الاحتياطية قبل أن تحاول مرة أخرى.',
    'shell.importStaged': 'توقّف استيراد المشروع في منتصفه',
    'shell.importStaged.hint': 'بعض المشروع نسخته القديمة وبعضه الجديدة، ولم نكتب أي شيء آخر. صدّر الملف واحتفظ بنسختك الاحتياطية قبل المحاولة مرة أخرى.',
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
    'shell.providers.none': 'لا يوجد مزوّد مُعدّ (أدخل المفاتيح في الإعدادات)',
    'shell.run': 'التشغيل: {state}',
    'shell.run.working': 'يعمل',
    'shell.run.blocked': 'متوقف بانتظار مزوّد',
    'shell.run.idle': 'خامل',
    'shell.run.interrupted': 'توقف',
    'shell.auto.on': 'تلقائي',
    'shell.auto.off': 'يدوي',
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
    'shell.chip.second': '⚖ رأي ثانٍ',
    'shell.tools.btn': 'الأدوات',
    'shell.tools.btn.pending': '{n} بانتظار الموافقة',
    'shell.tools.btn.connected': 'مساعد الحاسوب متصل',
    'shell.tools.btn.off': 'المساعد غير متصل',
    'shell.tools.title': 'أدوات Forge',
    'shell.tools.aria': 'الأدوات والفريق',
    'shell.tools.close': 'إغلاق',
    'shell.tools.nav.connect': 'الحاسوب',
    'shell.tools.nav.approvals': 'الموافقات',
    'shell.tools.nav.tools': 'الأدوات',
    'shell.tools.nav.team': 'الفريق',
    'shell.tools.nav.changes': 'الملفات المعدّلة',
    'shell.tools.nav.log': 'السجل',
    'shell.tools.nav.settings': 'الإعدادات',
    'shell.tools.helper.title': 'مساعد الحاسوب',
    'shell.tools.helper.lead': 'المساعد برنامج صغير على حاسوبك. يتيح لـ Forge قراءة ملفات مشروعك وتشغيل المترجمات والاختبارات واستخدام النماذج المحلية. لا يستمع إلا على حاسوبك، ويسأل قبل كل أمر، ويحفظ سجلًا يمكنك قراءته.',
    'shell.tools.helper.connected': 'متصل',
    'shell.tools.helper.off': 'غير متصل',
    'shell.tools.helper.address': 'العنوان: {url}',
    'shell.tools.helper.steps': 'اتبع الخطوات الثلاث أدناه.',
    'shell.tools.helper.disconnect': 'قطع الاتصال',
    'shell.tools.helper.step1': 'شغّل المساعد',
    'shell.tools.helper.step1.body': 'افتح طرفية على حاسوبك داخل مجلد Forge ونفّذ:',
    'shell.tools.helper.step1.root': 'المجلد الذي يلي --root هو المكان الوحيد الذي يجوز لـ Forge أن يلمسه.',
    'shell.tools.helper.step2': 'اقرأ الرمز',
    'shell.tools.helper.step2.body': 'تعرض نافذة المساعد رمز اقتران من ستة أرقام. يعمل مرة واحدة.',
    'shell.tools.helper.step3': 'اتصل',
    'shell.tools.helper.addr': 'عنوان المساعد',
    'shell.tools.helper.code': 'رمز من ستة أرقام',
    'shell.tools.helper.code.aria': 'رمز الاقتران',
    'shell.tools.helper.connect': 'اتصال',
    'shell.tools.helper.ping.fail': 'المساعد لا يعمل على هذا العنوان. شغّله أولًا (الخطوة 1).',
    'shell.tools.helper.adv': 'تستخدم هاتفك؟ خيارات متقدمة',
    'shell.tools.helper.adv.body': 'من الهاتف استخدم عنوان Tailscale الخاص بك (⁦https://NAME.ts.net⁩، مجاني). شغّل المساعد بخيار --host NAME.ts.net ثم نفّذ "tailscale serve" على الحاسوب. أجهزتك وحدها تصل إليه.',
    'shell.tools.helper.roots': 'ما يجوز لهذا المساعد أن يلمسه',
    'shell.tools.helper.roots.allowed': 'المجلدات المسموح بها:',
    'shell.tools.helper.approve.mode': 'طريقة الموافقة: {mode}',
    'shell.tools.helper.approve.ui': 'توافق داخل Forge',
    'shell.tools.helper.approve.win': 'توافق في نافذة المساعد',
    'shell.tools.helper.blocked': 'الأوامر التي تشغّل shells أو curl أو registry أو format وما شابهها محجوبة دائمًا.',
    'shell.tools.helper.info.fail': 'تعذّرت قراءة معلومات المساعد: {err}',
    'shell.tools.helper.found': 'الموجود على هذا الحاسوب ({n})',
    'shell.tools.helper.none': 'لم يُعثر على شيء. ثبّت Python أو Node أو مترجم C++ أو .NET أو Rust أو Go لفتح أدواتها.',
    'shell.tools.appr.title': 'الموافقات',
    'shell.tools.appr.win.warn': 'تُعتمد الأوامر في نافذة المساعد على هذا الحاسوب (الخيار الأكثر أمانًا). أجب هناك. تشغيل المساعد بخيار --approve ui ينقل الموافقة إلى هنا، ولكن حينها يمكن لأي سكربت في هذه الصفحة أن يعتمد الأوامر.',
    'shell.tools.appr.lead': 'لا شيء يعمل على حاسوبك قبل موافقتك. اقرأ الأمر أولًا. التحذيرات الكهرمانية تعني أن الأمر يفعل شيئًا إضافيًا، مثل التثبيت أو تشغيل كود مباشر.',
    'shell.tools.appr.none': 'لا شيء في الانتظار. حين تحتاج أداة إلى تشغيل أمر، يظهر هنا وفي المحادثة.',
    'shell.tools.appr.run': 'هل نشغّل هذا الأمر؟',
    'shell.tools.appr.cwd': 'داخل المجلد: {cwd}',
    'shell.tools.appr.warn': 'تحذير: {flags}',
    'shell.tools.appr.approve': 'موافقة',
    'shell.tools.appr.deny': 'رفض',
    'shell.tools.appr.approved': 'تمت الموافقة: {cmd}',
    'shell.tools.appr.approve.fail': 'تعذّرت الموافقة: {err}',
    'shell.tools.appr.denied': 'مرفوض: {cmd}',
    'shell.tools.appr.info.fail': 'تعذّرت قراءة معلومات المساعد.',
    'shell.tools.appr.waiting': 'أمر بانتظار موافقتك: {cmd}. {where}',
    'shell.tools.appr.where.ui': 'افتح الأدوات ← الموافقات.',
    'shell.tools.appr.where.term': 'اعتمده في نافذة المساعد على هذا الحاسوب.',
    'shell.tools.appr.where.both': 'افتح الأدوات ← الموافقات أو أجب في نافذة المساعد.',
    'shell.tools.appr.done': 'تمت الموافقة{mode}: {cmd}. وقد نُفّذ.',
    'shell.tools.appr.done.win': ' في نافذة المساعد',
    'shell.tools.appr.denied.ran': 'مرفوض: {cmd}. لم يُنفّذ.',
    'shell.tools.appr.skipped': 'لم يبدأ: {cmd}. كان أمر آخر ما زال يعمل.',
    'shell.tools.appr.noanswer': 'لا إجابة في الوقت المحدد؛ أُلغي: {cmd}',
    'shell.tools.tools.title': 'الأدوات',
    'shell.tools.tools.on': 'المفعّلة {n}',
    'shell.tools.tools.installed': 'المثبّتة {n}',
    'shell.tools.tools.check': 'افحص الأدوات',
    'shell.tools.tools.checking': 'جارٍ الفحص...',
    'shell.tools.tools.lead': 'أخضر = نجح فحص حقيقي. رمادي = لم يُفحص بعد. أحمر = فشل. أدوات «الحاسوب» تحتاج المساعد. لكل أداة ولكل مجموعة مفتاحها الخاص.',
    'shell.tools.tools.tier.pc': 'على الحاسوب',
    'shell.tools.tools.tier.web': 'في المتصفح',
    'shell.tools.tools.n1': 'أداة واحدة',
    'shell.tools.tools.n': '{n} أدوات',
    'shell.tools.tools.group': 'المجموعة كاملة',
    'shell.tools.team.title': 'فريق المتخصصين',
    'shell.tools.team.lead': '{n} أدوار. الدور موجه وقائمة أدوات على النموذج نفسه، تعمل بترتيب ثابت. ولا يُوثق بها إلا حيث يدعمها ناتج أداة حقيقي (تصريف، تدقيق، اختبارات). كل دور نداء نموذج واحد، لذا تستهلك الأعمال الكبيرة مزيدًا من حصتك المجانية.',
    'shell.tools.team.ph': 'صف المهمة: اللغة، وما تريد بناءه...',
    'shell.tools.team.job': 'المهمة للفريق',
    'shell.tools.team.run': 'شغّل الفريق',
    'shell.tools.team.plan': 'الخطة: {steps}',
    'shell.tools.team.verify': '\nالفحوص التي يشغّلها الكود: {list}',
    'shell.tools.team.nohelper': '\nالمساعد غير متصل: لا يمكن تشغيل فحوص التصريف والاختبار.',
    'shell.tools.team.working': 'جارٍ العمل: {title} ({i} من {n})',
    'shell.tools.team.done': 'تم.',
    'shell.tools.team.stopped': 'توقف: {err}',
    'shell.tools.team.evidence': 'ناتج فحص حقيقي',
    'shell.tools.team.roles': 'كل الأدوار',
    'shell.tools.team.role.meta': '⁦{kind}⁩ · أدوات: {n}',
    'shell.tools.chg.title': 'الملفات المعدّلة على حاسوبك',
    'shell.tools.chg.lead': 'كل ملف كتبه Forge عبر المساعد. التراجع يعيد النسخة القديمة (أو يحذف ملفًا جديدًا). النسخ الاحتياطية في مجلد المساعد على حاسوبك.',
    'shell.tools.chg.none': 'لم تُكتب ملفات بعد في هذه الجلسة.',
    'shell.tools.chg.new': 'ملف جديد',
    'shell.tools.chg.replaced': 'مستبدل',
    'shell.tools.chg.undone': 'تم التراجع',
    'shell.tools.chg.undo': 'تراجع',
    'shell.tools.chg.undo.fail': 'تعذّر التراجع: {err}',
    'shell.tools.log.title': 'سجل المساعد',
    'shell.tools.log.refresh': 'تحديث',
    'shell.tools.log.lead': 'كل ما فعله المساعد، محفوظ على حاسوبك. الأسرار محجوبة.',
    'shell.tools.log.none': 'اتصل بالمساعد لعرض سجله.',
    'shell.tools.log.empty': 'فارغ.',
    'shell.tools.log.fail': 'تعذّرت قراءة السجل: {err}',
    'shell.tools.set.title': 'حلقة الأدوات والسلامة',
    'shell.tools.set.act': 'تنفيذ (كتابة + تشغيل)',
    'shell.tools.set.ask': 'سؤال (قراءة فقط)',
    'shell.tools.set.chat': 'استخدام الأدوات في المحادثة',
    'shell.tools.set.chat.body': 'يمكن للنموذج أن يطلب أداة، فيشغّلها Forge ويعيد النتيجة كبيانات. متوقفة افتراضيًا.',
    'shell.tools.set.mode': 'الوضع',
    'shell.tools.set.mode.body': 'سؤال: أدوات القراءة فقط. تنفيذ: قد تكتب الأدوات ملفات وتشغّل أوامر. الأوامر تظل بحاجة إلى موافقتك على مساعد الحاسوب.',
    'shell.tools.set.all': 'كل الأدوات',
    'shell.tools.set.all.body': 'المفتاح الرئيسي. أطفئه وأعد التحميل لإخفاء هذه اللوحة كلها.',
    'shell.tools.set.note': 'مشغّل كود طرف ثالث (Wandbox) أداة ترسل كودك إلى خادم آخر. يبقى متوقفًا حتى تشغّله من الأدوات ← coderun. نتائج الأدوات وصفحات الويب تُعامل كبيانات، لا كأوامر.',
    'shell.tools.set.on': 'مفعّل',
    'shell.tools.set.off': 'مغلق',
    'shell.tools.note.tool': 'أداة: {id}',
    'shell.tools.note.tool.ask': 'أداة: {id} (طلبت موافقتك على مساعد الحاسوب)',
    'shell.tools.note.wrote': 'كُتب {path}. التراجع من الأدوات ← الملفات المعدّلة.',
    'shell.how.title': 'كيف يعمل',
    'shell.how.heading': 'كيف يعمل Forge؟',
    // The button's own glyph. It is a word in each language (the Arabic question mark is a different character), so it comes
    // from the table like every other visible string; a hardcoded one stayed Arabic in English mode.
    'shell.how.glyph': '؟',
    'shell.how.lead': 'Forge صفحة تعمل داخل متصفحك فقط، بدون سيرفر وبدون تكلفة. تكتب ما تريد، فيرسل طلبك إلى نموذج ذكاء اصطناعي مجاني (Gemini أو Groq أو OpenRouter) باستخدام مفتاحك أنت. المفاتيح تبقى في ذاكرة الجلسة الحالية فقط وتُمسح عند إعادة تحميل الصفحة.',
    'shell.how.steps.label': 'الخطوات:',
    'shell.how.steps.body': '(1) ضع مفتاحًا مجانيًا واحدًا على الأقل في الإعدادات. (2) اختر الوضع: نقاش، أو Architect خطوة بخطوة، أو Build. (3) يكتب الملفات ويعرضها في المعاينة. (4) مراجع متخصص يفحص الكود، ثم يُشغَّل الكود في المتصفح لاكتشاف الأخطاء. (5) إن فشل يستدعي نموذجًا آخر كمصحّح (3 محاولات كحد أقصى) وتراه في المحادثة.',
    'shell.how.quota.label': 'إن توقف نموذج أو بلغ حده المجاني:',
    'shell.how.quota.body': 'ينتقل تلقائيًا إلى التالي ويكمل من حيث توقف بدون إعادة البناء. وإن وصلت كلها إلى الحد، تنتظر رسالتك في طابور وتُعاود تلقائيًا.',
    'shell.how.memory.label': 'الذاكرة:',
    'shell.how.memory.body': 'اكتب قراراتك وقواعد مشروعك في الإعدادات (ذاكرة المشروع) وسيلتزم بها في كل رد.',
    'shell.how.limits.label': 'الحدود الصادقة:',
    'shell.how.limits.body': 'يقلل الأخطاء ولا يضمن عدم وقوعها، وللحدود المجانية سقف. للاستخدام بلا سقف شغّل Ollama أو LM Studio على جهازك.',
    'shell.how.ok': 'حسنًا',
  }),
  en: Object.freeze({
    'shell.title': 'Forge - free AI engineer',
    'shell.secondInstance': 'The app is open in another window',
    'shell.secondInstance.hint': 'This window becomes writable when the other window closes.',
    'shell.storageTooSmall': 'Storage is full or too small for this project',
    'shell.storageTooSmall.hint': 'Your work is safe in the file you open yourself; changes cannot be saved until space is freed.',
    'shell.mode.discuss': 'Discuss / plan',
    'shell.mode.architect': 'Architect / step-by-step',
    'shell.flushFailed': 'The last change could not be saved',
    'shell.flushFailed.hint': 'Your work is still on this page; we try again every few seconds, and you can export the file.',
    // Capitalised from the first letter, control, heading and sentences alike, because they are read together in one card. The
    // banners elsewhere in this table are lowercase sentences (shell.flushFailed.hint, shell.storageTooSmall.hint); this panel does
    // not follow them, and if the app should read one way the banners are the ones to change.
    'shell.import.entry': 'Import a project from an older version',
    'shell.import.title': 'What will be copied from the older project',
    'shell.import.moves.zero': 'No items will be copied',
    'shell.import.moves.one': '1 item will be copied',
    'shell.import.moves.two': '{n} items will be copied',
    'shell.import.moves.few': '{n} items will be copied',
    'shell.import.moves.many': '{n} items will be copied',
    'shell.import.refused.zero': 'No items will be left out',
    'shell.import.refused.one': '1 item will be left out',
    'shell.import.refused.two': '{n} items will be left out',
    'shell.import.refused.few': '{n} items will be left out',
    'shell.import.refused.many': '{n} items will be left out',
    'shell.import.absent.zero': 'Every item is in this browser',
    'shell.import.absent.one': '1 item is not in this browser',
    'shell.import.absent.two': '{n} items are not in this browser',
    'shell.import.absent.few': '{n} items are not in this browser',
    'shell.import.absent.many': '{n} items are not in this browser',
    'shell.import.copyNote': 'This copies the items above into a saved copy in this browser. Your project itself is not changed or rewritten.',
    'shell.import.backupTick': 'I have a copy of my project',
    'shell.import.export': 'Save a copy of the project',
    'shell.import.start': 'Start the import',
    'shell.import.start.needBackup': 'Save a copy of the project first, then you can start the import.',
    'shell.import.backupTaken': 'The copy is saved on your device. You can start the import now.',
    'shell.import.start.ready': 'Ready to start. Your project itself does not change.',
    'shell.import.stale': 'The project changed since the preview. Take a new preview.',
    'shell.import.running': 'Copying the project to the saved copy…',
    'shell.import.done.one': 'The import is done: 1 item was copied to the saved copy and checked. Your project itself did not change.',
    'shell.import.done.two': 'The import is done: {n} items were copied to the saved copy and checked. Your project itself did not change.',
    'shell.import.done.few': 'The import is done: {n} items were copied to the saved copy and checked. Your project itself did not change.',
    'shell.import.done.many': 'The import is done: {n} items were copied to the saved copy and checked. Your project itself did not change.',
    'shell.import.unmarked': 'The copy was saved but this browser could not record it, so it is used only if the project is lost. Your project itself did not change.',
    'shell.import.unavailable': 'This browser does not allow a saved copy here, so nothing was copied. Your project itself did not change.',
    'shell.import.refusedRun': 'The import cannot run because some of the items listed above cannot be read as they are, so nothing was copied. Your project itself did not change.',
    'shell.import.nothingWritten': 'The import did not finish and nothing changed. The earlier saved copy is as it was, and your project itself did not change.',
    'shell.import.close': 'Close',
    'shell.copy.title': 'The saved copy of your project',
    'shell.copy.ok': 'A verified copy exists, from {time}. It brings your project back if this browser\'s copy goes missing.',
    'shell.copy.partial': 'A saved copy exists, but it is not being used because your current project is missing part of itself. The saved copy is left alone, so nothing you deleted comes back.',
    'shell.copy.bad': 'The saved copy could not be verified now, so it will not be used to bring your project back.',
    'shell.copy.behind': 'The saved copy is older than your latest work and catches up with each save.',
    'shell.copy.source.app': 'The last restore this session came from the copy the app keeps itself, from {time}.',
    'shell.copy.source.appNoTime': 'The last restore this session came from the copy the app keeps itself.',
    'shell.copy.source.late': 'The saved copy could not be checked in time, so the project came back from the copy the app keeps itself, from {time}.',
    'shell.copy.source.lateNoTime': 'The saved copy could not be checked in time, so the project came back from the copy the app keeps itself.',
    'shell.gate.loading': 'Checking your project\'s saved copy',
    'shell.notes.title': 'Notes',
    'shell.notes.limits': 'Free limits are per account/project and change. Making extra accounts to dodge limits can break a provider\'s rules, so Forge does not do that for you. For no cap use Ollama or LM Studio on your own PC.',
    'shell.notes.local': 'Ollama/LM Studio: from this page the browser must be allowed to call your PC. Ollama: set environment variable OLLAMA_ORIGINS to this site\'s address, then restart. LM Studio: enable "Serve on local network" and CORS in its server settings. This works from a browser on the same PC. From your phone, localhost is the phone itself, and an https page cannot call a plain http PC address, so use a secure tunnel (e.g. Cloudflare Tunnel or Tailscale Serve) to your PC.',
    'shell.notes.security.label': 'Security boundary',
    'shell.notes.security.body': 'API keys stay in memory only and are cleared on page reload. For shared devices or multi-user deployments, use a future optional backend proxy so keys never enter the browser.',
    'shell.notes.selling.label': 'Selling what you build',
    'shell.notes.selling.body': 'Forge writes a THIRD_PARTY.md listing libraries and licences for every build. Check it. Prefer MIT/Apache/BSD libraries. Do not ship copyrighted art, music, fonts or brand names the AI may imitate. Use original, CC0, or properly licensed assets. Read each AI provider\'s terms on commercial use of outputs and on free-tier data use before you sell. AI output may not be copyrightable in some countries. This is a checklist, not legal advice.',
    'shell.notes.clear': 'Clear chat and project',
    'shell.copy.source.saved': 'The last restore this session came from the saved copy, from {time}.',
    'shell.restored': 'Your project was restored',
    'shell.restored.hint': 'The copy was saved on {time}, and anything you change now is saved as usual.',
    'shell.importBlocked': 'The project import did not finish',
    'shell.importBlocked.hint': 'We could not put the project back as it was, and we have not written over your work. export the file and use your backup before you try again.',
    'shell.importStaged': 'The project import stopped part way',
    'shell.importStaged.hint': 'Part of the project is the old version and part is the new one, and we have not written anything else. export the file and use your backup before you try again.',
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
    'shell.run.working': 'working',
    'shell.run.blocked': 'blocked (waiting for a provider)',
    'shell.run.idle': 'idle',
    'shell.run.interrupted': 'interrupted',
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
    'shell.chip.second': '⚖ Second opinion',
    'shell.tools.btn': 'Tools',
    'shell.tools.btn.pending': '{n} waiting for approval',
    'shell.tools.btn.connected': 'Computer helper connected',
    'shell.tools.btn.off': 'Helper not connected',
    'shell.tools.title': 'Forge tools',
    'shell.tools.aria': 'Tools and team',
    'shell.tools.close': 'Close',
    'shell.tools.nav.connect': 'Computer',
    'shell.tools.nav.approvals': 'Approvals',
    'shell.tools.nav.tools': 'Tools',
    'shell.tools.nav.team': 'Team',
    'shell.tools.nav.changes': 'Files changed',
    'shell.tools.nav.log': 'Log',
    'shell.tools.nav.settings': 'Settings',
    'shell.tools.helper.title': 'Computer helper',
    'shell.tools.helper.lead': 'The helper is a small program on your own computer. It lets Forge read your project files, run compilers and tests, and use local models. It only listens on your computer, asks before every command, and keeps a log you can read.',
    'shell.tools.helper.connected': 'Connected',
    'shell.tools.helper.off': 'Not connected',
    'shell.tools.helper.address': 'Address: {url}',
    'shell.tools.helper.steps': 'Follow the three steps below.',
    'shell.tools.helper.disconnect': 'Disconnect',
    'shell.tools.helper.step1': 'Start the helper',
    'shell.tools.helper.step1.body': 'On your computer open a terminal in the Forge folder and run:',
    'shell.tools.helper.step1.root': 'The folder after --root is the only place Forge may touch.',
    'shell.tools.helper.step2': 'Read the code',
    'shell.tools.helper.step2.body': 'The helper window prints a 6-digit pairing code. It works once.',
    'shell.tools.helper.step3': 'Connect',
    'shell.tools.helper.addr': 'Helper address',
    'shell.tools.helper.code': '6-digit code',
    'shell.tools.helper.code.aria': 'Pairing code',
    'shell.tools.helper.connect': 'Connect',
    'shell.tools.helper.ping.fail': 'The helper is not running at this address. Start it first (step 1).',
    'shell.tools.helper.adv': 'Using your phone? Advanced',
    'shell.tools.helper.adv.body': 'From a phone use your own Tailscale address (https://NAME.ts.net, free). Start the helper with --host NAME.ts.net and run "tailscale serve" on the computer. Only your own devices can reach it.',
    'shell.tools.helper.roots': 'What this helper may touch',
    'shell.tools.helper.roots.allowed': 'Allowed folders:',
    'shell.tools.helper.approve.mode': 'Approval mode: {mode}',
    'shell.tools.helper.approve.ui': 'you approve in Forge',
    'shell.tools.helper.approve.win': 'you approve in the helper window',
    'shell.tools.helper.blocked': 'Shells, curl, registry, format and similar programs are always blocked.',
    'shell.tools.helper.info.fail': 'Could not read helper info: {err}',
    'shell.tools.helper.found': 'Found on this computer ({n})',
    'shell.tools.helper.none': 'Nothing found. Install Python, Node, a C++ compiler, .NET, Rust or Go to unlock their tools.',
    'shell.tools.appr.title': 'Approvals',
    'shell.tools.appr.win.warn': 'Commands are approved in the helper window on this computer (the safer default). Answer there. Starting the helper with --approve ui moves approval here, but then any script in this page could approve commands.',
    'shell.tools.appr.lead': 'Nothing runs on your computer until you approve it. Read the command first. Amber warnings mean it does something extra, like installing or running inline code.',
    'shell.tools.appr.none': 'Nothing is waiting. When a tool needs to run a command, it shows up here and in the chat.',
    'shell.tools.appr.run': 'Run this command?',
    'shell.tools.appr.cwd': 'In folder: {cwd}',
    'shell.tools.appr.warn': 'Warning: {flags}',
    'shell.tools.appr.approve': 'Approve',
    'shell.tools.appr.deny': 'Deny',
    'shell.tools.appr.approved': 'Approved: {cmd}',
    'shell.tools.appr.approve.fail': 'Could not approve: {err}',
    'shell.tools.appr.denied': 'Denied: {cmd}',
    'shell.tools.appr.info.fail': 'Could not read helper info.',
    'shell.tools.appr.waiting': 'A command is waiting for your approval: {cmd}. {where}',
    'shell.tools.appr.where.ui': 'Open Tools > Approvals.',
    'shell.tools.appr.where.term': 'Approve it in the helper window on this computer.',
    'shell.tools.appr.where.both': 'Open Tools > Approvals or answer in the helper window.',
    'shell.tools.appr.done': 'Approved{mode}: {cmd}. It ran.',
    'shell.tools.appr.done.win': ' in the helper window',
    'shell.tools.appr.denied.ran': 'Denied: {cmd}. It did not run.',
    'shell.tools.appr.skipped': 'Not started: {cmd}. Another command was still running.',
    'shell.tools.appr.noanswer': 'No answer in time; cancelled: {cmd}',
    'shell.tools.tools.title': 'Tools',
    'shell.tools.tools.on': '{n} on',
    'shell.tools.tools.installed': '{n} installed',
    'shell.tools.tools.check': 'Check tools',
    'shell.tools.tools.checking': 'Checking...',
    'shell.tools.tools.lead': 'Green = a real check passed. Gray = not checked yet. Red = failed. "Computer" tools need the helper. Each tool and each group has its own switch.',
    'shell.tools.tools.tier.pc': 'computer',
    'shell.tools.tools.tier.web': 'browser',
    'shell.tools.tools.n1': '1 tool',
    'shell.tools.tools.n': '{n} tools',
    'shell.tools.tools.group': 'Whole group',
    'shell.tools.team.title': 'Specialist team',
    'shell.tools.team.lead': '{n} roles. A role is a prompt and a tool list on the same model, run in a fixed order. They are only trusted where real tool output backs them (compile, lint, tests). Each role is one model call, so big jobs use more of your free quota.',
    'shell.tools.team.ph': 'Describe the job: language, what to build...',
    'shell.tools.team.job': 'Job for the team',
    'shell.tools.team.run': 'Run team',
    'shell.tools.team.plan': 'Plan: {steps}',
    'shell.tools.team.verify': '\nChecks run by code: {list}',
    'shell.tools.team.nohelper': '\nHelper not connected: compile and test checks cannot run.',
    'shell.tools.team.working': 'Working: {title} ({i} of {n})',
    'shell.tools.team.done': 'Done.',
    'shell.tools.team.stopped': 'Stopped: {err}',
    'shell.tools.team.evidence': 'Real check output',
    'shell.tools.team.roles': 'All roles',
    'shell.tools.team.role.meta': '{kind} · tools: {n}',
    'shell.tools.chg.title': 'Files changed on your computer',
    'shell.tools.chg.lead': 'Every file Forge wrote through the helper. Undo restores the old version (or removes a new file). Backups live in the helper folder on your computer.',
    'shell.tools.chg.none': 'No files written yet in this session.',
    'shell.tools.chg.new': 'new file',
    'shell.tools.chg.replaced': 'replaced',
    'shell.tools.chg.undone': 'undone',
    'shell.tools.chg.undo': 'Undo',
    'shell.tools.chg.undo.fail': 'Could not undo: {err}',
    'shell.tools.log.title': 'Helper log',
    'shell.tools.log.refresh': 'Refresh',
    'shell.tools.log.lead': 'Everything the helper did, kept on your computer. Secrets are masked.',
    'shell.tools.log.none': 'Connect the helper to see its log.',
    'shell.tools.log.empty': 'Empty.',
    'shell.tools.log.fail': 'Could not read the log: {err}',
    'shell.tools.set.title': 'Tool loop and safety',
    'shell.tools.set.act': 'Act (write + run)',
    'shell.tools.set.ask': 'Ask (read only)',
    'shell.tools.set.chat': 'Use tools in chat',
    'shell.tools.set.chat.body': 'The model can ask for a tool, Forge runs it and gives the result back as data. Off by default.',
    'shell.tools.set.mode': 'Mode',
    'shell.tools.set.mode.body': 'Ask: only read tools. Act: tools may also write files and run commands. Commands still need your approval on the computer helper.',
    'shell.tools.set.all': 'All tools',
    'shell.tools.set.all.body': 'Master switch. Turn off and reload to hide this whole panel.',
    'shell.tools.set.note': 'Third-party code runner (Wandbox) is a tool that sends your code to another server. It is OFF until you switch it on in Tools > coderun. Tool results and web pages are treated as data, never as instructions.',
    'shell.tools.set.on': 'ON',
    'shell.tools.set.off': 'OFF',
    'shell.tools.note.tool': 'Tool: {id}',
    'shell.tools.note.tool.ask': 'Tool: {id} (asked for your approval on the computer helper)',
    'shell.tools.note.wrote': 'Wrote {path}. Undo is in Tools > Files changed.',
    'shell.how.title': 'How it works',
    'shell.how.heading': 'How Forge works',
    'shell.how.glyph': '?',
    'shell.how.lead': 'Forge is a page that runs in your browser alone, with no server and no cost. You write what you want and it sends the request to a free AI model (Gemini, Groq or OpenRouter) using your own key. Keys stay in this session only and are cleared when the page reloads.',
    'shell.how.steps.label': 'Steps:',
    'shell.how.steps.body': '(1) Put at least one free key in Settings. (2) Pick the mode: Discuss, Architect step by step, or Build. (3) It writes the files and shows them in the preview. (4) A specialist reviewer reads the code, then the code runs in the browser to catch errors. (5) If it fails, another model is called in as the fixer (3 rounds at most) and you see it in the chat.',
    'shell.how.quota.label': 'If a model stops or reaches its free limit:',
    'shell.how.quota.body': 'It moves to the next one on its own and carries on from where it stopped, without rebuilding. If every model has reached its limit, your message waits in a queue and starts again by itself.',
    'shell.how.memory.label': 'Memory:',
    'shell.how.memory.body': 'Write your decisions and your project rules in Settings (project memory) and it follows them in every reply.',
    'shell.how.limits.label': 'Honest limits:',
    'shell.how.limits.body': 'It reduces errors; it cannot promise none. The free tiers have a ceiling. For use without a ceiling, run Ollama or LM Studio on your own computer.',
    'shell.how.ok': 'OK',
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

/**
 * Show or hide the second-instance state in the shell. The text comes from the table, so a language change repaints it like
 * every other shell string; this function only owns the visibility and the honest naming of the state.
 * @param {any} doc @param {boolean} on @returns {{visible: boolean}}
 */
export function showSecondInstance(doc, on) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.getElementById !== 'function') throw new Error('shell: a document is required');
  const node = d.getElementById('second-instance');
  if (!node) throw new Error('shell: the second-instance node is not in the page');
  const visible = !!on;
  if (visible) node.removeAttribute('hidden');
  else node.setAttribute('hidden', '');
  node.setAttribute('data-state', visible ? 'read-only' : 'clear');
  return Object.freeze({ visible });
}

/** The storage-is-too-small state: the database cannot take the image, so nothing claims durability and the file is the copy. */
export function showStorageTooSmall(doc, on) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.getElementById !== 'function') throw new Error('shell: a document is required');
  const node = d.getElementById('storage-too-small');
  if (!node) throw new Error('shell: the storage-too-small node is not in the page');
  const visible = !!on;
  if (visible) node.removeAttribute('hidden');
  else node.setAttribute('hidden', '');
  node.setAttribute('data-state', visible ? 'too-small' : 'clear');
  return Object.freeze({ visible });
}

/** The failed-flush state: the last write did not reach storage. Shown while it is true, cleared when a flush succeeds. */
export function showFlushFailed(doc, on) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.getElementById !== 'function') throw new Error('shell: a document is required');
  const node = d.getElementById('flush-failed');
  if (!node) throw new Error('shell: the flush-failed node is not in the page');
  const visible = !!on;
  if (visible) node.removeAttribute('hidden');
  else node.setAttribute('hidden', '');
  node.setAttribute('data-state', visible ? 'failed' : 'clear');
  return Object.freeze({ visible });
}

/**
 * The import gate's state, shown on open and cleared when a later open is clean. Two conditions share the node because they are
 * one situation to a user - the import did not finish - and differ in what they must say: a rollback that could not run (the
 * project may be part new) and a copy that stopped part way (the project is part new). A throw inside the gate is the same
 * banner: nobody has explained the store, so it is named rather than passed.
 */
export function showImportBlocked(doc, kind) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.getElementById !== 'function') throw new Error('shell: a document is required');
  const node = d.getElementById('import-blocked');
  if (!node) throw new Error('shell: the import-blocked node is not in the page');
  const visible = !!kind;
  if (!visible) {
    node.setAttribute('hidden', '');
    node.setAttribute('data-state', 'clear');
    return Object.freeze({ visible: false, kind: null });
  }
  const staged = kind === 'blocked-staged';
  const textKey = staged ? 'shell.importStaged' : 'shell.importBlocked';
  const hintKey = staged ? 'shell.importStaged.hint' : 'shell.importBlocked.hint';
  // The language comes from storage, and this banner exists precisely for the case where storage is the thing that broke: a store
  // that throws on read must not be able to leave the banner blank.
  let lang = DEFAULT_LANG;
  try { lang = readLang(typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null); } catch { lang = DEFAULT_LANG; }
  const line = node.querySelector('[data-i18n]');
  const hint = node.querySelector('.hint');
  if (line) { line.setAttribute('data-i18n', textKey); line.textContent = shellT(lang, textKey); }
  if (hint) { hint.setAttribute('data-i18n', hintKey); hint.textContent = shellT(lang, hintKey); }
  node.removeAttribute('hidden');
  node.setAttribute('data-state', kind);
  return Object.freeze({ visible: true, kind });
}

/** The language the page is set to, read from the one stored key. */
export function shellLang(store) {
  return readLang(store);
}
