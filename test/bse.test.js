import test from 'node:test';
import assert from 'node:assert/strict';
import { bseUrl, pick, mapAllotRow, bseSession } from '../lib/bse.js';
import { validateBseInput, bseView, planAllotment, dematKey, isAllotmentSlot } from '../lib/bse-integration.js';

const SAMPLE = { AllotedPrice: '0.00', AllotedQty: '0', ResponseErrorcode: '0', ResponseMessage: '', TradePrice: '300.0000', TradeQty: '100', applicationno: '910000089', client_BeneFeciary_ID: '10920279', dpid: 'IN301983', membercode: '1003', orderno: '968320507', panno: 'AAAAA0000A', symbol: 'MDRCL' };

test('url and case-insensitive pick', () => {
  assert.equal(bseUrl('https://x.test/api/', '/v1/', 'login'), 'https://x.test/api/v1/login');
  assert.equal(bseUrl('https://x.test/api', '', 'login'), 'https://x.test/api/login');
  assert.equal(pick({ TOKEN: 'a' }, 'token'), 'a');
});

test('maps the sample allotment row from BSE', () => {
  const r = mapAllotRow(SAMPLE);
  assert.equal(r.appNo, '910000089'); assert.equal(r.bidQty, 100); assert.equal(r.bidPrice, 300);
  assert.equal(r.allottedQty, 0); assert.equal(r.ok, true); assert.equal(r.dpId, 'IN301983'); assert.equal(r.clientId, '10920279');
});

function fakeFetch(handlers) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    const h = handlers[url.split('/').pop()];
    const out = typeof h === 'function' ? h(opts) : h;
    return new Response(out.binary || JSON.stringify(out.json), { status: out.status || 200, headers: { 'content-type': out.binary ? 'application/zip' : 'application/json' } });
  };
  fn.calls = calls;
  return fn;
}

test('login then allotment sends MEMBERCODE / LOGIN / TOKEN headers', async () => {
  const f = fakeFetch({ login: { json: { membercode: '325', token: 'tok123', errorcode: 0, message: 'ok' } }, Allocationdownload_New: { json: [SAMPLE] } });
  const s = bseSession({ baseUrl: 'https://bse.test/api', apiVersion: 'v1', member: '325', loginId: 'L1', password: 'pw', ibbsId: 'B1' }, { fetchImpl: f });
  await s.login();
  assert.deepEqual(f.calls[0].body, { membercode: '325', loginid: 'L1', password: 'pw', ibbsid: 'B1' });
  const rows = await s.allotment('mdrcl', ['910000089']);
  assert.equal(rows.length, 1);
  const h = f.calls[1].opts.headers;
  assert.equal(h.TOKEN, 'tok123'); assert.equal(h.MEMBERCODE, '325'); assert.equal(h.LOGIN, 'L1');
  assert.deepEqual(f.calls[1].body, { symbol: 'MDRCL', appno: ['910000089'] });
  assert.ok(!f.calls[1].url.includes('pw'));
});

test('login failure and zip download', async () => {
  const bad = bseSession({ baseUrl: 'https://bse.test', member: '1', loginId: 'L', password: 'x' }, { fetchImpl: fakeFetch({ login: { json: { errorcode: '101', message: 'INVALID PASSWORD' } } }) });
  await assert.rejects(bad.login(), /INVALID PASSWORD/);
  const zip = Buffer.from([0x50, 0x4b, 3, 4, 1, 2]);
  const s = bseSession({ baseUrl: 'https://bse.test', apiVersion: 'v1', member: '1', loginId: 'L', password: 'x' }, { fetchImpl: fakeFetch({ login: { json: { token: 't', errorcode: 0 } }, Allocationdownload: { binary: zip } }) });
  await s.login();
  assert.deepEqual(await s.allotmentFile('ABC', 'IPO'), zip);
  const nf = bseSession({ baseUrl: 'https://bse.test', member: '1', loginId: 'L', password: 'x' }, { fetchImpl: fakeFetch({ login: { status: 404, json: {} } }) });
  await assert.rejects(nf.login(), /404/);
});

test('settings validation', () => {
  const v = validateBseInput({ enabled: true, baseUrl: 'https://bse.test/api/', member: '325', loginId: '1027518API1', ibbsId: 'ABC123', password: 'p' });
  assert.equal(v.ok, true); assert.equal(v.config.baseUrl, 'https://bse.test/api'); assert.equal(v.secrets.password, 'p');
  assert.ok(!('password' in v.config));
  assert.equal(validateBseInput({ enabled: true }).fields.baseUrl !== undefined, true);
  assert.equal(validateBseInput({ baseUrl: 'ftp://x' }).ok, false);
  assert.equal(validateBseInput({ baseUrl: 'http://x.test' }).ok, false);
  const view = bseView({ config: v.config, secrets: { password: 'CIPHERTEXT-XYZ' }, status: {} }, { NODE_ENV: 'test' });
  assert.equal(view.ready, true); assert.equal(view.passwordSet, true); assert.ok(!JSON.stringify(view).includes('CIPHERTEXT-XYZ'));
});

test('allotment plan matches by app no, then demat', () => {
  const rows = [mapAllotRow({ ...SAMPLE, applicationno: 'BSE1', AllotedQty: '100' }), mapAllotRow({ ...SAMPLE, applicationno: 'X9', dpid: 'IN300000', client_BeneFeciary_ID: '12345678', AllotedQty: '0' }), mapAllotRow({ ...SAMPLE, applicationno: 'ERR', ResponseErrorcode: '5' })];
  const bids = [
    { id: 'a', appNo: 'BSE1', dpId: '', dpClientId: '', status: 'accepted', allottedQty: 0 },
    { id: 'b', appNo: 'IS-1', dpId: 'IN300000', dpClientId: '12345678', status: 'queued', allottedQty: 0 },
    { id: 'c', appNo: 'ERR', dpId: '', dpClientId: '', status: 'accepted', allottedQty: 0 },
    { id: 'd', appNo: 'BSE1', dpId: '', dpClientId: '', status: 'cancelled', allottedQty: 0 },
  ];
  const p = planAllotment(bids, rows);
  assert.deepEqual(p.map((x) => [x.id, x.status, x.allottedQty]), [['a', 'allotted', 100], ['b', 'not_allotted', 0]]);
  assert.deepEqual(planAllotment([{ ...bids[0], status: 'allotted', allottedQty: 100 }], rows), []);
  assert.equal(dematKey('in301983 ', '10920279'), 'IN30198310920279');
});

test('allotment slot: :05 past each hour 10–21 IST', () => {
  assert.equal(isAllotmentSlot(new Date('2026-12-25T04:35:00Z')), true);  // 10:05 IST
  assert.equal(isAllotmentSlot(new Date('2026-12-25T04:36:00Z')), false);
  assert.equal(isAllotmentSlot(new Date('2026-12-25T03:35:00Z')), false); // 09:05 IST
  assert.equal(isAllotmentSlot(new Date('2026-12-25T15:35:00Z')), true);  // 21:05 IST
});
