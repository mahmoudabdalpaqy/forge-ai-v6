// The tools' names in Arabic, one short label per tool id.
//
// Why this file exists: the tool list is drawn from `records.generated.js`, which is generated from the live registry and
// compared byte for byte by `tests/tool-runtime/manifest.test.js` - so a label cannot live in that file without breaking the
// drift check. The labels live here instead, keyed by the same ids, and a test asserts that this table and the registry hold
// exactly the same ids in both directions: a tool added to the registry without a label fails, and a label for a tool that no
// longer exists fails.
//
// Register: Fusha, short, and a name rather than a sentence - this is a list a person scans on a phone. Command passthroughs
// (cargo build, git status, npm test) are named for what they do in Arabic and keep their Latin id in the row's `title` and
// `data-tool-id`, so the id is still there for anyone who needs it. `project.write` is deliberately Latin: it is the one id
// the user and the assistant both refer to by name, and renaming it in the interface would break that reference.
//
// Plain text only, drawn through textContent like every other string in this panel.

/** Arabic label per tool id. One entry per record in `records.generated.js`, checked by the test. */
export const TOOL_LABELS = Object.freeze({
  'cargo.build': 'بناء Rust',
  'cargo.check': 'فحص Rust',
  'cargo.clippy': 'تنقيح Rust',
  'cargo.fmt': 'تنسيق Rust',
  'cargo.run': 'تشغيل Rust',
  'cargo.test': 'اختبارات Rust',
  'clang.build': 'بناء C/C++ بـ clang',
  'cmake.build': 'بناء بـ CMake',
  'cmake.configure': 'تهيئة CMake',
  'crossref.search': 'بحث في الأوراق العلمية',
  'currency.rates': 'أسعار العملات',
  'dotnet.build': 'بناء .NET',
  'dotnet.format': 'تنسيق .NET',
  'dotnet.new': 'مشروع .NET جديد',
  'dotnet.run': 'تشغيل .NET',
  'dotnet.test': 'اختبارات .NET',
  'ffmpeg.convert': 'تحويل وسائط',
  'format.code': 'تنسيق الكود',
  'fs.list': 'عرض مجلد',
  'fs.read': 'قراءة ملف',
  'fs.search': 'بحث في النص',
  'fs.undo': 'تراجع عن كتابة',
  'fs.write': 'كتابة ملف',
  'game.palette': 'لوحة ألوان',
  'game.scaffold': 'لعبة جديدة',
  'game.sprite': 'رسم صورة SVG',
  'game.templates': 'قوالب ألعاب',
  'game.verify': 'فحص مشروع لعبة',
  'gcc.build': 'بناء C بـ gcc',
  'git.add_all': 'إضافة كل التغييرات',
  'git.branch': 'فروع Git',
  'git.commit': 'حفظ تغييرات Git',
  'git.diff': 'فروق Git',
  'git.init': 'تهيئة Git',
  'git.log': 'سجل Git',
  'git.status': 'حالة Git',
  'github.file': 'ملف من GitHub',
  'github.issues': 'قضايا GitHub',
  'github.repo': 'معلومات مستودع GitHub',
  'github.tree': 'ملفات مستودع GitHub',
  'go.build': 'بناء Go',
  'go.fmt': 'تنسيق Go',
  'go.run': 'تشغيل Go',
  'go.test': 'اختبارات Go',
  'go.vet': 'فحص Go',
  'godot.check': 'فحص سكربت Godot',
  'godot.export': 'تصدير Godot',
  'godot.import': 'استيراد Godot',
  'godot.run_script': 'تشغيل سكربت Godot',
  'gpp.build': 'بناء C++ بـ g++',
  'hn.top': 'أخبار Hacker News',
  'images.search': 'صور حرة الترخيص',
  'markdown.render': 'تحويل Markdown إلى HTML',
  'node.check': 'فحص صياغة JS',
  'node.run': 'تشغيل ملف Node',
  'node.test': 'اختبارات Node',
  'npm.audit': 'تدقيق حزم npm',
  'npm.info': 'معلومات حزمة npm',
  'npm.install': 'تثبيت حزم npm',
  'npm.run': 'تشغيل سكربت npm',
  'npm.test': 'اختبارات npm',
  'ollama.list': 'النماذج المحلية',
  'pc.exec': 'تشغيل برنامج',
  'pc.toolchains': 'الأدوات المثبتة',
  'project.write': 'project.write',
  'pypi.info': 'معلومات حزمة PyPI',
  'python.compile': 'فحص صياغة Python',
  'python.format': 'تنسيق Python',
  'python.lint': 'تنقيح Python',
  'python.run': 'تشغيل ملف Python',
  'python.test': 'اختبارات Python',
  'rg.search': 'بحث سريع ripgrep',
  'stack.search': 'بحث في Stack Overflow',
  'util.base64': 'ترميز Base64',
  'util.diff': 'فروق بين نصين',
  'util.hash': 'بصمة نص',
  'util.json': 'فحص JSON',
  'util.regex': 'اختبار تعبير نمطي',
  'wandbox.run': 'تشغيل كود عبر الإنترنت',
  'weather.now': 'حالة الطقس',
  'web.read': 'قراءة صفحة ويب',
  'wiki.search': 'بحث في ويكيبيديا',
  'wiki.summary': 'ملخص ويكيبيديا',
});

/** Ids whose label is deliberately not Arabic, and why. The register test reads this, so the exception cannot spread. */
export const LATIN_LABEL_IDS = Object.freeze(['project.write']);

/**
 * A Latin run inside an Arabic label, wrapped in a left-to-right isolate (U+2066 ... U+2069).
 *
 * Without it the bidi algorithm reorders the pieces around the slashes: "بناء C/C++ بـ clang" came out on a 380px screen as
 * "clang بـ ++C/C بناء", which reads as a different tool. The isolates are invisible; they only stop the neutral characters
 * (slash, plus, dot, hyphen) from being treated as right-to-left separators.
 */
const LATIN_RUN = /[#.]?[A-Za-z][A-Za-z0-9+#/._-]*/g;
const LRI = '\u2066';
const PDI = '\u2069';

/** The label as it should be drawn: Arabic text plain, a Latin run isolated so it stays one word. */
export function drawableLabel(label) {
  const text = String(label ?? '');
  if (!/[\u0600-\u06FF]/.test(text)) return text;
  return text.replace(LATIN_RUN, (run) => LRI + run + PDI);
}

/**
 * The name to draw for a tool. Arabic is the label above (with its Latin runs isolated so bidi cannot reorder them); English is
 * the id, which is what the panel showed before labels existed and what the English reader already knows from the docs. An id
 * with no label is drawn as it is rather than throwing: a list row that says something unexpected beats a panel that stops
 * halfway.
 * @param {string} id @param {string} [lang] @returns {string}
 */
export function toolLabel(id, lang) {
  const key = typeof id === 'string' ? id : String(id ?? '');
  if (lang !== 'ar') return key;
  return Object.prototype.hasOwnProperty.call(TOOL_LABELS, key) ? drawableLabel(TOOL_LABELS[key]) : key;
}

/** Every id this table names, sorted: the test compares it with the registry's ids. */
export function labelIds() {
  return Object.keys(TOOL_LABELS).sort();
}
