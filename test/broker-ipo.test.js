// Pure rules of the partner IPO section (lib/broker-ipo.js). No database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.NODE_ENV = 'test';
const m = await import('../lib/broker-ipo.js');

const main = { id: 'x', type: 'Mainboard', priceLow: 312, priceHigh: 328, lot: 45, open: '2026-12-20', close: '2026-12-22', allot: '2026-12-23', list: '2026-12-27' };
const sme = { ...main, type: 'SME', priceLow: 88, priceHigh: 93, lot: 1200 };
const upi = { upi: 'a@okhdfc', hasBank: false };

const cdsl = (bo, extra = {}) => ({ dpType: 'CDSL', dpId: bo, isDefault: true, ...extra });

test('normalizeDemat: NSDL with or without IN, CDSL 16 digits', () => {
  assert.deepEqual(m.normalizeDemat('NSDL', '301234', '10293847'), { dpType: 'NSDL', dpId: 'IN301234', clientId: '10293847' });
  assert.deepEqual(m.normalizeDemat('nsdl', 'IN30123410293847', ''), { dpType: 'NSDL', dpId: 'IN301234', clientId: '10293847' });
  assert.deepEqual(m.normalizeDemat('CDSL', '1208 1600 1234 5678', ''), { dpType: 'CDSL', dpId: '12081600', clientId: '12345678' });
  assert.equal(m.normalizeDemat('NSDL', '30034', '1'), null);
  assert.equal(m.normalizeDemat('CDSL', '123', ''), null);
});

test('validateClient: several demat, bank and UPI accounts, one default each', () => {
  const c = m.validateClient({ name: ' Arjun  Mehta ', pan: 'abcpm1234d', taxStatus: 'IND', mobile: '+91 98000 11122', pincode: '400001', familyGroup: 'mehta',
    demats: [{ dpType: 'NSDL', dpId: '301234', clientId: '10293847' }, cdsl('1208160012345678')],
    banks: [{ bankName: 'ICICI Bank Ltd', account: '12345678901' }, { bankName: 'HDFC Bank Ltd', account: '50100123456789', isDefault: true }],
    upis: [{ upi: '9800011122@ybl' }, { upi: '9800033344@ybl' }] });
  assert.equal(c.ok, true, JSON.stringify(c.fields));
  const v = c.value;
  assert.equal(v.name, 'ARJUN MEHTA'); assert.equal(v.pan, 'ABCPM1234D'); assert.equal(v.mobile, '9800011122'); assert.equal(v.familyGroup, 'MEHTA');
  assert.equal(v.demats.length, 2); assert.equal(v.demats.filter((d) => d.isDefault).length, 1); assert.equal(v.demats[1].isDefault, true);
  assert.equal(v.banks.filter((b) => b.isDefault).length, 1); assert.equal(v.upis.filter((u) => u.isDefault).length, 1); assert.equal(v.upis[0].isDefault, true);
});

test('validateClient: field errors use list keys, and PAN must match the status', () => {
  const c = m.validateClient({ name: '', pan: 'ABCPM1234D', taxStatus: 'HUF', mobile: '123', demats: [{ dpType: 'NSDL', dpId: '30034', clientId: '1' }], banks: [{ bankName: '', account: '12' }], upis: [{ upi: 'bad' }] });
  assert.equal(c.ok, false);
  for (const k of ['name', 'taxStatus', 'mobile', 'demats.0.dpId', 'banks.0.bankName', 'banks.0.account', 'upis.0.upi']) assert.ok(c.fields[k], k);
  assert.ok(m.validateClient({ name: 'A', pan: 'ABCPS1234F', demats: [], upis: [{ upi: 'ab@ybl' }] }).fields['demats.0.dpId'] || m.validateClient({ name: 'A', pan: 'ABCPS1234F', demats: [], upis: [{ upi: 'ab@ybl' }] }).fields.demats);
  const noPay = m.validateClient({ name: 'A', pan: 'ABCPS1234F', demats: [cdsl('1208160012345678')] });
  assert.equal(noPay.ok, false);
});

test('mapSheetRows: reads the broker template header and actions', () => {
  const head = ['Group', 'First Applicant', 'First Applicant PAN', 'Address', 'City', 'Pincode', 'Tel/Mobile', 'Email', 'NSDL/CDSL', 'DP ID', 'Client ID', 'ASBA Bank Name', 'ASBA Bank Branch', 'ASBA BANK Account No', 'UPI', 'Status', 'Active/InActive', 'Action'];
  const r = m.mapSheetRows([head,
    ['MEHTA', 'Arjun Mehta', 'ABCPM1234D', 'Mumbai', 'Mumbai', '400001', '9800011122', '', 'NSDL', 'IN301234', '10293847', 'HDFC Bank Ltd', 'Ahmedabad', '50100123456789', '9800011122@ybl', 'IND', 'Active', ''],
    ['', 'B', 'ABCPS1234F', '', '', '', '', '', 'CDSL', '1208160012345678', '', '', '', '', 'b@ybl', '', 'InActive', 'D'],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '']]);
  assert.equal(r.error, null);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].action, 'add'); assert.equal(r.rows[1].action, 'delete'); assert.equal(r.rows[1].line, 3);
  assert.equal(m.validateClient(r.rows[0].input).ok, true);
  assert.ok(m.mapSheetRows([['foo', 'bar'], ['1', '2']]).error);
});

test('categories are Individual, HNI and Employee', () => {
  assert.deepEqual(m.BID_CATEGORIES, ['retail', 'hni', 'employee']);
  assert.equal(m.CATEGORY_LABEL.retail, 'Individual');
  assert.equal(m.checkBid(main, { category: 'shareholder', qty: 45, cutoff: true }, upi).fields.category, 'Choose a category.');
});

test('bid status rows: pending, initiated, success with UPI detail', () => {
  assert.deepEqual(m.bidStatusKeys({ status: 'queued' }), ['pending']);
  assert.deepEqual(m.bidStatusKeys({ status: 'submitted' }), ['initiated']);
  assert.deepEqual(m.bidStatusKeys({ status: 'accepted', sub_status: 'mandate_pending', pay_mode: 'upi' }), ['success', 'mandate_pending']);
  assert.deepEqual(m.bidStatusKeys({ status: 'allotted', pay_mode: 'upi' }), ['success', 'not_received']);
  assert.deepEqual(m.bidStatusKeys({ status: 'accepted', pay_mode: 'asba' }), ['success']);
  const s = m.bidSummary([{ status: 'queued', pay_mode: 'upi' }, { status: 'queued', pay_mode: 'asba' }, { status: 'cancelled', pay_mode: 'upi' }]);
  const row = (k) => s.find((x) => x.key === k);
  assert.deepEqual([row('pending').asba, row('pending').upi, row('pending').total], [1, 1, 2]);
  assert.equal(row('cancelled').total, 1);
});

test('finYear', () => {
  assert.equal(m.finYear('2026-12-21'), '2026-27');
  assert.equal(m.finYear('2027-03-31'), '2026-27');
  assert.equal(m.finYear('2027-04-01'), '2027-28');
});

test('checkBid: retail mainboard limits, lot multiples, cut-off', () => {
  assert.equal(m.checkBid(main, { category: 'retail', qty: 45, cutoff: true }, upi).value.amount, 14760);
  assert.match(m.checkBid(main, { category: 'retail', qty: 50, cutoff: true }, upi).fields.qty, /multiples/);
  assert.match(m.checkBid(main, { category: 'retail', qty: 45 * 14, cutoff: true }, upi).fields.qty, /2,00,000/);
  assert.equal(m.checkBid(main, { category: 'retail', qty: 45 * 13, price: 312 }, upi).ok, true);
  assert.match(m.checkBid(main, { category: 'retail', qty: 45, price: 300 }, upi).fields.price, /band/);
  assert.match(m.checkBid(main, { category: 'hni', qty: 45 * 14, cutoff: true }, upi).fields.cutoff, /cut-off/);
});

test('checkBid: HNI starts above ₹2 lakh, UPI limit ₹5 lakh', () => {
  assert.equal(m.checkBid(main, { category: 'hni', qty: 45 * 14, price: 328 }, upi).ok, true);
  assert.match(m.checkBid(main, { category: 'hni', qty: 45 * 13, price: 328 }, upi).fields.qty, /HNI applications start at 14 lots/);
  const big = m.checkBid(main, { category: 'hni', qty: 45 * 40, price: 328 }, upi);
  assert.match(big.fields.payment, /5 lakh/);
  assert.equal(m.checkBid(main, { category: 'hni', qty: 45 * 400, price: 328 }, { upi: 'ab@ybl', hasBank: true }).value.payMode, 'asba');
  assert.match(m.checkBid(main, { category: 'employee', qty: 45 * 40, cutoff: true }, { hasBank: true }).fields.qty, /5,00,000/);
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
