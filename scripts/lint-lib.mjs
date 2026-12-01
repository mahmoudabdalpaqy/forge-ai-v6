// Pure helpers for the lint gate (unit-tested: arbitrary folder names + Windows paths).
import path from 'node:path';

// Normalize an ESLint absolute filePath to a portable, forward-slashed
// project-relative key. Works on Windows (C:\...\app.js -> app.js) and in any
// containing folder name (never matches on the folder name string).
export function relKey(filePath, cwd = process.cwd()) {
  // Normalize both sides to the current OS separator first (handles POSIX-style
  // input on Windows and vice versa in tests), then make the key forward-slashed.
  const norm = p => p.replace(/[\\/]/g, path.sep);
  return path.relative(norm(cwd), norm(filePath)).split(path.sep).join('/');
}

// Build the stable finding key used by the baselines.
export function findingKey(file, line, column, ruleId, message) {
  return `${file}:${line}:${column}: ${ruleId}: ${String(message).split('\n')[0]}`;
}
