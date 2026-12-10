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
  // An optional picker, so a stand-in can answer two DIFFERENT kinds of request in one run - the site write and then a fix -
  // and the run says which answer went to which request instead of leaving it to the order replies happen to arrive in.
  const pick = input && typeof input.pick === 'function' ? input.pick : null;
  const given = [];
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
      // The app's health probe and its model port both speak the OpenAI shape (/v1/chat/completions), so the stand-in
      // answers it as well as /api/chat. Without this the probe reports E_HEALTH_FAILED: something answered on the port
      // but not as a healthy model daemon.
      if (url === '/v1/chat/completions') {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch (e) { parsed = {}; }
        seen.push(parsed);
        const reply = pick ? String(pick(parsed) || '') : (replies.length ? replies[Math.min(served, replies.length - 1)] : '');
        served += 1;
        given.push({ url, reply: reply.slice(0, 80) });
        // The port compares the daemon's reported prompt tokens with its own estimate and calls a 96% shortfall a
        // truncated prompt, which is right for a real daemon and wrong for a stand-in that reports a fixed 1. The counts
        // here are the same chars/4 estimate the port uses, so the stand-in reports work it actually did.
        // The counts are the app's own estimate, copied from its model profile (3 request tokens, 4 per message, and
        // 3.6 latin / 2.2 other / 1.8 CJK characters per token), so the stand-in reports work it actually did instead of
        // tripping the truncation check with a fixed number.
        const estimate = (messages) => {
          let total = 3;
          for (const m of messages) {
            const text = String((m && typeof m === 'object' ? m.content : '') || '');
            let cjk = 0, other = 0, latin = 0;
            for (const ch of text) {
              const cp = ch.codePointAt(0);
              if ((cp >= 11904 && cp <= 40959) || (cp >= 44032 && cp <= 55215) || (cp >= 63744 && cp <= 64255) || (cp >= 131072 && cp <= 196607)) cjk += 1;
              else if (cp > 127) other += 1;
              else latin += 1;
            }
            total += 4 + Math.ceil(cjk / 1.8) + Math.ceil(other / 2.2) + Math.ceil(latin / 3.6);
          }
          return total;
        };
        const promptTokens = Math.max(1, estimate(parsed.messages || []));
        const completionTokens = Math.max(1, Math.round(reply.length / 4));
        return json(200, {
          id: 'chatcmpl-scripted', object: 'chat.completion', created: Math.floor(Date.now() / 1000),
          model: parsed.model || model,
          choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
          usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
        });
      }
      if (url === '/api/chat') {
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch (e) { parsed = {}; }
        seen.push(parsed);
        const reply = pick ? String(pick(parsed) || '') : (replies.length ? replies[Math.min(served, replies.length - 1)] : '');
        served += 1;
        given.push({ url, reply: reply.slice(0, 80) });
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
    given,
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
