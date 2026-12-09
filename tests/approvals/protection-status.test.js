// The status line has one job: never say more protection than is in force, and never say less. Two flags are off for now, so the
// default state is `partial` and the line has to say which part is missing rather than showing a green "on".
import test from 'node:test';
import assert from 'node:assert/strict';
import { protectionState, protectionLine, mountProtectionStatus, protectionMark, MARKS, LEVELS } from '../../packages/approvals/protection-status.js';
import { PRESETS, DEFAULT_PRESET, DANGER_OPT_OUT } from '../../packages/approvals/preset.js';

test('the default profile is reported as partly on, never as on', () => {
  const s = protectionState({});
  assert.equal(s.preset, DEFAULT_PRESET);
  assert.equal(s.dangerRefused, true);
  assert.equal(s.level, 'partial', 'a fresh profile refuses the dangerous tools and runs the rest: that is not "on"');
  assert.ok(LEVELS.includes(s.level));
});

test('only ask-all is reported as fully on', () => {
  for (const preset of PRESETS) {
    const s = protectionState({ preset, dangerOptOut: DANGER_OPT_OUT });
    if (preset === 'ask-all') assert.equal(s.level, 'on', 'ask-all asks for every call');
    else assert.notEqual(s.level, 'on', preset + ' lets calls through without asking, so it cannot claim "on"');
  }
});

test('full-auto without the opt-out is still partly on, because the dangerous tools are refused anyway', () => {
  assert.equal(protectionState({ preset: 'full-auto' }).level, 'partial');
  assert.equal(protectionState({ preset: 'full-auto', dangerOptOut: DANGER_OPT_OUT }).level, 'off');
});

test('an unknown preset name is treated as the default, not as permission', () => {
  const s = protectionState({ preset: 'everything-allowed' });
  assert.equal(s.preset, DEFAULT_PRESET);
  assert.equal(s.level, 'partial');
});

test('the words name the part that is missing, in both languages', () => {
  const en = protectionLine('en', {});
  assert.match(en.text, /partly on/);
  assert.match(en.text, /refused/);
  const ar = protectionLine('ar', {});
  assert.match(ar.label, /جزئياً/);
  assert.ok(ar.text.includes(ar.label));
  assert.notEqual(ar.text, en.text);
});

test('the mount draws the level it read and can redraw after a settings change', () => {
  const attrs = {};
  const root = {
    setAttribute: (k, v) => { attrs[k] = v; },
    textContent: '',
    title: '',
  };
  let stored = {};
  const bar = mountProtectionStatus({ doc: {}, root, read: () => stored, lang: 'en' });
  const first = bar.draw();
  assert.equal(first.level, 'partial');
  assert.equal(attrs['data-protection'], 'partial');
  assert.match(root.textContent, /Protection/);
  assert.equal(attrs.title, first.text, 'the tooltip carries the whole sentence, label included');
  stored = { preset: 'ask-all' };
  const second = bar.draw();
  assert.equal(second.level, 'on');
  assert.equal(attrs['data-protection'], 'on');
});

test('a store that throws is reported as the default, not as an error or as off', () => {
  const s = protectionLine('en', {});
  assert.equal(s.level, 'partial');
  const root = { setAttribute: () => {}, textContent: '' };
  const bar = mountProtectionStatus({ doc: {}, root, read: () => { throw new Error('store gone'); }, lang: 'en' });
  assert.equal(bar.draw().level, 'partial');
});

test('each level has its own shape, not only its own words', () => {
  const seen = new Set();
  for (const level of LEVELS) {
    const mark = protectionMark(level);
    assert.equal(mark, MARKS[level]);
    assert.ok(mark.glyph && mark.glyph.length >= 1, level + ' has a glyph');
    assert.ok(!seen.has(mark.glyph), level + ' reuses another level\'s glyph: the states must differ without colour');
    seen.add(mark.glyph);
  }
  assert.deepEqual([protectionMark('on').glyph, protectionMark('partial').glyph, protectionMark('off').glyph], ['\u25CF', '\u25D0', '\u25CB']);
});

test('an unknown level gets the middle mark, never the reassuring one', () => {
  assert.equal(protectionMark('nonsense').glyph, MARKS.partial.glyph);
  assert.notEqual(protectionMark('nonsense').glyph, MARKS.on.glyph);
});

test('the drawn line carries its level, its tone and its mark', () => {
  const attrs = {};
  const root = { setAttribute: (k, v) => { attrs[k] = v; }, textContent: '', title: '' };
  const bar = mountProtectionStatus({ doc: {}, root, read: () => ({}), lang: 'en' });
  const line = bar.draw();
  assert.equal(attrs['data-protection'], 'partial');
  assert.equal(attrs['data-tone'], 'warn');
  assert.ok(root.textContent.includes(line.mark.glyph), 'the mark is in the drawn text');
  assert.ok(root.textContent.includes(line.label));
});
