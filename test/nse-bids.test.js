import test from 'node:test';
import assert from 'node:assert/strict';
import { windowOpen, nseCategory, buildPayload, readReply, liveBid, statusFromTx, processBid, biddingProblem, runUatBidTest } from '../lib/nse-bids.js';
import { validateNseInput } from '../lib/integrations.js';
import { mockNse } from './helpers/mock-nse.js';

const row = {
  symbol: 'DEMOIPO', issueType: 'EQUITY', lotSize: 10, minBidQuantity: 10, maxPrice: 100, cutoffPrice: 100,
  biddingStartDate: '28-12-2026', biddingEndDate: '30-12-2026', dailyStartTime: '10:00:00', dailyEndTime: '17:00:00',
  categoryDetails: [{ code: 'RETAIL', startTime: '10:00:00', endTime: '17:00:00' }, { code: 'NIB', startTime: '10:00:00', endTime: '16:00:00' }],
  subCategorySettings: [{ caCode: 'RETAIL', subCatCode: 'IND' }, { caCode: 'NIB', subCatCode: 'CO' }],
};
const ist = (d, t) => new Date(`${d}T${t}+05:30`);
const noon = ist('2026-12-28', '12:00:00');
const mk = (o = {}) => ({
  id: '1', app_no: 'IS261228000001', action: 'N', unknown: false, category: 'retail', qty: 20, price: 100, cutoff: true, amount: 2000, pay_mode: 'upi', upi: 'demo@upi',
  dp_type: 'NSDL', dp_id: 'IN301234', dp_client_id: '12345678', exch_ref: '', status: 'queued', history: [], client_name: 'DEMO CLIENT', tax_status: 'IND', ...o,
});
const run = (nse, bid, o = {}) => processBid(nse.session(), bid, { symbol: 'DEMOIPO', row, pan: 'AAAPT1234A', at: noon, ...o });

test('bidding window follows the category times in IST', () => {
  assert.equal(windowOpen(row, 'retail', ist('2026-12-28', '09:59:59')), false);
  assert.equal(windowOpen(row, 'retail', ist('2026-12-28', '16:30:00')), true);
  assert.equal(windowOpen(row, 'hni', ist('2026-12-28', '16:30:00')), false);
  assert.equal(windowOpen(row, 'retail', ist('2026-12-31', '12:00:00')), false);
  const sme = { ...row, categoryDetails: [{ code: 'INDIV', startTime: '10:00:00', endTime: '17:00:00', lastDayEndTime: '16:00:00' }] };
  assert.equal(windowOpen(sme, 'retail', ist('2026-12-30', '16:30:00')), false);
  assert.equal(windowOpen(sme, 'retail', ist('2026-12-29', '16:30:00')), true);
});

test('NSE category codes', () => {
  assert.equal(nseCategory(mk({ category: 'hni' }), row).code, 'IND');
  assert.equal(nseCategory(mk({ category: 'employee' }), row).code, 'EMP');
  assert.equal(nseCategory(mk({ tax_status: 'CORP', category: 'hni' }), row).code, 'CO');
  assert.ok(nseCategory(mk({ tax_status: 'TRUST' }), row).error);
});

test('payload follows the document (types, cut-off without price, CDSL id)', () => {
  const p = buildPayload('new', mk(), { symbol: 'DEMOIPO', category: 'IND', row, pan: 'AAAPT1234A' });
  assert.equal(p.clientBenId, 12345678);
  assert.equal(p.upiFlag, 'Y');
  assert.ok(p.applicationNumber.length <= 16);
  assert.deepEqual(p.bids, [{ activityType: 'new', quantity: 20, atCutOff: true, amount: 2000, remark: 'IS261228000001' }]);
  const c = buildPayload('new', mk({ dp_type: 'CDSL', dp_id: '12081600', dp_client_id: '00000001', cutoff: false, price: 95 }), { symbol: 'X', category: 'IND', row, pan: '' });
  assert.equal(c.clientBenId, 1208160000000001);
  assert.equal(c.dpId, null);
  assert.equal(c.bids[0].price, 95);
  assert.equal(c.bids[0].amount, 1900);
});

test('replies are sorted into ok, rejected, hold and unknown', () => {
  const line = (o) => ({ status: 'failed', reasonCode: 501, reason: 'Bid level error', bids: [{ status: 'failed', ...o }] });
  assert.deepEqual(readReply(line({ reasonCode: 206, reason: 'Bid quantity should be multiple of market lot' })), { kind: 'rejected', ref: '', code: 206, reason: 'Bid quantity should be multiple of market lot' });
  assert.equal(readReply(line({ reasonCode: 7, reason: 'Market is not open' })).kind, 'hold');
  assert.equal(readReply(line({ reasonCode: 9999, reason: 'System error' })).kind, 'unknown');
  assert.equal(readReply({ status: 'failed', reason: 'API limit reached for API' }).kind, 'hold');
  assert.equal(readReply({}).kind, 'unknown');
  assert.equal(readReply({ status: 'success', bids: [] }).kind, 'unknown');
});

test('status text', () => {
  assert.equal(statusFromTx({ dpVerStatusFlag: 'F', dpVerReason: 'PAN mismatch', upiPaymentStatusFlag: 100 }).subStatus, 'pan_dp_mismatch');
  assert.equal(statusFromTx({ upiPaymentStatusFlag: 100 }).subStatus, 'mandate_accepted');
  assert.equal(statusFromTx({ upiPaymentStatusFlag: 0 }).subStatus, 'mandate_pending');
  assert.equal(statusFromTx({ upiPaymentStatusFlag: 31 }).subStatus, 'mandate_declined');
  assert.equal(statusFromTx({}).subStatus, 'not_received');
  assert.equal(liveBid({ bids: [{ activityType: 'new', bidReferenceNumber: 1, status: 'success' }, { activityType: 'cancel', bidReferenceNumber: 1, status: 'success' }] }), null);
});

test('place, modify and cancel', async () => {
  const nse = mockNse();
  const n = await run(nse, mk());
  assert.equal(n.patch.status, 'accepted');
  const ref = n.patch.exchRef;
  assert.match(ref, /^\d{16}$/);
  const m = await run(nse, mk({ action: 'M', status: 'submitted', exch_ref: ref, qty: 40, cutoff: false, price: 98 }));
  assert.equal(m.patch.status, 'accepted');
  assert.equal(nse.live('IS261228000001').quantity, 40);
  const d = await run(nse, mk({ action: 'D', status: 'cancel_requested', exch_ref: ref }));
  assert.equal(d.patch.status, 'cancelled');
  assert.equal(nse.live('IS261228000001'), null);
});

test('a lost reply never places the bid twice', async () => {
  const nse = mockNse();
  nse.loseNextReply = true;
  const a = await run(nse, mk());
  assert.ok(a.unknown && !a.patch);
  assert.equal(nse.adds, 1);
  const b = await run(nse, mk({ unknown: true }));
  assert.equal(b.patch.status, 'accepted');
  assert.equal(nse.adds, 1);
});

test('an unknown bid NSE never got is sent once', async () => {
  const nse = mockNse();
  const r = await run(nse, mk({ unknown: true }));
  assert.equal(r.patch.status, 'accepted');
  assert.equal(nse.adds, 1);
});

test('a refused change puts the real bid back', async () => {
  const nse = mockNse();
  const ref = (await run(nse, mk())).patch.exchRef;
  nse.refuse = { reasonCode: 30, reason: 'Downward modification of quantity not allowed for issue DEMOIPO' };
  const r = await run(nse, mk({ action: 'M', status: 'submitted', exch_ref: ref, qty: 10, category: 'employee', history: [{ action: 'modified', from: { category: 'retail' } }] }));
  assert.equal(r.patch.status, 'accepted');
  assert.equal(r.patch.qty, 20);
  assert.equal(r.patch.category, 'retail');
  assert.match(r.patch.msg, /Downward modification.*earlier bid still stands/);
});

test('a cancel that missed the close shows the bid as still live', async () => {
  const nse = mockNse();
  const ref = (await run(nse, mk())).patch.exchRef;
  const r = await run(nse, mk({ action: 'D', status: 'cancel_requested', exch_ref: ref }), { closed: true, at: ist('2026-12-31', '12:00:00') });
  assert.equal(r.patch.status, 'accepted');
  assert.match(r.patch.msg, /not sent to NSE before bidding closed/);
});

test('NSE rejection reaches the partner; closed hours only wait', async () => {
  const nse = mockNse();
  nse.refuse = { reasonCode: 206, reason: 'Bid quantity should be multiple of market lot' };
  const r = await run(nse, mk());
  assert.equal(r.patch.status, 'rejected');
  assert.match(r.patch.msg, /market lot \(NSE code 206\)/);
  const w = await run(mockNse(), mk(), { at: ist('2026-12-28', '18:00:00') });
  assert.equal(w.patch.status, undefined);
});

test('bidding switch: off by default, never real bids to UAT', () => {
  const v = validateNseInput({ enabled: true, member: '10001', loginId: 'DEMO1' });
  assert.equal(v.config.sendBids, false);
  assert.ok(validateNseInput({ sendBids: true, enabled: false }).fields.sendBids);
  assert.ok(validateNseInput({ sendBids: true, enabled: true, environment: 'uat', member: '1', loginId: 'a' }).fields.sendBids);
  const c = { enabled: true, sendBids: true, member: '1', loginId: 'a', password: 'x', environment: 'production' };
  assert.equal(biddingProblem(c, { NODE_ENV: 'production' }), null);
  assert.equal(biddingProblem({ ...c, sendBids: false }), 'off');
  assert.ok(biddingProblem({ ...c, environment: 'uat' }, { NODE_ENV: 'production' }));
});

test('UAT test bid runs every step on the UAT address only', async () => {
  const nse = mockNse({ master: [row] });
  const r = await runUatBidTest({ uatMember: 'T1', uatLoginId: 'T', uatPassword: 'x' }, { fetchImpl: nse.fetch, at: noon });
  assert.equal(r.ok, true, JSON.stringify(r.steps));
  assert.equal(r.steps.length, 6);
  assert.ok(nse.urls.every((u) => u.startsWith('https://uat-ipo.nseindia.com/eipo/v1/')));
});
