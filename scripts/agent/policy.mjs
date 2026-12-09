// What the tool scout may connect: licence, upkeep, size. Pure, so a test can prove each refusal.
// A licence not on this list is refused, including "no licence" and "NOASSERTION": code with no stated licence cannot be used.
export const ALLOWED_LICENCES = new Set(['MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'ISC', 'Unlicense', 'CC0-1.0', '0BSD']);
export const MAX_REPO_KB = 5000;
export const MAX_FILE_BYTES = 60000;
export const MAX_IDLE_DAYS = 730;

export function licenceOf(repo) {
  const l = repo && repo.license;
  return l && typeof l.spdx_id === 'string' ? l.spdx_id : null;
}

// judge(repo, now) -> { ok, reasons }. `repo` has the shape the GitHub REST API returns.
export function judgeRepo(repo, now = Date.now()) {
  const reasons = [];
  const lic = licenceOf(repo);
  if (!lic || !ALLOWED_LICENCES.has(lic)) reasons.push('licence ' + (lic || 'none') + ' does not permit use here');
  if (repo.archived) reasons.push('archived, so not maintained');
  if (repo.fork) reasons.push('a fork, not the project itself');
  if (repo.disabled) reasons.push('disabled');
  const pushed = Date.parse(repo.pushed_at || '');
  if (!Number.isFinite(pushed)) reasons.push('no push date');
  else if ((now - pushed) / 86400000 > MAX_IDLE_DAYS) reasons.push('no push in ' + MAX_IDLE_DAYS + ' days, so not maintained');
  if (typeof repo.size === 'number' && repo.size > MAX_REPO_KB) reasons.push('repo is ' + repo.size + ' KB, over the ' + MAX_REPO_KB + ' KB limit for a free runner');
  return { ok: reasons.length === 0, reasons };
}

export function judgeFile(file) {
  const reasons = [];
  if (!file || typeof file.size !== 'number') reasons.push('unknown size');
  else if (file.size > MAX_FILE_BYTES) reasons.push('file is ' + file.size + ' bytes, over ' + MAX_FILE_BYTES);
  return { ok: reasons.length === 0, reasons };
}

// A tool has to run on a free runner with nothing installed, so a candidate that imports a package outside the standard library
// is not usable as-is. This is what the bot learned the hard way: a one-file vendor of a package died on ModuleNotFoundError.
export const STDLIB = new Set(['abc','argparse','asyncio','base64','binascii','bisect','calendar','codecs','collections','concurrent','contextlib','copy','csv','ctypes','datetime','decimal','enum','errno','functools','getpass','glob','hashlib','heapq','hmac','html','http','importlib','inspect','io','ipaddress','itertools','json','logging','math','multiprocessing','os','pathlib','pickle','platform','pprint','queue','random','re','select','selectors','shlex','shutil','signal','socket','socketserver','sqlite3','ssl','stat','string','struct','subprocess','sys','tempfile','textwrap','threading','time','traceback','types','typing','unicodedata','urllib','uuid','warnings','weakref','zlib']);
export function stdlibOnly(src) {
  const found = [];
  const re = /^\s*(?:from\s+([A-Za-z_][\w.]*)\s+import|import\s+([A-Za-z_][\w., ]*))/gm;
  let m;
  while ((m = re.exec(String(src || ''))) !== null) {
    const names = m[1] ? [m[1]] : String(m[2]).split(',');
    for (let n of names) {
      n = n.trim().split(/\s+as\s+/)[0].split('.')[0];
      if (n && !STDLIB.has(n) && !found.includes(n)) found.push(n);
    }
  }
  return { ok: found.length === 0, reasons: found.map((n) => 'imports ' + n + ', which is not in the Python standard library, so it would need an install on the runner') };
}
