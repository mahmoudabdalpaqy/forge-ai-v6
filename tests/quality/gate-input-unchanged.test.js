// Two ways the gate-order fix could have made Forge judge a different file than the model wrote, both closed here.
// Run 47817828001 showed the old bug: app14 turned a plain fenced block into a file after the gate had already parsed
// the reply, so the file was written unchecked. The fix loads the gate after the normaliser. These tests hold the other
// half of that bargain: for a reply that already used file: blocks, the normaliser must not rewrite the model's code,
// and the reply cap must not shorten it, so the gate judges exactly what send() writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createForgeRuntime } from '../helpers/fixtures.js';

function page() { return createForgeRuntime(); }

test('the normaliser leaves a well-formed file reply byte for byte alone', () => {
  const rt = page();
  try {
    const replies = [
      'Here it is.\n```file:vpn/socks5.py\nimport socket\nprint(1)\n```\nRun it with python vpn/socks5.py',
      '```file:a/one.py\nx = 1\n```\n\n```file:b/two.py\ny = 2\n```',
      'خطة:\n1. شيء\n\n```file:vpn/socks5.py\nimport socket\n# تعليق\n\ndef main():\n    pass\n```\n\nثم شغّله.',
    ];
    for (const reply of replies) {
      const out = rt.run('Forge.engine.normalizeReply(' + JSON.stringify(reply) + ').text');
      assert.equal(out, reply, 'the reply was rewritten: ' + JSON.stringify(out));
    }
  } finally { rt.destroy(); }
});

test('the reply cap does not touch a 3 KB file, and it says so when it does drop one', () => {
  const rt = page();
  try {
    const small = 'x = 1\n'.repeat(500); // 3000 bytes
    const kept = rt.run('Forge.hardening.capReply(' + JSON.stringify('```file:vpn/socks5.py\n' + small + '\n```') + ', {})');
    assert.equal(kept.dropped.length, 0, 'a 3 KB file must not be capped: ' + JSON.stringify(kept.dropped));
    assert.ok(kept.text.indexOf('vpn/socks5.py') >= 0, 'the file block survives the cap');
    const big = 'x'.repeat(600000);
    const cut = rt.run('Forge.hardening.capReply(' + JSON.stringify('```file:vpn/socks5.py\n' + big + '\n```') + ', {})');
    assert.equal(cut.dropped.length, 1, 'a file past the 500 KB limit is dropped');
    assert.match(cut.dropped[0], /larger than 500 KB/);
  } finally { rt.destroy(); }
});
