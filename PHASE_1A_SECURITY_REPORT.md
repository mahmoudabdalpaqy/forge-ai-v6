# تقرير المرحلة الأولى (Phase 1A): التحصين الأمني والاختبارات التلقائية — Forge AI

## 1. ملخص حالة الأمان قبل الإصلاح

بعد فحص جميع ملفات المشروع الأصلية (`index.html`, `style.css`, `app.js` إلى `app13.js`) المحفوظة دون تعديل في `original/` و`public/assets/aistudio/`، تم تحديد خمس مشكلات أمنية وتشغيلية رئيسية:

1. **اختبار النقر العشوائي (`app13.js`)**: دالة `clickScript()` كانت تنقر تلقائيًا على أزرار الإرسال (`input[type=submit]`) وأي عنصر `[onclick]` وأزرار قد تؤدي إلى الحذف أو الإرسال أو إجراءات مدمرة، كما كانت تستبدل `window.confirm = () => true` و`window.prompt = () => 'test'` مما يوافق تلقائيًا على نوافذ التأكيد.
2. **تخزين مفاتيح API بشكل دائم (`app.js`)**: كانت المفاتيح تُحفظ بنص صريح ضمن `forge.cfg` في `localStorage`، وتُحقن داخل `value="${e.key||''}"` في `innerHTML` داخل شاشة الإعدادات، مع احتمال تسربها في رسائل الأخطاء أو عناوين الطلبات.
3. **تبديل المتغير العام `files` في `gateCheck` (`app9.js`)**: كانت `gateCheck(fs)` تغيّر المتغير العام `files` إلى نسخة مؤقتة أثناء انتظار `await runCheck()` ثم تعيد قيمته، مما يفتح باب التداخل بين العمليات المتزامنة أو قراءة ملفات مؤقتة غير محققة من عمليات أخرى (`save()`, `render()`, `cpMake()`).
4. **ثغرات `postMessage` وصلاحيات المعاينة (`index.html`, `app2.js`, `app13.js`)**:
   - احتوى `#frame` على `allow-popups` بدون حاجة أساسية.
   - اعتمدت `sandboxRun()` على معرف جلسة ضعيف (`'f' + Math.random()`)، واستخدمت `'*'` كوجهة في `postMessage`، ولم تتحقق من `e.source` أو `e.origin` أو رمز جلسة سري أو بنية الرسالة ونوع بياناتها.
5. **ثغرات حقن HTML / XSS (`app.js`, `app3.js`)**:
   - في `app.js` (`settings()`): تم تمرير `epName(e)`, `e.why`, `e.url`, `e.model`, وقائمة النماذج القادمة من استجابة `/models` عن بُعد مباشرةً داخل `innerHTML`.
   - في `app3.js` (`settings()`): تم تمرير مخرجات `light(k)` (التي تتضمن `e.why`) داخل `innerHTML`.
   - في `app4.js` (`#impp`): استيراد JSON دون تنظيف مفاتيح الكائنات (`__proto__`, `constructor`, `prototype`).

---

## 2. الملفات التي تم تعديلها

تم تنفيذ التعديلات في نسخة العمل المستقلة في جذر المشروع مع إبقاء النسخة الأصلية غير معدّلة في `original/` و`public/assets/aistudio/`:

- `index.html`
- `app.js`
- `app2.js`
- `app3.js`
- `app4.js`
- `app5.js`
- `app6.js`
- `app7.js`
- `app8.js`
- `app9.js`
- `app13.js`
- `package.json`
- `vite.config.ts`
- `tsconfig.json`
- `metadata.json`

*(الملفات `style.css`, `app10.js`, `app11.js`, `app12.js` نُسخت كما هي إلى نسخة العمل لعدم وجود حاجة لتعديلها).*

---

## 3. وصف دقيق لكل تعديل

1. **`app13.js` — Safe Interaction Testing**:
   - استبدال `clickScript()` بقائمة سماح صارمة (`SAFE_CLICK_SELECTOR`) ودالة تصنيف وفحص `isSafeClickTarget(el)`.
   - منع النقر على أزرار الحذف/المسح/الإزالة (`delete/remove/clear/reset` وما يقابلها بالعربية مثل `حذف/مسح/إزالة/تفريغ`)، أزرار الإرسال والنشر (`submit/send/publish/save/confirm` وما يقابلها بالعربية، بما فيها `input[type=submit]` و`<button>` الافتراضي داخل `<form>` و`formaction`)، أزرار الدفع والشراء (`pay/purchase/checkout` / `دفع/شراء`)، أزرار تسجيل الخروج (`logout/sign out` / `خروج`)، الروابط الخارجية أو `target="_blank"` أو `download`، ومعالجات `onclick` الخطرة (`fetch`, `XMLHttpRequest`, `submit`, `location=`, `open`).
   - إزالة تعطيل نوافذ التأكيد (`window.confirm = () => true` و`window.prompt = () => 'test'`), وإضافة منع `submit` في طور الالتقاط (`capture`) داخل صفحة الاختبار.
   - تطبيق حد أقصى لعدد العناصر (`25`) وللمدة الزمنية (`3500ms`)، وعزل أخطاء كل عنصر داخل `try/catch` وتسجيل حالة كل عنصر (`CLICKTEST`, `CLICKSKIP`, `CLICK #`, `CLICKOK #`, `ERROR`, `CLICKTIMEOUT`, `CLICKDONE`).
   - تمرير `fileMap` صراحةً في `clickTest(fileMap = files)` و`runCheck(fileMap = files)`.

2. **`app.js` و`app2.js`–`app7.js` — حماية مفاتيح API**:
   - حفظ المفاتيح في الذاكرة فقط أثناء الجلسة داخل `_memKeys` عبر دوال `getApiKey`, `setApiKey`, `clearApiKey`, `hasApiKey`, `maskApiKey`.
   - تنظيف أي مفاتيح قديمة مخزنة سابقًا في `forge.cfg` بـ `localStorage` فور تحميل الصفحة (`sanitizeCfgForStorage`)، وطلب المفتاح مجددًا بعد إعادة تحميل الصفحة.
   - الحفاظ على إعدادات المزودين (النوع، النموذج، الترتيب، رابط المزود المخصص، والمزودين المحليين Ollama وLM Studio بدون مفتاح).
   - إضافة `redactSecrets()` لتنقيح المفاتيح النشطة و`?key=` و`Bearer` و`x-goog-api-key` وبادئات المفاتيح المعروفة من رسائل الأخطاء (`stream`, `listModels`, `ask`, `testProv`, `runSave`) وسجل المحادثة (`add`, `fill`) والنسخ الاحتياطي وتصدير المشروع (`buildProjectExport`) وتنزيل `.zip`.
   - إخفاء المفتاح في واجهة الإعدادات (عرض القناع `AIza••••1234` فقط في `placeholder` دون وضع المفتاح الخام في `innerHTML` أو `value`).

3. **`app9.js` و`app.js`, `app2.js`, `app3.js`, `app13.js` — إصلاح `gateCheck` دون تعديل `files` العام**:
   - إزالة تبديل المتغير العام `files` نهائيًا من `gateCheck`.
   - تعديل `assemble(fileMap)`, `runPy(code, fileMap)`, `checkWeb(fileMap)`, `runCheck(fileMap)`, `clickTest(fileMap)`, و`gateCheck(fs, baseFiles, checkFn)` للعمل على نسخة مستقلة معزولة `buildGateSnapshot(fs, baseFiles)`.
   - الحفاظ الكامل على Checkpoints (`cpMake`), Held Patch (`heldPatch` وزر `Apply anyway`), Rollback (`cpRevert`), Auto Gate, ومحاولة الإصلاح التلقائي الواحدة.
   - معالجة `EvalError` في `staticErrs()` عند تفعيل سياسات CSP صارمة دون تنفيذ الكود.

4. **`index.html` و`app2.js` — حماية Preview و`postMessage`**:
   - إزالة `allow-popups` من `#frame` في `index.html` والإبقاء على `sandbox="allow-scripts allow-modals allow-forms allow-pointer-lock"` مع عدم إضافة `allow-same-origin` وإضافة `referrerpolicy="no-referrer"`.
   - توليد معرف جلسة مشفر (`newSandboxSessionId`) و`token` مستقل لكل تشغيل في `sandboxRun()`.
   - استخدام `sandboxTargetOrigin()` لتحديد وجهة `postMessage` بأصل الصفحة (`location.origin`) بدل `'*'` عند توفره.
   - التحقق الصارم في `isValidSandboxMessage()` من `e.source === f.contentWindow`, `e.origin`, نوع الكائن (غير مصفوفة), تطابق `fid` و`token`, القائمة المسموحة لـ `type`, ونوع النص `m`، مع حدود لعدد الرسائل وطولها.
   - تنظيف المؤقت (`clearTimeout`) ومستمع `message` (`removeEventListener`) وعنصر `iframe` عند الانتهاء أو انتهاء المهلة لمنع الرسائل المتأخرة والتداخل بين الجلسات.

5. **`app.js`, `app3.js`, `app4.js`, `app6.js`, `app8.js` — مراجعة XSS وحقن HTML**:
   - استبدال بناء HTML النصي في `settings()` (`app.js` و`app3.js`) بإنشاء عناصر DOM آمنة (`document.createElement`, `.textContent`, `.value`, `new Option(...)`) وفحص الروابط (`isSafeHttpUrl`).
   - استخدام `textContent = ''` عند تفريغ الحاويات بدل `innerHTML = ''`.
   - التحقق من استيراد المشاريع والنسخ الاحتياطي عبر `sanitizeProjectImport()` و`sanitizeFilesMap()` و`sanitizeHistList()` لمنع حقن مفاتيح `__proto__` / `constructor` / `prototype`.

---

## 4. الملفات الجديدة التي تمت إضافتها

- `original/*`: نسخة مرجعية غير معدلة من الملفات الـ 15 الأصلية.
- `scripts/check-syntax.mjs`: سكربت فحص Syntax عبر `node --check` يعمل على Windows وLinux/macOS.
- `tests/helpers/fixtures.js`: بيئة اختبار خفيفة في Node (`vm` + Mock DOM/Browser) تحمّل ملفات Forge الحقيقية بالترتيب نفسه.
- `tests/security/click-test.test.js`: اختبارات أمان Safe Interaction Testing.
- `tests/security/api-keys.test.js`: اختبارات أمان دورة حياة مفاتيح API ومنع تخزينها وتنقيح الأخطاء والتصدير.
- `tests/security/gate-check.test.js`: اختبارات عزل `gateCheck` والتزامن وHeld Patch وRollback.
- `tests/security/preview-messaging.test.js`: اختبارات صلاحيات iframe والتحقق من رسائل `postMessage` وتنظيف الجلسات.
- `tests/security/xss.test.js`: اختبارات XSS (`<img src=x onerror=alert(1)>` و`<script>alert(1)</script>`) وحماية الاستيراد.
- `tests/compatibility.test.js`: اختبارات توافق أوضاع Discuss / Architect / Build / Spec و`runPy` وOllama.
- `PHASE_1A_SECURITY_REPORT.md`: هذا التقرير.
- `PHASE_1A_CHANGELOG.md`: سجل التعديلات التفصيلي.
- `walkthrough.md`: ملخص الحماية والتحقق العملي (PoC).

---

## 5. عدد الاختبارات التي تم تشغيلها

- إجمالي اختبارات الأمان (`npm run test:security`): **14 اختبارًا**.
- إجمالي الاختبارات الكاملة (`npm test` = اختبارات الأمان + اختبارات التوافق): **16 اختبارًا**.

---

## 6. عدد الاختبارات الناجحة والفاشلة

- `npm run test:security`: **14 ناجح / 0 فاشل** (تم التنفيذ الفعلي).
- `npm test`: **16 ناجح / 0 فاشل** (تم التنفيذ الفعلي).

---

## 7. نتيجة فحص Syntax

- `npm run check:syntax` (`node scripts/check-syntax.mjs`): **نجحت جميع الملفات الـ 21 (`app.js`–`app13.js`, `scripts/check-syntax.mjs`, `tests/helpers/fixtures.js`, وجميع ملفات الاختبار الـ 6)** في اجتياز `node --check` دون أي أخطاء.
- `npm run build` (`vite build`) و`npm run lint` (`tsc --noEmit`): نجحا دون أخطاء.

---

## 8. الاختبارات التي تعذر تشغيلها وسبب ذلك

- **تشغيل المتصفح الحقيقي (Chromium/Playwright) وPyodide CDN الحقيقي**: لم يتم تشغيل اختبار متصفح حقيقي تلقائيًا لأن البيئة لا تتضمن إطار اختبارات متصفح مثل Playwright، ولأن تحميل Pyodide ومزودي الذكاء الاصطناعي الخارجيين يتطلب اتصالًا حيًا ومفاتيح API حقيقية. تم التحقق من منطق `app.js`–`app13.js` فعليًا عبر محاكاة DOM و`vm` ومحرّك `node:test` دون مفاتيح حقيقية أو اتصال خارجي، كما تظل قائمة التحقق اليدوية أدناه مطلوبة على المتصفح.

---

## 9. المخاطر الأمنية التي ما زالت موجودة (حدود تطبيق المتصفح)

1. **حدود تخزين المفاتيح في الذاكرة داخل المتصفح**:
   - نقل المفتاح إلى الذاكرة يمنع بقاءه في `localStorage` و`IndexedDB` والملفات المصدّرة، لكنه **لا يحمي** المفتاح من القراءة عبر أدوات المطور (DevTools) أو أي إضافة متصفح خبيثة أو أي ثغرة XSS إن وُجدت في نفس الأصل أثناء فتح الجلسة.
   - **التوصية المستقبلية (مرحلة منفصلة)**: إضافة خادم وسيط اختياري (Backend Proxy) يحتفظ بمفاتيح API على الخادم ولا يمررها للمتصفح عند استخدام Forge في بيئات إنتاجية أو أجهزة مشتركة.
2. **معاينة `index.html` عند فتح التطبيق عبر `file://`**:
   - عند فتح Forge مباشرة كبروتوكول `file://` يكون `location.origin === 'null'`، فيضطر `sandboxTargetOrigin()` للعودة إلى `'*'` وفق قيود المتصفح. يُنصح دائمًا بتشغيل Forge عبر خادم محلي (`http://localhost:...`) أو HTTPS.
3. **استيراد مكتبات CDN داخل المشاريع المبنية**:
   - تعتمد المعاينة أو تشغيل Python (`Pyodide`) أو `JSZip` على تحميل ملفات من `cdn.jsdelivr.net`. يُستحسن في مراحل لاحقة تثبيت التجزئة (`integrity` / SRI) أو الاستضافة المحلية.

---

## 10. التغييرات التي قد تؤثر على تجربة المستخدم

1. **إعادة إدخال مفاتيح API بعد إعادة تحميل الصفحة**: نظرًا لعدم حفظ المفاتيح في `localStorage`، سيحتاج المستخدم لإدخال مفتاح المزود السحابي مرة واحدة في الإعدادات عند كل جلسة/إعادة تحميل (بينما تبقى أسماء النماذج والترتيب والمزودون المحليون مثل Ollama محفوظة).
2. **منع النوافذ المنبثقة من المعاينة**: إزالة `allow-popups` من `#frame` تمنع أي تطبيق مبني في المعاينة من فتح نوافذ أو تبويبات جديدة عبر `window.open` أو `target="_blank"`.
3. **اختبار التفاعل الآمن (`Click Test`)**: لم يعد يختبر أزرار الحذف أو الإرسال أو الروابط الخارجية أو العناصر غير المدرجة في قائمة السماح، وقد يسجّل تخطيها (`CLICKSKIP`) بدل اختبارها.

---

## 11. طريقة تشغيل الاختبارات على Windows

افتح **PowerShell** أو **Command Prompt** داخل مجلد المشروع (تأكد من تثبيت Node.js v20+ أو v22):

```powershell
# 1) فحص Syntax لجميع ملفات JavaScript
npm run check:syntax

# 2) تشغيل اختبارات الأمان فقط
npm run test:security

# 3) تشغيل جميع الاختبارات (الأمان + التوافق)
npm test
```

أو باستخدام Node مباشرة على Windows:

```powershell
node scripts/check-syntax.mjs
node --test tests/security/*.test.js
node --test tests/security/*.test.js tests/compatibility.test.js
```

---

## 12. قائمة تحقق يدوية لتجربة Forge بعد الإصلاح

- [ ] افتح Forge عبر خادم محلي (`npm run dev` ثم `http://localhost:3000`) وتأكد من عدم وجود أخطاء في Console.
- [ ] افتح **Settings**، وأدخل مفتاح API تجريبيًا/حقيقيًا ثم اضغط **Load models / test**، وتأكد أن حقل الإدخال لا يعرض المفتاح، وأن `Application -> Local Storage -> forge.cfg` و`IndexedDB` لا يحتويان أي حقل `key`.
- [ ] أعد تحميل الصفحة (`F5`) وتأكد أن النموذج وإعدادات المزودين محفوظة، بينما يُطلب إدخال المفتاح مجددًا.
- [ ] جرب **Discuss** ثم **Architect** ثم **Build** وتأكد من توليد الملفات وعرضها في تبويبي **Files** و**Preview**.
- [ ] جرب **Export project** وتأكد أن ملف `forge-project.json` الناتج خالٍ من أي مفتاح API، ثم جرب **Import project** واستعادة المشروع.
- [ ] جرب **Checkpoints -> Revert** و**Undo last build** وتأكد من استعادة النسخة السابقة بنجاح.
- [ ] جرب صفحة تحتوي على كود Python (`main.py`) واضغط **Run Python** في المعاينة.
- [ ] جرب مزودًا محليًا مثل **Ollama** بدون مفتاح API وتأكد من استمرار عمله.
