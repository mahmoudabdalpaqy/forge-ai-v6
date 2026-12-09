// D2: the file half of the website scenario. A description goes in; a small static site comes out as a plain map of path to
// contents, the same shape the editor's file map already holds, so the files a handoff hashes and the files the quality gate
// checks are the same bytes. Pure: no DOM, no storage, no model, no network - the model's part is a later slice, and this module
// does not pretend to do it. What it does not prove: that a generated page looks good, or that the description was understood;
// the words are carried into the page verbatim (escaped), which is what a template can honestly promise.

/** Escape text for an HTML text node or attribute value. */
function esc(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The description as a title: one line, trimmed, no runs of whitespace, at most 80 characters. */
function titleOf(description) {
  const line = String(description || '').replace(/\s+/g, ' ').trim();
  if (!line) return 'A new page';
  return line.length > 80 ? line.slice(0, 77).trimEnd() + '...' : line;
}

/** A file name that is safe on every filesystem: lowercase words joined by dashes. */
function slugOf(description) {
  const words = String(description || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean).slice(0, 6);
  return words.length ? words.join('-') : 'site';
}

/**
 * Turn a description into a small static site.
 * @param {string} description
 * @returns {{ entry: string, files: Record<string, string>, names: string[] }}
 */
export function scaffoldSite(description) {
  const title = titleOf(description);
  const slug = slugOf(description);
  const said = String(description || '').trim() || 'No description was given, so this page says only what the template knows.';
  const files = {
    'index.html': [
      '<!doctype html>',
      '<html lang="en">',
      '<head>',
      '  <meta charset="utf-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1">',
      '  <title>' + esc(title) + '</title>',
      '  <meta name="description" content="' + esc(said).slice(0, 160) + '">',
      '  <link rel="stylesheet" href="styles.css">',
      '</head>',
      '<body>',
      '  <header class="site-head">',
      '    <h1 id="title">' + esc(title) + '</h1>',
      '    <p class="lede">' + esc(said) + '</p>',
      '  </header>',
      '  <main id="main">',
      '    <section class="card">',
      '      <h2>What this page is</h2>',
      '      <p>' + esc(said) + '</p>',
      '    </section>',
      '  </main>',
      '  <footer class="site-foot"><p>Built by Forge. Edit any file and the page follows.</p></footer>',
      '  <script src="app.js"></script>',
      '</body>',
      '</html>',
      '',
    ].join('\n'),
    'styles.css': [
      ':root { color-scheme: dark; --ink: #e6edf3; --bg: #0d1117; --card: #161b22; --line: #2a3040; --accent: #3fb950; }',
      '* { box-sizing: border-box; }',
      'body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 system-ui, sans-serif; }',
      '.site-head { padding: 48px 24px 24px; border-bottom: 1px solid var(--line); }',
      '.site-head h1 { margin: 0 0 8px; font-size: 32px; }',
      '.lede { margin: 0; color: #9aa4b2; }',
      'main { padding: 24px; display: grid; gap: 16px; }',
      '.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 20px; }',
      '.card h2 { margin: 0 0 8px; font-size: 20px; color: var(--accent); }',
      '.site-foot { padding: 24px; color: #9aa4b2; border-top: 1px solid var(--line); }',
      '@media (min-width: 720px) { main { grid-template-columns: 1fr 1fr; } }',
      '',
    ].join('\n'),
    'app.js': [
      '// The page names itself in the tab, and says so in the console, so a first run has something observable to check.',
      "document.documentElement.setAttribute('data-site', " + JSON.stringify(slug) + ');',
      "var title = document.getElementById('title');",
      "if (title) { title.textContent = title.textContent.trim(); }",
      "console.log('Forge site ready: " + slug.replace(/'/g, '') + "');",
      '',
    ].join('\n'),
  };
  return { entry: 'index.html', files, names: Object.keys(files) };
}
