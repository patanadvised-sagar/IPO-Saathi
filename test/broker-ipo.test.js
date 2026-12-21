// Pure rules of the partner IPO section (lib/broker-ipo.js). No database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
const m = await import('../lib/broker-ipo.js');

const main = { id: 'x', type: 'Mainboard', priceLow: 312, priceHigh: 328, lot: 45, open: '2026-12-20', close: '2026-12-22', allot: '2026-12-23', list: '2026-12-27' };
const sme = { ...main, type: 'SME', priceLow: 88, priceHigh: 93, lot: 1200 };
const upi = { upi: 'a@okhdfc', hasBank: false };

test('validateClient: good CDSL and NSDL clients', () => {
  const c = m.validateClient({ name: ' Ravi  Shah ', pan: 'abcps1234f', dpType: 'cdsl', boId: '1208 1600 1234 5678', upi: 'ravi@okhdfc', mobile: '+91 98765 43210' });
  assert.equal(c.ok, true);
  assert.deepEqual([c.value.name, c.value.pan, c.value.dpId, c.value.dpClientId, c.value.mobile], ['Ravi Shah', 'ABCPS1234F', '12081600', '12345678', '9876543210']);
  const n = m.validateClient({ name: 'M', pan: 'ABCPS5678K', dpType: 'NSDL', dpId: 'in301234', dpClientId: '10293847', bankAccount: '50100123456789', ifsc: 'hdfc0001234' });
  assert.equal(n.ok, true); assert.equal(n.value.dpId, 'IN301234'); assert.equal(n.value.ifsc, 'HDFC0001234');
});

test('validateClient: errors', () => {
  const c = m.validateClient({ name: '', pan: 'BAD', dpType: 'NSDL', dpId: 'IN12', mobile: '123' });
  assert.equal(c.ok, false);
  for (const k of ['name', 'pan', 'dpId', 'mobile', 'upi']) assert.ok(c.fields[k], k);
  assert.ok(m.validateClient({ name: 'A', pan: 'ABCPS1234F', dpType: 'CDSL', boId: '123', upi: 'a@b' }).fields.boId);
  assert.ok(m.validateClient({ name: 'A', pan: 'ABCPS1234F', dpType: 'CDSL', boId: '1208160012345678', bankAccount: '123456' }).fields.ifsc);
});

test('parseCsv handles quotes, commas, CRLF and BOM', () => {
  assert.deepEqual(m.parseCsv('\uFEFFa,b\r\n"x, y","he said ""hi"""\r\n\r\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
});

test('parseClientCsv maps headers and infers depository', () => {
  const r = m.parseClientCsv('Name,PAN,DP ID,Client ID,UPI ID,Family Group,Category\nA,ABCPS1234F,IN301234,10293847,a@b,Fam,RII\nB,ABCPS5678K,1208160012345678,,bk@ybl,,S-HNI');
  assert.equal(r.error, null);
  assert.equal(r.rows[0].input.dpType, 'NSDL'); assert.equal(r.rows[0].input.category, 'retail'); assert.equal(r.rows[0].input.familyGroup, 'Fam');
  assert.equal(r.rows[1].input.dpType, 'CDSL'); assert.equal(r.rows[1].input.category, 'shni'); assert.equal(r.rows[1].line, 3);
  assert.equal(m.validateClient(r.rows[1].input).ok, true);
  assert.ok(m.parseClientCsv('foo,bar\n1,2').error);
});

test('checkBid: retail mainboard limits, lot multiples, cut-off', () => {
  assert.equal(m.checkBid(main, { category: 'retail', qty: 45, cutoff: true }, upi).value.amount, 14760);
  assert.match(m.checkBid(main, { category: 'retail', qty: 50, cutoff: true }, upi).fields.qty, /multiples/);
  assert.match(m.checkBid(main, { category: 'retail', qty: 45 * 14, cutoff: true }, upi).fields.qty, /2,00,000/);
  assert.equal(m.checkBid(main, { category: 'retail', qty: 45 * 13, price: 312 }, upi).ok, true);
  assert.match(m.checkBid(main, { category: 'retail', qty: 45, price: 300 }, upi).fields.price, /band/);
  assert.match(m.checkBid(main, { category: 'shni', qty: 45 * 14, cutoff: true }, upi).fields.cutoff, /cut-off/);
});

test('checkBid: HNI bands and UPI limit', () => {
  assert.equal(m.checkBid(main, { category: 'shni', qty: 45 * 14, price: 328 }, upi).ok, true);
  assert.match(m.checkBid(main, { category: 'shni', qty: 45 * 13, price: 328 }, upi).fields.qty, /S-HNI starts/);
  // ₹5 lakh+ needs a bank account
  const big = m.checkBid(main, { category: 'shni', qty: 45 * 40, price: 328 }, upi);
  assert.match(big.fields.payment, /5 lakh/);
  const asba = m.checkBid(main, { category: 'shni', qty: 45 * 40, price: 328 }, { upi: 'a@b', hasBank: true });
  assert.equal(asba.value.payMode, 'asba');
  assert.match(m.checkBid(main, { category: 'bhni', qty: 45 * 40, price: 328 }, { hasBank: true }).fields.qty, /B-HNI starts/);
});

test('checkBid: SME retail is exactly 2 lots', () => {
  assert.equal(m.checkBid(sme, { category: 'retail', qty: 2400, cutoff: true }, upi).ok, true);
  assert.match(m.checkBid(sme, { category: 'retail', qty: 1200, cutoff: true }, upi).fields.qty, /exactly 2 lots/);
});

test('biddingOpen: upcoming and open only', () => {
  assert.equal(m.biddingOpen(main, '2026-12-19'), true);
  assert.equal(m.biddingOpen(main, '2026-12-22'), true);
  assert.equal(m.biddingOpen(main, '2026-12-23'), false);
});
