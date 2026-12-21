// Spreadsheet reading and writing without dependencies.
//   readSheet(buffer, fileName) → array of rows (arrays of strings), first worksheet only.
//     Reads .xlsx (Office Open XML), .xls (Excel 97-2003, BIFF8 in a compound file) and .csv.
//   writeXlsx(rows, sheetName) → Buffer of a minimal .xlsx where every cell is text, so PANs,
//     account numbers and mobiles are never turned into numbers by Excel.
// Pure functions only; unit-tested in test/sheet.test.js.
import zlib from 'node:zlib';

export class SheetError extends Error {}

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------
export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += ch;
  }
  row.push(cell); rows.push(row);
  return trimRows(rows);
}

/** Drops empty rows and trailing empty cells; every cell becomes a trimmed string. */
function trimRows(rows) {
  const out = [];
  for (const r of rows) {
    const cells = (r || []).map((c) => (c == null ? '' : String(c).trim()));
    while (cells.length && cells[cells.length - 1] === '') cells.pop();
    if (cells.length) out.push(cells);
  }
  return out;
}

/** Excel numbers as text: 9800011122 → "9800011122", 1.5 → "1.5" (no exponent, no grouping). */
export function numText(n) {
  if (!Number.isFinite(n)) return '';
  if (Number.isInteger(n)) return Math.abs(n) < 1e21 ? BigInt(n).toString() : String(n);
  return String(Math.round(n * 1e9) / 1e9);
}

// ---------------------------------------------------------------------------------------------
// ZIP (for .xlsx)
// ---------------------------------------------------------------------------------------------
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new SheetError('This file is not a valid .xlsx file.');
  const n = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let k = 0; k < n; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new SheetError('This file is not a valid .xlsx file.');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nl);
    files.set(name, { method, csize, off });
    p += 46 + nl + el + cl;
  }
  return (name) => {
    const f = files.get(name); if (!f) return null;
    const ln = buf.readUInt16LE(f.off + 26), le = buf.readUInt16LE(f.off + 28);
    const data = buf.subarray(f.off + 30 + ln + le, f.off + 30 + ln + le + f.csize);
    if (f.method === 0) return data.toString('utf8');
    if (f.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8');
    throw new SheetError('This .xlsx file uses an unsupported compression.');
  };
}
const xmlText = (s) => String(s).replace(/&(lt|gt|quot|apos|amp|#x[0-9a-fA-F]+|#\d+);/g, (m, e) => (
  e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'" : e === 'amp' ? '&' : e[1] === 'x' ? String.fromCodePoint(parseInt(e.slice(2), 16)) : String.fromCodePoint(Number(e.slice(1)))));
const tText = (xml) => { let out = ''; const re = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g; let m; while ((m = re.exec(xml))) out += xmlText(m[1]); return out; };
const colIndex = (ref) => { const m = /^([A-Z]+)/.exec(ref || ''); if (!m) return -1; let n = 0; for (const ch of m[1]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

export function readXlsx(buf) {
  const get = unzip(buf);
  const wb = get('xl/workbook.xml');
  if (!wb) throw new SheetError('This file is not a valid .xlsx file.');
  const first = /<(?:\w+:)?sheet\b[^>]*\br:id="([^"]+)"/.exec(wb) || /<(?:\w+:)?sheet\b[^>]*\bid="([^"]+)"/.exec(wb);
  let path = 'xl/worksheets/sheet1.xml';
  const rels = get('xl/_rels/workbook.xml.rels');
  if (first && rels) {
    const re = new RegExp(`<Relationship\\b[^>]*\\bId="${first[1]}"[^>]*>`); const r = re.exec(rels);
    const t = r && /Target="([^"]+)"/.exec(r[0]);
    if (t) path = t[1].startsWith('/') ? t[1].slice(1) : 'xl/' + t[1].replace(/^\.\//, '');
  }
  const sheet = get(path);
  if (!sheet) throw new SheetError('The first sheet of this .xlsx file could not be read.');
  const sstXml = get('xl/sharedStrings.xml') || '';
  const sst = []; { const re = /<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g; let m; while ((m = re.exec(sstXml))) sst.push(tText(m[1])); }
  const rows = [];
  const rowRe = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g; let rm; let rIdx = 0;
  while ((rm = rowRe.exec(sheet))) {
    const rn = /\br="(\d+)"/.exec(rm[1]); const ri = rn ? Number(rn[1]) - 1 : rIdx; rIdx = ri + 1;
    const cells = [];
    const cRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g; let cm; let ci = 0;
    while ((cm = cRe.exec(rm[2]))) {
      const attrs = cm[1], inner = cm[2] || '';
      const r = /\br="([A-Z]+\d+)"/.exec(attrs); const c = r ? colIndex(r[1]) : ci; ci = c + 1;
      const t = (/\bt="(\w+)"/.exec(attrs) || [])[1] || 'n';
      const v = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner);
      let val = '';
      if (t === 's') val = v ? sst[Number(v[1])] ?? '' : '';
      else if (t === 'inlineStr') val = tText(inner);
      else if (t === 'str' || t === 'e') val = v ? xmlText(v[1]) : '';
      else if (t === 'b') val = v ? (v[1] === '1' ? 'TRUE' : 'FALSE') : '';
      else val = v ? numText(Number(v[1])) : '';
      cells[c] = val;
    }
    rows[ri] = Array.from(cells, (x) => x ?? '');
  }
  return trimRows(Array.from(rows, (r) => r || []));
}

// ---------------------------------------------------------------------------------------------
// XLS: compound file (CFB) + BIFF8 workbook stream
// ---------------------------------------------------------------------------------------------
const CFB_SIG = 'd0cf11e0a1b11ae1';
const ENDOFCHAIN = 0xFFFFFFFE, FREESECT = 0xFFFFFFFF;

function cfbStream(buf, wanted) {
  if (buf.length < 512 || buf.subarray(0, 8).toString('hex') !== CFB_SIG) throw new SheetError('This file is not a valid .xls file.');
  const secSize = 1 << buf.readUInt16LE(30), miniSize = 1 << buf.readUInt16LE(32);
  const nFat = buf.readUInt32LE(44), dirStart = buf.readUInt32LE(48), miniCutoff = buf.readUInt32LE(56);
  const miniFatStart = buf.readUInt32LE(60), nMiniFat = buf.readUInt32LE(64);
  let difatStart = buf.readUInt32LE(68); const nDifat = buf.readUInt32LE(72);
  const sec = (i) => buf.subarray(512 + i * secSize, 512 + (i + 1) * secSize);
  const fatSecs = [];
  for (let i = 0; i < 109 && fatSecs.length < nFat; i++) fatSecs.push(buf.readUInt32LE(76 + i * 4));
  for (let d = 0; d < nDifat && difatStart !== ENDOFCHAIN && difatStart !== FREESECT; d++) {
    const s = sec(difatStart); const per = secSize / 4 - 1;
    for (let i = 0; i < per && fatSecs.length < nFat; i++) fatSecs.push(s.readUInt32LE(i * 4));
    difatStart = s.readUInt32LE(per * 4);
  }
  const fat = [];
  for (const fs of fatSecs) { const s = sec(fs); for (let i = 0; i < secSize; i += 4) fat.push(s.readUInt32LE(i)); }
  const chain = (start, table, limit = 1e6) => { const out = []; let s = start; while (s !== ENDOFCHAIN && s !== FREESECT && s < table.length && out.length < limit) { out.push(s); s = table[s]; } return out; };
  const readChain = (start) => Buffer.concat(chain(start, fat).map(sec));
  const dir = readChain(dirStart);
  const entries = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const nl = dir.readUInt16LE(o + 64);
    entries.push({ name: dir.toString('utf16le', o, o + Math.max(0, nl - 2)), type: dir[o + 66], start: dir.readUInt32LE(o + 116), size: dir.readUInt32LE(o + 120) });
  }
  const root = entries[0];
  const e = entries.find((x) => x.type === 2 && wanted.includes(x.name));
  if (!e) throw new SheetError('This .xls file has no workbook inside.');
  if (e.size >= miniCutoff) return readChain(e.start).subarray(0, e.size);
  const miniStream = readChain(root.start);
  const miniFat = []; for (const s of chain(miniFatStart, fat, nMiniFat)) { const b = sec(s); for (let i = 0; i < secSize; i += 4) miniFat.push(b.readUInt32LE(i)); }
  return Buffer.concat(chain(e.start, miniFat).map((i) => miniStream.subarray(i * miniSize, (i + 1) * miniSize))).subarray(0, e.size);
}

/** Reads one BIFF8 unicode string from a list of record bodies (handles CONTINUE). */
function biffStrings(parts, count) {
  const out = []; let pi = 0, o = 0; let cur = parts[0] || Buffer.alloc(0);
  const need = (n) => { if (o + n > cur.length) { pi++; cur = parts[pi] || Buffer.alloc(0); o = 0; } };
  const u8 = () => { need(1); return cur[o++]; };
  const u16 = () => { need(2); const v = cur.readUInt16LE(o); o += 2; return v; };
  const u32 = () => { need(4); const v = cur.readUInt32LE(o); o += 4; return v; };
  for (let k = 0; k < count && pi < parts.length; k++) {
    let cch = u16(); let flags = u8();
    let rich = 0, ext = 0;
    if (flags & 0x08) rich = u16();
    if (flags & 0x04) ext = u32();
    let s = '';
    while (cch > 0) {
      if (o >= cur.length) { pi++; cur = parts[pi] || Buffer.alloc(0); o = 0; if (!cur.length) break; flags = (flags & ~1) | (cur[o++] & 1); }
      const wide = flags & 1; const avail = Math.floor((cur.length - o) / (wide ? 2 : 1)); const take = Math.min(cch, avail);
      if (take <= 0) { o = cur.length; continue; }
      s += wide ? cur.toString('utf16le', o, o + take * 2) : cur.toString('latin1', o, o + take);
      o += take * (wide ? 2 : 1); cch -= take;
    }
    let skip = rich * 4 + ext;
    while (skip > 0) { const t = Math.min(skip, cur.length - o); o += t; skip -= t; if (skip > 0) { pi++; cur = parts[pi] || Buffer.alloc(0); o = 0; if (!cur.length) break; } }
    out.push(s);
  }
  return out;
}
function rkValue(rk) {
  let v;
  if (rk & 2) v = rk >> 2; else { const b = Buffer.alloc(8); b.writeUInt32LE(rk & 0xFFFFFFFC, 4); v = b.readDoubleLE(0); }
  return rk & 1 ? v / 100 : v;
}
function shortString(b, o) {
  const cch = b.readUInt16LE(o), wide = b[o + 2] & 1;
  return wide ? b.toString('utf16le', o + 3, o + 3 + cch * 2) : b.toString('latin1', o + 3, o + 3 + cch);
}

export function readXls(buf) {
  const wb = cfbStream(buf, ['Workbook', 'Book']);
  const recs = [];
  for (let o = 0; o + 4 <= wb.length;) { const type = wb.readUInt16LE(o), len = wb.readUInt16LE(o + 2); recs.push({ type, off: o, data: wb.subarray(o + 4, o + 4 + len) }); o += 4 + len; }
  let sst = []; let firstSheet = null;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.type === 0x0809 && r.data.length >= 2 && r.data.readUInt16LE(0) !== 0x0600 && i === 0) throw new SheetError('This .xls file is too old. Save it as .xlsx or .csv and try again.');
    if (r.type === 0x0085 && firstSheet === null && r.data[5] === 0) firstSheet = r.data.readUInt32LE(0);
    if (r.type === 0x00FC) {
      const parts = [r.data.subarray(8)]; let j = i + 1;
      while (recs[j] && recs[j].type === 0x003C) { parts.push(recs[j].data); j++; }
      sst = biffStrings(parts, r.data.readUInt32LE(4));
    }
  }
  if (firstSheet === null) throw new SheetError('This .xls file has no worksheet.');
  const rows = [];
  const put = (r, c, v) => { (rows[r] ||= [])[c] = v; };
  let i = recs.findIndex((x) => x.off === firstSheet);
  if (i < 0) throw new SheetError('This .xls file could not be read.');
  let pendingFormula = null;
  for (i++; i < recs.length; i++) {
    const { type, data: d } = recs[i];
    if (type === 0x000A) break; // EOF of the sheet
    if (type === 0x00FD) put(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)] ?? '');
    else if (type === 0x0203) put(d.readUInt16LE(0), d.readUInt16LE(2), numText(d.readDoubleLE(6)));
    else if (type === 0x027E) put(d.readUInt16LE(0), d.readUInt16LE(2), numText(rkValue(d.readInt32LE(6))));
    else if (type === 0x00BD) { const r = d.readUInt16LE(0); let c = d.readUInt16LE(2); for (let o = 4; o + 6 <= d.length - 2; o += 6) put(r, c++, numText(rkValue(d.readInt32LE(o + 2)))); }
    else if (type === 0x0204 || type === 0x00D6) put(d.readUInt16LE(0), d.readUInt16LE(2), shortString(d, 6));
    else if (type === 0x0205) put(d.readUInt16LE(0), d.readUInt16LE(2), d[7] ? '' : d[6] ? 'TRUE' : 'FALSE');
    else if (type === 0x0006) {
      const r = d.readUInt16LE(0), c = d.readUInt16LE(2);
      if (d.readUInt16LE(12) === 0xFFFF) { if (d[6] === 0) pendingFormula = [r, c]; else put(r, c, d[6] === 1 ? (d[8] ? 'TRUE' : 'FALSE') : ''); }
      else put(r, c, numText(d.readDoubleLE(6)));
    } else if (type === 0x0207 && pendingFormula) { put(pendingFormula[0], pendingFormula[1], shortString(d, 0)); pendingFormula = null; }
  }
  return trimRows(Array.from(rows, (r) => Array.from(r || [], (x) => x ?? '')));
}

/** buffer + file name → rows. Picks the reader from the file's own signature, not just its name. */
export function readSheet(buf, fileName = '') {
  if (!Buffer.isBuffer(buf) || !buf.length) throw new SheetError('The file is empty.');
  if (buf.subarray(0, 8).toString('hex') === CFB_SIG) return readXls(buf);
  if (buf[0] === 0x50 && buf[1] === 0x4B) return readXlsx(buf);
  if (/\.(xls|xlsx)$/i.test(fileName) && buf.subarray(0, 200).toString('latin1').includes('<')) {
    throw new SheetError('This Excel file is in an old XML format. Open it in Excel and save it as .xlsx or .csv.');
  }
  if (/\.(xls|xlsx)$/i.test(fileName)) throw new SheetError("This file isn't a valid Excel file. Download the template and try again.");
  return parseCsv(buf.toString('utf8'));
}

// ---------------------------------------------------------------------------------------------
// XLSX writer (text cells only)
// ---------------------------------------------------------------------------------------------
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colName = (i) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

function zip(files) {
  const locals = [], centrals = []; let off = 0;
  for (const [name, text] of files) {
    const nameB = Buffer.from(name, 'utf8'), raw = Buffer.from(text, 'utf8'), data = zlib.deflateRawSync(raw), crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(0x00210000, 10); lh.writeUInt32LE(crc >>> 0, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nameB.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(0x00210000, 12); ch.writeUInt32LE(crc >>> 0, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nameB.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nameB, data); centrals.push(ch, nameB); off += 30 + nameB.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** rows: array of arrays. First row is styled as a bold header. → Buffer (.xlsx). */
export function writeXlsx(rows, sheetName = 'Sheet1') {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const widths = Array.from({ length: width }, (_, c) => Math.min(48, Math.max(10, ...rows.slice(0, 200).map((r) => String(r[c] ?? '').length + 2))));
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (v === '' || v == null ? '' : `<c r="${colName(ci)}${ri + 1}" t="inlineStr"${ri === 0 ? ' s="1"' : ' s="2"'}><is><t xml:space="preserve">${esc(v)}</t></is></c>`)).join('')}</row>`).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData></worksheet>`;
  const name = esc(String(sheetName).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Sheet1');
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="0"/><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFE7F8"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', sheet],
  ]);
}
