import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';

const ROOT = process.cwd();
// The script list is DERIVED from index.html, so the characterization runtime
// cannot drift from the shipped app (review F6: the hand-kept list missed
// visuals.js, so the fixture loaded 47 of the 48 scripts the app loads).
const INDEX_HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const PAGE_SCRIPTS = [...INDEX_HTML.matchAll(/<script[^>]*\bsrc\s*=\s*["']([^"']+)["']/g)]
  .map((m) => m[1])
  .filter((u) => u.endsWith('.js') && !/^(?:https?:)?\/\//.test(u));
// The page no longer carries the two sql.js vendor scripts: it injects them on the first storage use, so a first visit never
// pulls 960 KB. The tests still exercise real persistence, so the engine is loaded here, explicitly, in the position the page
// used to give it - immediately before the persistence bundle that needs initSqlJs and the base64 asset.
const ENGINE_SCRIPTS = ['vendor/sqlite/sql-wasm.js', 'vendor/sqlite/sql-wasm-b64.js'];
const FORGE_SCRIPTS = (() => {
  const out = PAGE_SCRIPTS.filter((f) => !ENGINE_SCRIPTS.includes(f));
  const at = out.indexOf('core/forge-v6-persistence.bundle.js');
  out.splice(at < 0 ? out.length : at, 0, ...ENGINE_SCRIPTS);
  return out;
})();

function parseSimpleAttr(raw, name) {
  const re = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = raw.match(re);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
}

export class MockElement {
  constructor(tagName, ownerDoc) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.nodeType = 1;
    this.ownerDocument = ownerDoc;
    this.id = '';
    this.className = '';
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.style = { cssText: '', display: '', visibility: '', position: '' };
    this.dataset = {};
    this.listeners = new Map();
    this.disabled = false;
    this.hidden = false;
    this.checked = false;
    this.selected = false;
    this.value = '';
    this.type = '';
    this.placeholder = '';
    this.href = '';
    this.target = '';
    this.rel = '';
    this.title = '';
    this.name = '';
    this.srcdoc = '';
    this.src = '';
    this.sandbox = '';
    this.download = '';
    this.autocomplete = '';
    this.rows = 1;
    this.scrollTop = 0;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.offsetParent = {}; // visible by default unless hidden or explicitly set null
    this.contentWindow = this.tagName === 'IFRAME' ? { postMessage() {} } : null;
    this._text = '';
    this._innerHTML = '';
    this._rawInnerHTMLWrites = [];
    this.classList = {
      add: (...classes) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const cls of classes) if (cls) set.add(cls);
        this.className = [...set].join(' ');
      },
      remove: (...classes) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        for (const cls of classes) set.delete(cls);
        this.className = [...set].join(' ');
      },
      toggle: (cls, force) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean));
        const has = set.has(cls);
        const on = force === undefined ? !has : Boolean(force);
        if (on) set.add(cls);
        else set.delete(cls);
        this.className = [...set].join(' ');
      },
      contains: cls => this.className.split(/\s+/).filter(Boolean).includes(cls),
    };
  }

  setAttribute(k, v) {
    const key = String(k).toLowerCase();
    const val = String(v);
    this.attributes.set(key, val);
    if (key === 'id') this.id = val;
    else if (key === 'class') this.className = val;
    else if (key === 'type') this.type = val;
    else if (key === 'href') this.href = val;
    else if (key === 'target') this.target = val;
    else if (key === 'value') this.value = val;
    else if (key === 'disabled') this.disabled = true;
    else if (key === 'hidden') this.hidden = true;
    else if (key === 'title') this.title = val;
    else if (key === 'name') this.name = val;
    else if (key.startsWith('data-')) {
      const prop = key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[prop] = val;
    }
  }

  getAttribute(k) {
    const key = String(k).toLowerCase();
    if (key === 'id' && this.id) return this.id;
    if (key === 'class' && this.className) return this.className;
    if (key === 'type' && this.type) return this.type;
    if (key === 'href' && this.attributes.has('href')) return this.attributes.get('href');
    if (key === 'href' && this.href) return this.href;
    if (key === 'target' && this.target) return this.target;
    if (key === 'title' && this.title) return this.title;
    if (key === 'name' && this.name) return this.name;
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }

  hasAttribute(k) {
    const key = String(k).toLowerCase();
    if (key === 'disabled' && this.disabled) return true;
    if (key === 'hidden' && this.hidden) return true;
    return this.attributes.has(key);
  }

  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join('');
  }

  set textContent(v) {
    this._text = String(v ?? '');
    this.children = [];
    this._innerHTML = '';
  }

  get innerText() {
    return this.textContent;
  }

  set innerText(v) {
    this.textContent = v;
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(html) {
    const s = String(html ?? '');
    this._innerHTML = s;
    this._rawInnerHTMLWrites.push(s);
    this.children = [];
    this._text = '';
    if (!s) return;
    // Parse lightweight elements needed by Forge UI (buttons, inputs, textareas, selects, divs, spans, options)
    const tagRe = /<([a-z0-9]+)([^>]*)>([\s\S]*?)<\/\1>|<([a-z0-9]+)([^>]*)\/?>/gi;
    let m;
    while ((m = tagRe.exec(s))) {
      const tag = m[1] || m[4];
      const attrs = m[2] || m[5] || '';
      const inner = m[3] || '';
      const el = this.ownerDocument.createElement(tag);
      const id = parseSimpleAttr(attrs, 'id');
      if (id !== null) el.setAttribute('id', id);
      const cls = parseSimpleAttr(attrs, 'class');
      if (cls !== null) el.setAttribute('class', cls);
      const type = parseSimpleAttr(attrs, 'type');
      if (type !== null) el.setAttribute('type', type);
      const val = parseSimpleAttr(attrs, 'value');
      if (val !== null) el.setAttribute('value', val);
      const href = parseSimpleAttr(attrs, 'href');
      if (href !== null) el.setAttribute('href', href);
      if (inner) {
        if (/<[a-z]/i.test(inner)) el.innerHTML = inner;
        else el._text = inner;
      }
      this.appendChild(el);
    }
  }

  get options() {
    return this.children.filter(c => c && c.tagName === 'OPTION');
  }

  get previousElementSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    for (let i = idx - 1; i >= 0; i--) {
      if (this.parentNode.children[i] instanceof MockElement) return this.parentNode.children[i];
    }
    return null;
  }

  append(...nodes) {
    for (const n of nodes) {
      if (typeof n === 'string') {
        const span = this.ownerDocument.createTextNode(n);
        this.appendChild(span);
      } else if (n) {
        this.appendChild(n);
      }
    }
  }

  appendChild(node) {
    if (!node) return node;
    if (typeof node === 'string') node = this.ownerDocument.createTextNode(node);
    if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  prepend(node) {
    if (!node) return;
    if (typeof node === 'string') node = this.ownerDocument.createTextNode(node);
    if (node.parentNode && node.parentNode !== this) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.children.unshift(node);
  }

  before(node) {
    if (!this.parentNode || !node) return;
    node.parentNode = this.parentNode;
    const idx = this.parentNode.children.indexOf(this);
    this.parentNode.children.splice(Math.max(0, idx), 0, node);
  }

  after(node) {
    if (!this.parentNode || !node) return;
    node.parentNode = this.parentNode;
    const idx = this.parentNode.children.indexOf(this);
    this.parentNode.children.splice(idx + 1, 0, node);
  }

  removeChild(node) {
    const idx = this.children.indexOf(node);
    if (idx >= 0) this.children.splice(idx, 1);
    node.parentNode = null;
    return node;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  closest(selector) {
    const target = selector.trim().toLowerCase();
    let cur = this;
    while (cur) {
      if (cur instanceof MockElement && cur.tagName.toLowerCase() === target) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  matchesSingle(part) {
    const p = part.trim();
    if (!p) return false;
    const attrM = p.match(/^([^\[]+)?\[([^\]]+)\]$/i);
    if (attrM) {
      const prefix = attrM[1];
      const cond = attrM[2];
      if (prefix && prefix !== '*' && !this.matchesSingle(prefix)) return false;
      const eq = cond.match(/^([^=^]+)(\^?=)["']?([^"']*)["']?$/);
      if (eq) {
        const val = String(this.getAttribute(eq[1]) || '');
        if (eq[2] === '^=') return val.startsWith(eq[3]);
        return val === eq[3];
      }
      return this.hasAttribute(cond);
    }
    if (p.startsWith('#')) return this.id === p.slice(1);
    if (p.startsWith('.')) return this.classList.contains(p.slice(1));
    return this.tagName.toLowerCase() === p.toLowerCase();
  }

  matches(selector) {
    return selector.split(',').some(group => {
      const parts = group.trim().split(/\s+/);
      if (parts.length === 1) return this.matchesSingle(parts[0]);
      if (parts.length === 2) {
        if (!this.matchesSingle(parts[1])) return false;
        let p = this.parentNode;
        while (p) {
          if (p instanceof MockElement && p.matchesSingle(parts[0])) return true;
          p = p.parentNode;
        }
        return false;
      }
      return false;
    });
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = node => {
      for (const c of node.children || []) {
        if (c instanceof MockElement) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  click() {
    let stopped = false;
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() { stopped = true; },
    };
    let cur = this;
    while (cur && !stopped) {
      ev.currentTarget = cur;
      if (typeof cur.onclick === 'function') cur.onclick(ev);
      if (cur.listeners) {
        for (const fn of cur.listeners.get('click') || []) fn(ev);
      }
      cur = cur.parentNode;
    }
  }

  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null; }
  select() {}
}

export function createMockDOM() {
  const doc = {
    body: null,
    head: null,
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    createTextNode(txt) {
      return { nodeType: 3, textContent: String(txt ?? ''), parentNode: null };
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
  };
  doc.head = new MockElement('head', doc);
  doc.body = new MockElement('body', doc);

  const app = doc.createElement('div');
  app.id = 'app';
  const header = doc.createElement('header');
  const mode = doc.createElement('select');
  mode.id = 'mode';
  ['discuss', 'architect', 'build'].forEach(v => {
    const o = doc.createElement('option');
    o.value = v;
    o.textContent = v;
    mode.appendChild(o);
  });
  mode.value = 'build';
  const newp = doc.createElement('button');
  newp.id = 'newp';
  header.append(mode, newp);

  const stat = doc.createElement('div');
  stat.id = 'stat';
  const nav = doc.createElement('nav');
  nav.id = 'nav';
  ['chat', 'prev', 'code', 'brains', 'factory', 'skills', 'plan', 'set'].forEach((t, i) => {
    const b = doc.createElement('button');
    b.setAttribute('data-t', t);
    if (i === 0) b.className = 'on';
    nav.appendChild(b);
  });

  const main = doc.createElement('main');
  const tChat = doc.createElement('section');
  tChat.id = 't-chat';
  tChat.className = 'tab on';
  const log = doc.createElement('div');
  log.id = 'log';
  const bar = doc.createElement('div');
  bar.id = 'bar';
  const inp = doc.createElement('textarea');
  inp.id = 'inp';
  const send = doc.createElement('button');
  send.id = 'send';
  bar.append(inp, send);
  tChat.append(log, bar);

  const tPrev = doc.createElement('section');
  tPrev.id = 't-prev';
  tPrev.className = 'tab';
  const reload = doc.createElement('button');
  reload.id = 'reload';
  const runpy = doc.createElement('button');
  runpy.id = 'runpy';
  const dl = doc.createElement('button');
  dl.id = 'dl';
  const undo = doc.createElement('button');
  undo.id = 'undo';
  const frame = doc.createElement('iframe');
  frame.id = 'frame';
  const pyout = doc.createElement('pre');
  pyout.id = 'pyout';
  tPrev.append(reload, runpy, dl, undo, frame, pyout);

  const tCode = doc.createElement('section');
  tCode.id = 't-code';
  tCode.className = 'tab';
  const filesDiv = doc.createElement('div');
  filesDiv.id = 'files';
  const src = doc.createElement('pre');
  src.id = 'src';
  tCode.append(filesDiv, src);

  const tBrains = doc.createElement('section');
  tBrains.id = 't-brains';
  tBrains.className = 'tab';
  const brainsRoot = doc.createElement('div');
  brainsRoot.id = 'brains-root';
  brainsRoot.className = 'pad';
  tBrains.appendChild(brainsRoot);

  const tFactory = doc.createElement('section');
  tFactory.id = 't-factory';
  tFactory.className = 'tab';
  const factoryRoot = doc.createElement('div');
  factoryRoot.id = 'factory-root';
  factoryRoot.className = 'pad';
  tFactory.appendChild(factoryRoot);

  const tSkills = doc.createElement('section');
  tSkills.id = 't-skills';
  tSkills.className = 'tab';
  const skillsRoot = doc.createElement('div');
  skillsRoot.id = 'skills-root';
  skillsRoot.className = 'pad';
  tSkills.appendChild(skillsRoot);

  const tPlan = doc.createElement('section');
  tPlan.id = 't-plan';
  tPlan.className = 'tab';
  const planHost = doc.createElement('div');
  planHost.id = 'plan-host';
  planHost.className = 'pad';
  tPlan.appendChild(planHost);

  const tSet = doc.createElement('section');
  tSet.id = 't-set';
  tSet.className = 'tab';
  const setbox = doc.createElement('div');
  setbox.id = 'setbox';
  tSet.appendChild(setbox);

  main.append(tChat, tPrev, tCode, tBrains, tFactory, tSkills, tPlan, tSet);
  app.append(header, stat, nav, main);
  doc.body.appendChild(app);
  return doc;
}

export function createForgeRuntime(options = {}) {
  const lsStore = new Map(Object.entries(options.localStorage || {}));
  const localStorage = {
    getItem: k => (lsStore.has(k) ? lsStore.get(k) : null),
    setItem: (k, v) => lsStore.set(k, String(v)),
    removeItem: k => lsStore.delete(k),
    clear: () => lsStore.clear(),
    _dump: () => Object.fromEntries(lsStore.entries()),
  };

  const idbStore = new Map(Object.entries(options.indexedDB || {}));
  const indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        const db = {
          createObjectStore() {},
          transaction() {
            const tx = { oncomplete: null, onerror: null };
            const store = {
              put(val, key) {
                idbStore.set(key, structuredClone(val));
                queueMicrotask(() => tx.oncomplete && tx.oncomplete());
              },
              get(key) {
                const q = { result: undefined, onsuccess: null, onerror: null };
                queueMicrotask(() => {
                  q.result = idbStore.has(key) ? structuredClone(idbStore.get(key)) : undefined;
                  q.onsuccess && q.onsuccess();
                });
                return q;
              },
            };
            return { objectStore: () => store, ...tx, set oncomplete(fn) { tx.oncomplete = fn; }, get oncomplete() { return tx.oncomplete; } };
          },
        };
        req.result = db;
        req.onupgradeneeded && req.onupgradeneeded();
        req.onsuccess && req.onsuccess();
      });
      return req;
    },
    _dump: () => Object.fromEntries(idbStore.entries()),
  };

  const document = createMockDOM();
  const winListeners = new Map();
  const timers = new Set();
  const intervals = new Set();
  const createdBlobs = [];
  const confirms = options.confirms || [];
  const alerts = [];

  const fetchMock = options.fetch || (async () => ({
    ok: false,
    status: 500,
    headers: new Map(),
    text: async () => 'mock fetch not configured',
    json: async () => ({}),
  }));

  function OptionCtor(text = '', value = text, defaultSelected = false, selected = false) {
    const o = document.createElement('option');
    o.textContent = text;
    o.value = value;
    o.selected = Boolean(selected || defaultSelected);
    return o;
  }

  class MockBlob {
    constructor(parts, opts = {}) {
      this.parts = parts;
      this.type = opts.type || '';
      this.textContent = parts.map(p => String(p)).join('');
    }
  }

  const contextObj = {
    document,
    localStorage,
    indexedDB,
    location: { origin: options.origin ?? 'https://forge.example' },
    navigator: {},
    crypto: crypto.webcrypto,
    URL: {
      createObjectURL: blob => {
        createdBlobs.push(blob);
        return 'blob:mock-' + createdBlobs.length;
      },
    },
    Blob: MockBlob,
    Option: OptionCtor,
    AbortController,
    DOMException,
    TextDecoder,
    TextEncoder,
    fetch: fetchMock,
    confirm: () => (confirms.length ? confirms.shift() : true),
    alert: msg => alerts.push(String(msg)),
    isSecureContext: true,
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      timers.add(id);
      return id;
    },
    clearTimeout: id => {
      timers.delete(id);
      clearTimeout(id);
    },
    setInterval: (fn, ms) => {
      const id = setInterval(fn, ms);
      intervals.add(id);
      return id;
    },
    clearInterval: id => {
      intervals.delete(id);
      clearInterval(id);
    },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchWindowEvent: (type, event) => {
      const list = [...(winListeners.get(type) || [])];
      for (const fn of list) fn(event);
    },
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Map,
    Set,
    RegExp,
    Error,
    EvalError,
    SyntaxError,
    Promise,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    parseFloat,
    isFinite,
  };
  contextObj.window = contextObj;
  // Extra globals for a test that needs a flag set BEFORE the scripts load (e.g. FORGE_V6_DISABLE).
  Object.assign(contextObj, options.globals || {});
  contextObj.self = contextObj;

  const ctx = vm.createContext(contextObj);
  const skip = Array.isArray(options.skip) ? options.skip : [];
  const scripts = FORGE_SCRIPTS.filter((f) => !skip.includes(f));
  for (const file of scripts) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    vm.runInContext(code, ctx, { filename: file });
  }

  return {
    ctx,
    scripts,
    document,
    localStorage,
    indexedDB,
    createdBlobs,
    alerts,
    winListeners,
    run: expr => vm.runInContext(expr, ctx),
    destroy: () => {
      for (const id of timers) clearTimeout(id);
      for (const id of intervals) clearInterval(id);
    },
  };
}
