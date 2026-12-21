// lib/sheet.js: CSV parsing and the XLSX writer/reader round trip. No database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, readSheet, writeXlsx, SheetError } from '../lib/sheet.js';

test('parseCsv handles quotes, commas, CRLF and BOM', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x, y","he said ""hi"""\r\n\r\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
});

test('writeXlsx output reads back the same rows', () => {
  const rows = [['Group', 'First Applicant', 'DP ID'], ['MEHTA', 'Ünïcode & <name>', '1208160012345678'], ['', 'Second', '']];
  const buf = writeXlsx(rows, 'Upload_Template');
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  const back = readSheet(buf, 'x.xlsx').map((r) => r.map((c) => String(c ?? '')));
  assert.deepEqual(back.slice(0, 2), rows.slice(0, 2));
  assert.equal(back[2][1], 'Second');
});

test('readSheet rejects files that are not spreadsheets', () => {
  assert.throws(() => readSheet(Buffer.from('hello'), 'x.xlsx'), SheetError);
  assert.throws(() => readSheet(Buffer.from('hello'), 'x.xls'), SheetError);
});
