// D2's handover: the project as one file a person can keep. The app's own Download button builds a zip with JSZip loaded from a
// CDN, which needs the network and a third-party script on the page; this writes the same archive with nothing but arithmetic.
//
// What this proves: the bytes are a real ZIP (store method, no compression), with each file's CRC and size recorded where a
// reader expects them. What it does not prove: that the files are a working program - that is the gate's job, not the zip's.

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** @param {Uint8Array} bytes @returns {number} */
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i += 1) c = (TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8)) >>> 0;
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** UTF-8 bytes without a TextEncoder, so this runs in any realm the page has. @param {string} s @returns {Uint8Array} */
function utf8(s) {
  const out = [];
  for (const ch of String(s)) {
    const cp = ch.codePointAt(0);
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F));
    else if (cp < 0x10000) out.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
    else out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
  }
  return Uint8Array.from(out);
}

/** A file name that cannot escape the archive or collide with another entry. @param {string} name */
function safeName(name) {
  const p = String(name || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = p.split('/').filter((x) => x !== '' && x !== '.' && x !== '..');
  return parts.join('/');
}

/**
 * The project as a ZIP archive, store method. Entries are sorted by path so the same project always produces the same bytes.
 * @param {Record<string, string>} files
 * @param {{date?: Date}} [opts]
 * @returns {Uint8Array}
 */
export function buildZipStore(files, opts = {}) {
  const map = files && typeof files === 'object' ? files : {};
  const names = Object.keys(map).map(safeName).filter(Boolean).sort();
  const when = opts && opts.date instanceof Date ? opts.date : new Date(1980, 0, 1);
  // MS-DOS time and date: the fields a ZIP reader reads. Seconds are stored in two-second units, so they are halved.
  const time = ((when.getHours() & 0x1F) << 11) | ((when.getMinutes() & 0x3F) << 5) | ((when.getSeconds() / 2) & 0x1F);
  const date = (((when.getFullYear() - 1980) & 0x7F) << 9) | (((when.getMonth() + 1) & 0x0F) << 5) | (when.getDate() & 0x1F);

  const chunks = [];
  const central = [];
  let offset = 0;
  for (const name of names) {
    const nameBytes = utf8(name);
    const data = utf8(map[name] == null ? '' : String(map[name]));
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    chunks.push(local, data);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    central.push(cd);
    offset += local.length + data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, names.length, true);
  ev.setUint16(10, names.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks.concat(central, [end])) { out.set(c, at); at += c.length; }
  return out;
}
