import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  nseDate, toNseDate, queryAuthHeader, prettyName, nameKey, addWorkingDays, mapMasterRow, subsFromCatwise,
  subsKeyFor, isEquityIpo, nseSession, nseQuery, baseUrlFor,
} from '../lib/nse.js';
import { validateNseInput, nseView, nsePasswordProblem, maskId, passwordDaysLeft } from '../lib/integrations.js';
import { nseProvider, combinedProvider } from '../lib/provider.js';
import { makeMatcher } from '../lib/core.js';

test('dates and auth header follow the NSE documents', () => {
  assert.equal(nseDate('03-01-2019'), '2019-01-03');
  assert.equal(nseDate('01-12-2015 14:30:45'), '2015-12-01');
  assert.equal(nseDate('31-02-2019'), null);
  assert.equal(toNseDate('2026-12-21'), '21-12-2026');
  // example from the Query API document: M001 / USER1 / Pass@123
  assert.equal(queryAuthHeader('M001', 'USER1', 'Pass@123'), 'Basic TTAwMV5VU0VSMTpQYXNzQDEyMw==');
  assert.equal(baseUrlFor('uat'), 'https://uat-ipo.nseindia.com/eipo');
  assert.equal(baseUrlFor('production'), 'https://eipo.nseindia.com/eipo');
  assert.equal(baseUrlFor('custom', 'https://x.example/eipo/'), 'https://x.example/eipo');
});

test('names are cleaned and matched across sources', () => {
  assert.equal(prettyName('ABC INFRA LIMITED'), 'Abc Infra');
  assert.equal(prettyName('JSW CEMENT LTD'), 'JSW Cement');
  assert.equal(prettyName('Sample Industries Ltd.'), 'Sample Industries');
  assert.equal(prettyName('SHREE RAM AND SONS INDIA LIMITED'), 'Shree Ram and Sons India');
  assert.equal(nameKey('ABC Infra Limited'), nameKey('abc infra'));
  assert.equal(nameKey('Shree & Co Ltd'), nameKey('Shree and Co'));
});

test('working days skip weekends and NSE holidays', () => {
  // Fri 2026-12-18 → T+1 Mon 21; with 21 a holiday → Tue 22
  assert.equal(addWorkingDays('2026-12-18', 1), '2026-12-21');
  assert.equal(addWorkingDays('2026-12-18', 1, new Set(['2026-12-21'])), '2026-12-22');
  assert.equal(addWorkingDays('2026-12-18', 3, new Set(['2026-12-25'])), '2026-12-23');
});

const MASTER = {
  symbol: 'SAMPLEIPO', name: 'Sample Industries', issueType: 'EQUITY', lotSize: 1, minBidQuantity: 100, faceValue: 10,
  minPrice: 12.0, maxPrice: 12.5, tickSize: 0.05, cutoffPrice: 12.5, biddingStartDate: '16-12-2026', biddingEndDate: '18-12-2026',
  dailyStartTime: '10:00:00', dailyEndTime: '17:00:00', isin: 'INE121212121', issueSize: 150000000, registrar: 'XYZ Registrars',
};

test('IPO master row maps to our IPO shape', () => {
  const m = mapMasterRow(MASTER);
  assert.equal(m.nseSymbol, 'SAMPLEIPO');
  assert.equal(m.type, 'Mainboard');
  assert.equal(m.lot, 100);
  assert.equal(m.priceLow, 12);
  assert.equal(m.priceHigh, 13); // DB stores whole rupees
  assert.equal(m.open, '2026-12-16');
  assert.equal(m.close, '2026-12-18');
  assert.equal(m.allot, '2026-12-21');
  assert.equal(m.list, '2026-12-23');
  assert.equal(m.sizeCr, 267.86); // 150M shares on the exchange = 70% of the issue
  // real row from NSE, 28 Dec 2026: Transline Technologies ₹252–265, lot 56, ₹429.07 Cr
  const tl = mapMasterRow({ symbol: 'TRANSLINE', name: 'Transline Technologies Limited', issueType: 'EQUITY', subType: '', lotSize: 56, minBidQuantity: 56, minPrice: 252, maxPrice: 265, biddingStartDate: '28-12-2026', biddingEndDate: '30-12-2026', issueSize: 11334050 });
  assert.deepEqual([tl.priceLow, tl.priceHigh, tl.lot, tl.sizeCr], [252, 265, 56, 429.07]);
  const sme = mapMasterRow({ symbol: 'CONCEPTIA', name: 'Conceptia Technologies Limited', issueType: 'EQUITY', subType: 'SME', lotSize: 1600, minBidQuantity: 3200, minPrice: 77, maxPrice: 81, biddingStartDate: '28-12-2026', biddingEndDate: '30-12-2026', issueSize: 1865600 });
  assert.deepEqual([sme.type, sme.lot, sme.exch], ['SME', 1600, 'NSE SME']);
  assert.equal(m.details.faceValue, 10);
  assert.equal(mapMasterRow({ ...MASTER, issueType: 'DEBT' }), null);
  assert.equal(mapMasterRow({ ...MASTER, subType: 'SSE' }), null);
  assert.equal(mapMasterRow({ ...MASTER, subType: 'SME' }).type, 'SME');
  assert.equal(mapMasterRow({ ...MASTER, issueSize: 1875000000 }, new Set(), { issueSizeUnit: 'rupees', excludeAnchor: false }).sizeCr, 187.5);
  assert.equal(isEquityIpo({ issueType: 'REITS' }), false);
  assert.equal(mapMasterRow({ ...MASTER, symbol: 'TESTSMEAPI', name: 'TEST SME API' }), null);
  assert.equal(mapMasterRow({ ...MASTER, symbol: 'CONCEPTIA', name: 'Conceptia Ltd' }).nseSymbol, 'CONCEPTIA');
  assert.ok(mapMasterRow({ ...MASTER, symbol: 'TESTSMEAPO' }, new Set(), { includeTestIssues: true }));
});

test('subscription from category-wise demand', () => {
  assert.equal(subsKeyFor('NIB'), 'nii');
  assert.equal(subsKeyFor('INDIV'), 'retail');
  const demand = [
    { category: 'QIB', subCategory: 'FII', quantity: 3000000 },
    { category: 'NIB', subCategory: 'IND', quantity: 4500000 },
    { category: 'RETAIL', subCategory: 'IND', quantity: 7000000 },
  ];
  // 7,000,000 shares on the exchange (anchor already out): QIB 20/70, NII 15/70, retail 35/70
  const s = subsFromCatwise(demand, { offeredShares: 7000000 });
  assert.deepEqual(s, { qib: 1.5, nii: 3, retail: 2, total: 2.07 }); // 14.5M bid / 7M on the exchange
  const noAnchor = subsFromCatwise(demand, { offeredShares: 10000000, excludeAnchor: false });
  assert.equal(noAnchor.qib, 0.6);
  const own = subsFromCatwise(demand, { offeredShares: 10000000, reservation: { qib: 50, nii: 15, retail: 35 }, excludeAnchor: false });
  assert.equal(own.retail, 2);
  const sme = subsFromCatwise(demand, { offeredShares: 10000000, reservation: { qib: 20, nii: 30, retail: 50 }, excludeAnchor: false });
  assert.equal(sme.nii, 1.5);
  assert.equal(subsFromCatwise(demand, { offeredShares: 0 }), null);
});

test('settings validation keeps passwords out of config', () => {
  const v = validateNseInput({ enabled: true, member: 'M0001', loginId: 'U0001', password: 'Zcs@44556677', environment: 'uat' });
  assert.equal(v.ok, true);
  assert.equal(v.config.member, 'M0001');
  assert.equal(v.secrets.password, 'Zcs@44556677');
  assert.ok(!JSON.stringify(v.config).includes('Zcs@'));
  assert.equal(validateNseInput({ enabled: true }).fields.member !== undefined, true);
  assert.ok(validateNseInput({ member: 'bad code!' }).fields.member);
  assert.ok(validateNseInput({ environment: 'custom' }).fields.baseUrl);
  assert.ok(validateNseInput({ environment: 'production', baseUrl: 'http://x.example' }).fields.baseUrl);
  const view = nseView({ config: v.config, secrets: { password: 'ENCRYPTED' }, status: {} }, { NODE_ENV: 'test' });
  assert.equal(view.passwordSet, true);
  assert.equal(view.ready, true);
  assert.ok(!JSON.stringify(view).includes('ENCRYPTED'));
  assert.equal(nsePasswordProblem('short'), 'Use 12 to 15 characters.');
  assert.equal(nsePasswordProblem('rtY#67U56677'), null);
  assert.equal(nsePasswordProblem('rtYa67U56677'), 'Add a special character such as @ # $ %.');
  assert.equal(maskId('U0001'), 'U0•01');
  assert.equal(passwordDaysLeft(new Date(Date.now() - 300 * 86400000).toISOString()), 65 - 1 + 1);
});

test('matcher pairs by NSE symbol, slug, then company name', () => {
  const m = makeMatcher([
    { id: 'a', slug: 'abc-infra', name: 'ABC Infra', details: {} },
    { id: 'b', slug: 'xyz', name: 'XYZ Ltd', details: { nseSymbol: 'XYZ' } },
  ]);
  assert.equal(m.find({ nseSymbol: 'XYZ', name: 'Something else' }).id, 'b');
  assert.equal(m.find({ nseSymbol: 'ABCINFRA', name: 'ABC INFRA LIMITED' }).id, 'a');
  assert.equal(m.find({ slug: 'abc-infra', name: 'x' }).id, 'a');
  assert.equal(m.find({ nseSymbol: 'XYZ2', name: 'XYZ' }), null);
});

// --- A fake NSE host --------------------------------------------------------------------------
function fakeNse({ password = 'Zcs@44556677' } = {}) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, headers: req.headers, body });
      const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      const authed = req.headers['access-token'] === 'tok123';
      if (req.url === '/eipo/v1/login') {
        const b = JSON.parse(body || '{}');
        if (b.member === 'M0001' && b.loginId === 'U0001' && b.password === password) return send({ member: b.member, loginId: b.loginId, status: 'success', currentTime: '21-12-2026 10:00:00', token: 'tok123' });
        return send({ status: 'failed', reason: 'Invalid credentials' });
      }
      if (req.url === '/eipo/v1/logout') return send({ status: 'success' });
      if (req.url === '/eipo/v1/ipomaster') return authed ? send({ status: 'success', data: [{ ...MASTER, biddingStartDate: '18-12-2026', biddingEndDate: '22-12-2026' }, { ...MASTER, symbol: 'DEBT1', issueType: 'DEBT' }] }) : send({ status: 'failed', reason: 'no token' }, 401);
      if (req.url.startsWith('/eipo/v1/holidaymaster/')) return send({ status: 'success', data: [{ date: '25-12-2026', desc: 'Christmas', segmentEligibility: ['IPO', 'DEBT'] }] });
      if (req.url === '/eipo/mktdata/v1/catwise/SAMPLEIPO') {
        if (req.headers.authorization !== queryAuthHeader('M0001', 'U0001', password)) return send({ status: 'failed' }, 401);
        if (req.method === 'GET') return send({}, 405);
        return send({ symbol: 'SAMPLEIPO', status: 'success', demand: [{ category: 'QIB', subCategory: 'FII', quantity: 30000000 }, { category: 'RETAIL', subCategory: 'IND', quantity: 52500000 }] });
      }
      send({ status: 'failed', reason: 'not found' }, 404);
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls, base: `http://127.0.0.1:${srv.address().port}/eipo` })));
}

test('web session and query client talk to the host as documented', async () => {
  const { srv, calls, base } = await fakeNse();
  try {
    const s = nseSession({ baseUrl: base, member: 'M0001', loginId: 'U0001', password: 'Zcs@44556677', userAgent: 'Test/1' });
    await s.login();
    const rows = await s.ipoMaster();
    assert.equal(rows.length, 2);
    const hol = await s.holidays('2026-12-01', '2026-12-31');
    assert.ok(hol.has('2026-12-25'));
    await s.logout();
    assert.equal(calls[0].headers['user-agent'], 'Test/1');
    assert.equal(calls[1].headers['access-token'], 'tok123');
    assert.ok(calls.some((c) => c.url === '/eipo/v1/holidaymaster/01-12-2026/31-12-2026'));
    const q = nseQuery({ baseUrl: base, member: 'M0001', loginId: 'U0001', password: 'Zcs@44556677' });
    const d = await q.catwise('SAMPLEIPO'); // GET → 405 → POST
    assert.equal(d.length, 2);
    const bad = nseSession({ baseUrl: base, member: 'M0001', loginId: 'U0001', password: 'wrong' });
    await assert.rejects(bad.login(), /Invalid credentials/);
  } finally { srv.close(); }
});

test('NSE provider returns equity IPOs with demand for open issues', async () => {
  const { srv, base } = await fakeNse();
  try {
    const p = nseProvider({ enabled: true, environment: 'custom', baseUrl: base, member: 'M0001', loginId: 'U0001', password: 'Zcs@44556677' },
      { env: { NODE_ENV: 'test', TODAY_OVERRIDE: '2026-12-21' } });
    assert.equal(p.isConfigured(), true);
    const items = await p.fetchCurrentIpos();
    assert.equal(items.length, 1);
    assert.equal(items[0].close, '2026-12-22');
    assert.equal(items[0].allot, '2026-12-23');
    assert.equal(items[0].list, '2026-12-28'); // 24th, 26-27 weekend, 25th holiday → 23, 24, 28
    assert.equal(items[0].catwise.length, 2);
    const live = await p.fetchLiveUpdates();
    assert.ok(live.nse.SAMPLEIPO);
    const broken = nseProvider({ enabled: true, environment: 'custom', baseUrl: base, member: 'M0001', loginId: 'U0001', password: 'nope' }, { env: { NODE_ENV: 'test' } });
    const ok = { name: 'apify', isConfigured: () => true, fetchCurrentIpos: async () => [{ name: 'A' }], fetchLiveUpdates: async () => ({ gmp: { a: 5 }, subs: {} }) };
    const c = combinedProvider([ok, broken]);
    assert.equal((await c.fetchCurrentIpos()).length, 1);
    assert.match(c.warnings[0], /^nse: NSE login failed/);
  } finally { srv.close(); }
});
