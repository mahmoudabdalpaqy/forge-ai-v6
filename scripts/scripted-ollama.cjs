'use strict';
// A stand-in for Ollama that replays scripted replies, so the refusal path can be exercised on the real page without a
// real model. It answers the four endpoints the app uses - /api/tags, /api/version, /api/show and /api/chat - and hands
// back the replies in order, one per chat request. Every chat request body is kept, so a caller can prove that the nudge
// was actually sent rather than inferred from what the page did afterwards.
//
// What this proves: the classifier, the nudge text, the retry and the user-facing sentence, on the real page and the real
// helper. What it does not prove: that a live model which declines is converted by the nudge. That is a fact about the
// model, and it is measured separately, on hardware that can hold the model.
const http = require('http');

/**
 * @param {{replies: string[], model?: string}} input replies[0] answers the first chat request, replies[1] the second,
 * and the last reply is repeated for any further request.
 */
function createScripted(input) {
  const replies = (input && input.replies) || [];
  const model = (input && input.model) || 'scripted:1b';
  const seen = [];
  const paths = [];
  let served = 0;
  const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization',
  };
  const server = http.createServer((req, res) => {
    // The page is served from another origin (127.0.0.1:8787) and calls this daemon at 127.0.0.1:11434, so without CORS
    // headers the browser blocks every response and the page reports "Forge could not list the Ollama models" - which is
    // exactly what run 47885404295 showed, with /api/tags and /v1/models both asked for and neither usable.
    for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
    if (String(req.method || '').toUpperCase() === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = String(req.url || '').split('?')[0];
      paths.push(String(req.method || 'GET') + ' ' + url);
      const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      // Two models, because the page only offers a model picker when it sees more than one (real-model-check.cjs waits
      // for a select with options.length > 1 and reports "Forge could not list the Ollama models" otherwise).
      if (url === '/api/tags') return json(200, { models: [{ name: model, model, size: 123456789, details: { family: 'scripted' } }, { name: model + '-alt', model: model + '-alt', size: 123456789, details: { family: 'scripted' } }] });
      // The page lists models from the OpenAI-compatible path, not from /api/tags: without this the run fails before it
      // ever asks for a reply (run 47880983815 sent zero chat requests for exactly this reason).
      if (url === '/v1/models') return json(200, { object: 'list', data: [{ id: model, object: 'model', owned_by: 'scripted' }, { id: model + '-alt', object: 'model', owned_by: 'scripted' }] });
      if (url === '/api/version') return json(200, { version: '0.0.0-scripted' });
      if (url === '/api/show') return json(200, { model_info: { 'general.context_length': 8192 }, details: { family: 'scripted' } });
      if (url === '/api/chat') {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch (e) { parsed = {}; }
        seen.push(parsed);
        const reply = replies.length ? replies[Math.min(served, replies.length - 1)] : '';
        served += 1;
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        res.write(JSON.stringify({ model, created_at: new Date().toISOString(), message: { role: 'assistant', content: reply }, done: false }) + '\n');
        res.write(JSON.stringify({ model, created_at: new Date().toISOString(), message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop' }) + '\n');
        res.end();
        return;
      }
      json(404, { error: 'no such endpoint: ' + url });
    });
  });
  return {
    server,
    seen,
    paths,
    get served() { return served; },
    listen(port, host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host || '127.0.0.1', () => resolve(server.address()));
      });
    },
    close() { return new Promise((resolve) => server.close(() => resolve())); },
  };
}

module.exports = { createScripted };
