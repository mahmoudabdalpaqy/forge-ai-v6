// The tools' Arabic names: one label per registry id, short, Fusha, and unique in the list a person reads.
//
// The table cannot live in records.generated.js (that file is generated and compared byte for byte), so this test is what keeps
// labels.js and the registry from drifting apart in either direction: a tool added without a label fails, and a label for a tool
// that no longer exists fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';
import { TOOL_LABELS, LATIN_LABEL_IDS, toolLabel, labelIds } from '../../packages/tool-runtime/labels.js';

const IDS = TOOL_RECORDS.map((r) => r.id).sort();

/** The same colloquial markers the string table is checked for: the interface is Fusha, the chat with the user is not. */
const COLLOQUIAL = Object.freeze(['مش', 'لسه', 'ده', 'اللي', 'مفيش', 'جاي', 'عشان', 'دلوقتي', 'كده', 'بقى', 'حاجة', 'بتاع', 'زي', 'خلاص', 'برضه', 'يعني', 'فوقفنا', 'اتعملت', 'هيشغّل', 'أونلاين']);

/** True when `text` contains `word` as a whole word, so "زيادة" does not read as "زي". */
function hasWord(text, word) {
  const edge = '[\\s،؛:.!؟«»()\\[\\]"\\\'-]';
  return new RegExp(`(^|${edge})${word}($|${edge})`).test(String(text));
}

test('labels: exactly one label per registry id, and no label without a tool', () => {
  assert.deepEqual(labelIds(), IDS, 'a tool without a label, or a label without a tool, is the drift this test exists for');
  assert.equal(IDS.length, TOOL_RECORDS.length);
});

test('labels: every label is Arabic except the ones the user refers to by name', () => {
  for (const [id, label] of Object.entries(TOOL_LABELS)) {
    assert.equal(typeof label, 'string', id);
    assert.ok(label.trim().length > 0, `${id} is empty`);
    if (LATIN_LABEL_IDS.includes(id)) {
      assert.equal(/[\u0600-\u06FF]/.test(label), false, `${id} is deliberately Latin`);
    } else {
      assert.match(label, /[\u0600-\u06FF]/, `${id} has no Arabic letter`);
    }
  }
  assert.deepEqual([...LATIN_LABEL_IDS], ['project.write'], 'the Latin exception is one id, and it is this one');
});

test('labels: short enough for a row at 380px, and no two tools share a name', () => {
  const seen = new Map();
  for (const [id, label] of Object.entries(TOOL_LABELS)) {
    assert.ok(label.length <= 26, `${id} is ${label.length} characters: "${label}"`);
    assert.equal(seen.has(label), false, `${id} and ${seen.get(label)} are both called "${label}"`);
    seen.set(label, id);
  }
});

test('labels: Fusha, not the colloquial register the chat uses', () => {
  for (const [id, label] of Object.entries(TOOL_LABELS)) {
    for (const word of COLLOQUIAL) {
      assert.equal(hasWord(label, word), false, `${id}: "${label}" carries "${word}"`);
    }
  }
});

test('labels: Arabic draws the label, English draws the id, and an unknown id is drawn as it is', () => {
  assert.equal(toolLabel('web.read', 'ar'), 'قراءة صفحة ويب', 'a pure Arabic label is drawn as written');
  // A mixed label isolates the Latin token, so the bidi algorithm cannot split it around a slash.
  assert.equal(toolLabel('gcc.build', 'ar'), 'بناء \u2066C\u2069 بـ \u2066gcc\u2069');
  assert.equal(toolLabel('markdown.render', 'ar'), 'تحويل \u2066Markdown\u2069 إلى \u2066HTML\u2069');
  assert.equal(toolLabel('project.write', 'ar'), 'project.write', 'an all-Latin label needs no isolate');
  assert.equal(toolLabel('project.write', 'ar'), 'project.write');
  assert.equal(toolLabel('web.read', 'en'), 'web.read');
  assert.equal(toolLabel('added.tool', 'ar'), 'added.tool', 'a tool the table does not know is shown, not hidden and not thrown');
  assert.equal(toolLabel('added.tool', 'en'), 'added.tool');
  assert.equal(toolLabel(undefined, 'ar'), '');
  assert.equal(toolLabel(null, 'ar'), '');
  assert.equal(toolLabel(42, 'ar'), '42');
});
