// BSE iBBS (lib/bse.js, lib/bse-integration.js) and shared routing (lib/bid-routing.js): pure parts
// plus the HTTP session against a fake fetch. No real BSE, no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  BSE_URLS, bseUrl, pick, isOkCode, bsePasswordProblem, checksum, checksumKeyIv, CHECKSUM_ROUNDS, bseSession,
  mapAllotRow, mapAppStatus, subStatusFrom, buildOrder, readOrderResponse, loginErrorText,
} from '../lib/bse.js';
import {
  validateBseInput, bseView, urlsFor, planAllotment, dematKey, afterOrder, valuesBeforeModify,
  isAllotmentSlot, isSendWindow, isStatusSlot, passwordDaysLeft, roundsFor,
} from '../lib/bse-integration.js';
import { routeFor, pendingAction } from '../lib/bid-routing.js';

const KEY = 'DEMOKEY';
const ROUNDS = 1000;

function decrypt(b64, keyText, rounds) {
  const { key, iv } = checksumKeyIv(keyText, rounds);
  const d = crypto.createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([d.update(Buffer.from(b64, 'base64')), d.final()]).toString('utf8');
}
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex').toUpperCase();

test('URLs and small helpers', () => {
  assert.equal(bseUrl('https://x/svc/', 'v1', '/login'), 'https://x/svc/v1/login');
  assert.match(BSE_URLS.production.order, /^https:\/\/ibbsbidapi\.bseindia\.com\//);
  assert.match(BSE_URLS.uat.message, /^https:\/\/uat\.bseindia\.in\/ibbsmsgapi\//);
  assert.equal(pick({ TOKEN: 'a' }, 'token'), 'a');
  assert.ok(isOkCode('0') && isOkCode(0) && isOkCode('') && !isOkCode('012'));
  assert.deepEqual(urlsFor({ environment: 'uat' }), BSE_URLS.uat);
  assert.deepEqual(urlsFor({ environment: 'custom', orderBaseUrl: 'https://o', messageBaseUrl: 'https://m' }), { order: 'https://o', message: 'https://m' });
});

test('password rules: 8 chars, upper, lower, digit, special', () => {
  assert.equal(bsePasswordProblem('Demo@123'), null);
  assert.ok(bsePasswordProblem('Demo@12'));
  assert.ok(bsePasswordProblem('demo@123'));
  assert.ok(bsePasswordProblem('Demoa123'));
  assert.ok(bsePasswordProblem('Demo@abc'));
});

// BSE's worked sample ("Steps For Generation: V1"). Its payload shows the password masked, so the
// sample hash is taken as given: decrypting BSE's checksum with the UAT key must give that hash.
const BSE_SAMPLE_HASH = '3ACB64CC321072B2EE1EA80F5D7CC3A29DCE43F053C24A034F3B2F252FD3D0AA';
const BSE_SAMPLE_CHECKSUM = 'fDxOfnogt8t/3fYHwUTG1mwcpCwRlV1JixZPdQ8QSEkBLVisHAopMlhiN+/dw0hftgDYQAYyMJgLVfAvEMJblflYVx9j4t+Zu+R608Esl0k=';

test('checksum matches BSE\'s worked sample (UAT key, 1000 salt rounds)', () => {
  assert.equal(decrypt(BSE_SAMPLE_CHECKSUM, 'IBBSIBBS', 1000), BSE_SAMPLE_HASH);
  // Our encryption of the same hash gives BSE's checksum byte for byte.
  const { key, iv } = checksumKeyIv('IBBSIBBS', 1000);
  const c = crypto.createCipheriv('aes-256-cbc', key, iv);
  assert.equal(Buffer.concat([c.update(BSE_SAMPLE_HASH, 'utf8'), c.final()]).toString('base64'), BSE_SAMPLE_CHECKSUM);
});

test('checksum = AES-256-CBC(upper-case SHA256 hex), key/IV from key text and salt rounds', () => {
  const p = '{"a":1}';
  assert.equal(decrypt(checksum(p, KEY, ROUNDS), KEY, ROUNDS), sha(p));
  assert.notEqual(checksum(p, KEY, 1000), checksum(p, KEY, 2000));
  assert.notEqual(checksum(p, 'IBBS', 1000), checksum(p, 'IBBSIBBS', 1000));
  assert.deepEqual(CHECKSUM_ROUNDS, { uat: 100000, production: 1000 });
  assert.equal(roundsFor({ environment: 'uat' }), 100000);
  assert.equal(roundsFor({ environment: 'production' }), 1000);
  assert.equal(roundsFor({ environment: 'uat', checksumRounds: 1000 }), 1000);
});

function fakeFetch(handler) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const r = await handler(url, JSON.parse(init.body || '{}'), init.headers);
    const status = r.status || 200;
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return { status, ok: status < 400, text: async () => text, arrayBuffer: async () => Buffer.from(text) };
  };
  f.calls = calls;
  return f;
}

const CFG = { baseUrl: 'https://bse.test/svc', member: 'DEMO01', loginId: 'DEMOAPI1', password: 'Demo@123', ibbsId: 'B001', checksumKey: KEY, checksumRounds: ROUNDS };

test('login sends the doc body and headers, then uses the token with a checksum', async () => {
  const f = fakeFetch((url, body) => url.endsWith('/v1/login')
    ? { body: { token: 'TK1', errorcode: '0', branchcode: 'BR', message: 'ok' } }
    : { body: [{ scripid: 'DEMO', issuetype: 'BB' }] });
  const s = bseSession(CFG, { fetchImpl: f });
  const r = await s.login();
  assert.equal(r.branchCode, 'BR');
  const [login] = f.calls;
  assert.equal(login.url, 'https://bse.test/svc/v1/login');
  assert.deepEqual(JSON.parse(login.body), { membercode: 'DEMO01', loginid: 'DEMOAPI1', password: 'Demo@123', ibbsid: 'B001' });
  assert.equal(login.headers.Membercode, 'DEMO01');
  assert.equal(login.headers.Login, 'DEMOAPI1');
  assert.equal(login.headers.Token, '');
  assert.equal(decrypt(login.headers.Checksum, KEY, ROUNDS), sha(login.body));
  const issues = await s.openIssues();
  assert.equal(issues.length, 1);
  assert.equal(f.calls[1].headers.Token, 'TK1');
  assert.equal(f.calls[1].url, 'https://bse.test/svc/v1/openissue_new');
});

test('login errors: expired password, invalid, common codes', async () => {
  const exp = bseSession(CFG, { fetchImpl: fakeFetch(() => ({ body: { errorcode: '012', message: 'Change Password' } })) });
  await assert.rejects(exp.login(), (e) => e.code === 'passwordExpired');
  const bad = bseSession(CFG, { fetchImpl: fakeFetch(() => ({ body: { errorcode: '014', message: 'Invalid' } })) });
  await assert.rejects(bad.login(), (e) => e.code === 'login');
  const ck = bseSession(CFG, { fetchImpl: fakeFetch(() => ({ body: { errorcode: '94', errormsg: 'bad checksum' } })) });
  await assert.rejects(ck.login(), (e) => e.code === 'e94' && /Checksum/.test(e.message));
  const none = bseSession(CFG, { fetchImpl: fakeFetch(() => ({ body: [{ errorcode: '96', errormsg: 'No record' }] })) });
  assert.deepEqual(await none.openIssues(), []);
  const ip = bseSession(CFG, { fetchImpl: fakeFetch(() => ({ status: 403, body: '' })) });
  await assert.rejects(ip.login(), (e) => e.code === 'auth');
  assert.match(loginErrorText('006', ''), /API/i);
});

const BID = {
  app_no: 'IS261228000001', pay_mode: 'upi', category: 'retail', client_name: 'Demo Client (test)', dp_type: 'CDSL',
  dp_id: '12081600', dp_client_id: '00000001', pan: 'aaaaa0000a', upi: 'demo@upi', qty: 50, price: 300, cutoff: true, exch_ref: '',
};

test('buildOrder: CDSL, NSDL, cut-off price, modify / cancel, ASBA refused', () => {
  const n = buildOrder(BID, { symbol: 'demo', cutoffPrice: 310 }, 'N');
  assert.equal(n.scripid, 'DEMO');
  assert.equal(n.depository, 'CDSL');
  assert.equal(n.dpid, '0');
  assert.equal(n.clientbenfid, '1208160000000001');
  assert.equal(n.category, 'IND');
  assert.equal(n.panno, 'AAAAA0000A');
  assert.equal(n.bankname, '8888');
  assert.equal(n.location, 'UPIIDL');
  assert.equal(n.asba_upiid, '1');
  assert.equal(n.chequeamount, '15500.00');
  assert.deepEqual(n.bids, [{ bidid: '', quantity: '50', rate: '310.00', cuttoffflag: '1', orderno: 'IS261228000001', actioncode: 'N' }]);
  assert.equal(n.applicantname, 'Demo Client test');
  const nsdl = buildOrder({ ...BID, dp_type: 'NSDL', dp_id: 'IN300000', dp_client_id: '10000001', cutoff: false, category: 'hni' }, { symbol: 'DEMO' }, 'N', { hni: 'NOH' });
  assert.equal(nsdl.dpid, 'IN300000');
  assert.equal(nsdl.clientbenfid, '10000001');
  assert.equal(nsdl.category, 'NOH');
  assert.equal(nsdl.bids[0].rate, '300.00');
  assert.equal(nsdl.bids[0].cuttoffflag, '0');
  const m = buildOrder({ ...BID, exch_ref: '777' }, { symbol: 'DEMO', cutoffPrice: 310 }, 'M');
  assert.equal(m.bids[0].bidid, '777');
  assert.equal(m.bids[0].actioncode, 'M');
  assert.throws(() => buildOrder(BID, { symbol: 'DEMO' }, 'D'), (e) => e.code === 'bidid');
  assert.throws(() => buildOrder({ ...BID, pay_mode: 'asba' }, { symbol: 'DEMO' }, 'N'), (e) => e.code === 'asba');
});

test('readOrderResponse and afterOrder', () => {
  const ok = readOrderResponse({ applicationno: 'X', bids: [{ bidid: '555', errorcode: '0', message: 'Bid placed' }] });
  assert.deepEqual(ok, { ok: true, bidId: '555', message: 'Bid placed', code: '0' });
  const bad = readOrderResponse({ bids: [{ errorcode: '120', message: 'Invalid PAN' }] });
  assert.equal(bad.ok, false);
  assert.equal(readOrderResponse({ errorcode: '99', errormessage: 'format' }).ok, false);
  assert.equal(readOrderResponse({ bids: [{ errorcode: '0', message: 'Bid id 42 saved' }] }).bidId, '42');
  assert.deepEqual(afterOrder('N', ok), { status: 'accepted', exchRef: '555', subStatus: 'not_received', msg: 'Bid placed', event: 'bse_accepted' });
  assert.equal(afterOrder('N', bad).status, 'rejected');
  assert.equal(afterOrder('M', bad).event, 'bse_modify_rejected');
  assert.equal(afterOrder('M', bad).status, 'accepted');
  assert.equal(afterOrder('D', ok).status, 'cancelled');
  assert.equal(afterOrder('D', bad).status, 'accepted');
});

test('application status → our sub-status', () => {
  const s = mapAppStatus({ applicationno: 'A1', scripid: 'demo', dpstatus: 's', sponsorbankpaystatus: '100', sponsorbankamtblocked: '15000', bids: [{ bidid: '9', quantity: '50', rate: '300', cuttoffflag: '1', orderstatus: 'a' }] });
  assert.equal(s.symbol, 'DEMO');
  assert.equal(s.dpStatus, 'S');
  assert.equal(s.amountBlocked, 15000);
  assert.deepEqual(s.bids[0], { bidId: '9', qty: 50, rate: 300, cutoff: true, orderNo: '', status: 'A' });
  assert.equal(subStatusFrom(s), 'mandate_accepted');
  assert.equal(subStatusFrom({ ...s, dpStatus: 'R' }), 'pan_dp_mismatch');
  assert.equal(subStatusFrom({ ...s, payStatus: '1' }), 'mandate_pending');
  assert.equal(subStatusFrom({ ...s, payStatus: '10' }), 'mandate_pending');
  assert.equal(subStatusFrom({ ...s, payStatus: '31' }), 'mandate_declined');
  for (const p of ['11', '12', '21', '110']) assert.equal(subStatusFrom({ ...s, payStatus: p }), 'mandate_rejected');
  assert.equal(subStatusFrom({ ...s, payStatus: '' }), 'not_received');
  assert.equal(subStatusFrom(null), 'not_received');
});

test('valuesBeforeModify reads the last modified entry', () => {
  const b = { qty: 60, price: 310, cutoff: false, category: 'retail', history: [{ action: 'placed' }, { action: 'modified', from: { qty: 50, price: 300, cutoff: true } }] };
  assert.deepEqual(valuesBeforeModify(b), { qty: 50, price: 300, cutoff: true, category: 'retail', amount: 15000 });
  assert.equal(valuesBeforeModify({ history: [] }), null);
});

test('settings validation', () => {
  const ok = validateBseInput({ enabled: true, environment: 'uat', member: 'DEMO01', loginId: 'DEMOAPI1', ibbsId: 'B001', password: 'Demo@123', checksumKey: KEY, checksumRounds: '', hniCode: 'noh' });
  assert.ok(ok.ok, JSON.stringify(ok.fields));
  assert.equal(ok.config.environment, 'uat');
  assert.equal(ok.config.hniCode, 'NOH');
  assert.equal(ok.secrets.password, 'Demo@123');
  assert.equal(ok.secrets.checksumKey, KEY);
  assert.equal(ok.config.checksumRounds, 0);
  assert.equal(validateBseInput({ checksumRounds: '100000' }).config.checksumRounds, 100000);
  assert.equal('password' in ok.config, false);
  const missing = validateBseInput({ enabled: true });
  assert.ok(missing.fields.member && missing.fields.loginId && missing.fields.ibbsId);
  const custom = validateBseInput({ environment: 'custom' });
  assert.ok(custom.fields.orderBaseUrl && custom.fields.messageBaseUrl);
  const bad = validateBseInput({ environment: 'x', password: '123456789', checksumKey: 'x'.repeat(101), checksumRounds: '1.5', orderBaseUrl: 'ftp://x', hniCode: '1' });
  for (const k of ['environment', 'password', 'checksumKey', 'checksumRounds', 'orderBaseUrl', 'hniCode']) assert.ok(bad.fields[k], k);
  const clear = validateBseInput({ clearPassword: true, clearChecksumKey: 'on' });
  assert.deepEqual(clear.clear, { password: true, checksumKey: true });
});

test('safe view never includes secrets and lists what is missing', () => {
  const v = bseView({ config: { member: 'DEMO01', loginId: 'DEMOAPI1', ibbsId: 'B001', enabled: true }, secrets: { password: 'CIPHERTEXT-XYZ' }, status: {} }, { PAN_ENC_KEY: '' });
  assert.equal(JSON.stringify(v).includes('CIPHERTEXT-XYZ'), false);
  assert.equal(v.passwordSet, true);
  assert.equal(v.checksumKeySet, false);
  assert.deepEqual(v.missing, ['Checksum key']);
  assert.equal(v.ready, false);
  assert.equal(v.active, false);
  assert.deepEqual(v.urls, BSE_URLS.production);
});

test('password expiry: 15 days', () => {
  const now = new Date('2026-12-28T00:00:00Z');
  assert.equal(passwordDaysLeft('2026-12-28T00:00:00Z', now), 15);
  assert.equal(passwordDaysLeft('2026-12-10T00:00:00Z', now), -3);
  assert.equal(passwordDaysLeft(null, now), null);
});

test('allotment rows and plan', () => {
  const r = mapAllotRow({ applicationno: 'A1', symbol: 'demo', dpid: 'IN300000', client_BeneFeciary_ID: '10000001', AllotedQty: '50', TradeQty: '50', ResponseErrorcode: '0' });
  assert.equal(r.allottedQty, 50);
  assert.equal(dematKey('IN300000', '10000001'), 'IN30000010000001');
  const cdsl = mapAllotRow({ applicationno: 'ZZ', dpid: '0', client_BeneFeciary_ID: '1208160000000001', AllotedQty: '0', ResponseErrorcode: '0' });
  const plan = planAllotment([
    { id: 1, appNo: 'A1', status: 'accepted', allottedQty: 0, dpId: 'IN300000', dpClientId: '10000001' },
    { id: 2, appNo: 'B2', status: 'accepted', allottedQty: 0, dpId: '12081600', dpClientId: '00000001' },
    { id: 3, appNo: 'C3', status: 'cancelled', allottedQty: 0, dpId: 'IN300000', dpClientId: '10000001' },
  ], [r, cdsl]);
  assert.deepEqual(plan.map((p) => [p.id, p.status, p.allottedQty]), [[1, 'allotted', 50], [2, 'not_allotted', 0]]);
});

test('IST time slots', () => {
  // 2026-12-28 is a Monday. 10:30 IST = 05:00 UTC.
  assert.equal(isSendWindow(new Date('2026-12-28T05:00:00Z')), true);
  assert.equal(isSendWindow(new Date('2026-12-27T05:00:00Z')), false); // Sunday
  assert.equal(isSendWindow(new Date('2026-12-28T11:31:00Z')), false); // 17:01 IST
  assert.equal(isStatusSlot(new Date('2026-12-28T05:03:00Z')), false); // 10:33 IST
  assert.equal(isStatusSlot(new Date('2026-12-28T04:32:00Z')), true);  // 10:02 IST
  assert.equal(isAllotmentSlot(new Date('2026-12-28T04:35:00Z')), true); // 10:05 IST
  assert.equal(isAllotmentSlot(new Date('2026-12-28T04:36:00Z')), false);
});

test('routing: one exchange per application, SME issues forced, no fallback', () => {
  const both = { BSE: true, NSE: true };
  assert.equal(routeFor('BSE, NSE', 'BSE', both), 'BSE');
  assert.equal(routeFor('BSE, NSE', 'NSE', both), 'NSE');
  assert.equal(routeFor('NSE SME', 'BSE', both), 'NSE');
  assert.equal(routeFor('NSE EMERGE SME', 'BSE', both), 'NSE');
  assert.equal(routeFor('BSE SME', 'NSE', both), 'BSE');
  assert.equal(routeFor('BSE SME', 'NSE', { BSE: false, NSE: true }), '');
  assert.equal(routeFor('BSE, NSE', 'BSE', { BSE: false, NSE: true }), '');
  assert.equal(routeFor('BSE, NSE', '', both), '');
  assert.equal(pendingAction({ status: 'queued', exch_ref: '' }), 'N');
});
