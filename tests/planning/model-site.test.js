// The model writes the app: the answer is files or a refusal with a reason. A partial write is the failure this rules out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSitePrompt, parseSiteAnswer, modelNameOf } from '../../packages/planning/model-site.js';

const parseFiles = (text) => {
  const out = [];
  const re = /```file:([^\n`]+)\n([\s\S]*?)\n```/g;
  let m;
  while ((m = re.exec(text))) out.push({ path: m[1].trim(), content: m[2] });
  return out;
};
const served = (content, model) => ({ state: 'served', content, servedModelId: model });

test('model site: a whole three-file answer becomes the project, and the model that wrote it is named', () => {
  const content = '```file:index.html\n<!doctype html><title>t</title><script src="app.js"></script>\n```\n```file:app.js\nwindow.ok = 1;\n```\n```file:styles.css\nbody{color:#333}\n```';
  const got = parseSiteAnswer(served(content, 'scripted:1b'), { parseFiles });
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.deepEqual(got.names, ['app.js', 'index.html', 'styles.css']);
  assert.equal(got.files['app.js'], 'window.ok = 1;');
  assert.equal(got.model, 'scripted:1b', 'the report names the model that wrote the files');
});

test('model site: every refusal names its reason and writes nothing', () => {
  const cases = [
    [{ state: 'refused', code: 'E_NO_MODEL' }, /did not answer \(E_NO_MODEL\)/],
    [served('Here is your website, it looks great.', 'm'), /no file block/],
    [served('```file:app.js\nx = 1;\n```', 'm'), /no index\.html/],
    [served('```file:../outside.js\nx = 1;\n```\n```file:index.html\n<p>hi</p>\n```', 'm'), /cannot hold/],
    [served('```file:__proto__\nx = 1;\n```\n```file:index.html\n<p>hi</p>\n```', 'm'), /cannot hold/],
  ];
  for (const [answer, why] of cases) {
    const got = parseSiteAnswer(answer, { parseFiles });
    assert.equal(got.ok, false, `refused: ${JSON.stringify(answer).slice(0, 60)}`);
    assert.match(got.why, why);
    assert.equal(got.files, undefined, 'a refusal carries no files at all');
  }
});

test('model site: an answer from a model that does not name itself says so rather than guessing', () => {
  assert.equal(modelNameOf({ state: 'served' }), 'a model that did not name itself');
  assert.equal(modelNameOf({ state: 'served', via: { model: 'qwen2.5-coder:7b' } }), 'qwen2.5-coder:7b');
  assert.equal(modelNameOf(null), 'a model that did not name itself');
});

test('model site: the request carries the description and asks for file blocks, not prose', () => {
  const p = buildSitePrompt('A bakery site with a menu');
  assert.match(p, /A bakery site with a menu/);
  assert.match(p, /file:PATH/);
  assert.match(p, /index\.html/);
});
