// End to end against a real PostgreSQL and a simulated NSE. Runs only with TEST_DATABASE_URL set to
// an EMPTY throwaway database: it applies the migrations and writes demo rows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mockNse } from './helpers/mock-nse.js';

const URL_ = process.env.TEST_DATABASE_URL;
test('partner application → NSE → status, on a real database', { skip: !URL_ && 'TEST_DATABASE_URL not set' }, async (t) => {
  process.env.DATABASE_URL = URL_;
  process.env.PAN_ENC_KEY ||= Buffer.alloc(32, 7).toString('base64');
  const db = await import('../lib/db.js');
  const { migrate } = await import('../lib/migrate.js');
  const { placeBids, modifyBid, cancelBid } = await import('../lib/broker-ipo.js');
  const { saveNse } = await import('../lib/integrations.js');
  const { setRouting } = await import('../lib/bid-routing.js');
  const { nseBidTick, resetMasterCache } = await import('../lib/nse-bids.js');
  const { todayIST, addDays } = await import('../lib/dates.js');
  t.after(() => db.closePool());
  await migrate(db.getPool());

  const today = todayIST(); const dmy = (d) => d.split('-').reverse().join('-');
  const noon = new Date(`${today}T12:00:00+05:30`);
  const broker = '00000000-0000-4000-8000-000000000001';
  await db.query("INSERT INTO brokers (id, code, name, firm, phone) VALUES ($1,'DEMO01','Demo','Demo Broking (test)','9000000001')", [broker]);
  const ipo = (id, exch, sym, type = 'Mainboard') => db.query(
    `INSERT INTO ipos (id, slug, name, type, exch, price_low, price_high, lot, open_date, close_date, allot_date, list_date, details)
     VALUES ($1,$1,$1,$2,$3,90,100,10,$4,$5,$6,$7,$8)`, [id, type, exch, today, addDays(today, 2), addDays(today, 3), addDays(today, 5), { nseSymbol: sym }]);
  await ipo('main', 'NSE · BSE', 'DEMOIPO');
  await ipo('bsesme', 'BSE SME', 'DEMOSME', 'SME');
  const master = [{ symbol: 'DEMOIPO', issueType: 'EQUITY', lotSize: 10, maxPrice: 100, cutoffPrice: 100, biddingStartDate: dmy(today), biddingEndDate: dmy(addDays(today, 2)), dailyStartTime: '10:00:00', dailyEndTime: '17:00:00' }];
  const nse = mockNse({ master });
  const tick = (at = noon) => nseBidTick(process.env, { fetchImpl: nse.fetch, at });
  const client = (n) => ({ name: `DEMO CLIENT ${n}`, pan: `AAAP${'ABCDEFGHIJ'[n]}123${n}A`, demats: [{ dpType: 'NSDL', dpId: 'IN301234', clientId: `1234567${n}` }], upis: [{ upi: `demo${n}@upi` }] });
  const place = async (n, ipoId = 'main', qty = 20) => { const r = await placeBids(broker, { ipoId, client: client(n), bid: { category: 'retail', qty, cutoff: true } }); assert.equal(r.placed, 1, JSON.stringify(r.results)); return r.results[0].bid.id; };
  const get = (id) => db.one('SELECT * FROM broker_bids WHERE id = $1', [id]);

  // saved before bidding was switched on: never sent, and can't be routed later
  const old = await place(0);
  await saveNse({ enabled: true, sendBids: true, member: '10001', loginId: 'DEMO1', password: 'x' }, 'test');
  await setRouting({ exchange: 'NSE' }, 'test');
  assert.equal((await get(old)).exchange, '');
  await assert.rejects(db.query("UPDATE broker_bids SET exchange = 'NSE' WHERE id = $1", [old]));

  const a = await place(1); const b = await place(2);
  const sme = await place(3, 'bsesme');
  assert.equal((await get(sme)).exchange, '', 'a BSE SME issue never goes to NSE');

  // before 10:00 nothing goes out
  await tick(new Date(`${today}T09:30:00+05:30`));
  assert.equal(nse.adds, 0);

  // first reply is lost: that one becomes unknown, is locked for the partner, and is resolved without a second send
  nse.loseNextReply = true;
  await tick();
  const states = [await get(a), await get(b)];
  const lost = states.find((x) => x.exch_state === 'unknown');
  assert.ok(lost);
  await assert.rejects(cancelBid(broker, lost.id), /being sent/);
  await tick();
  for (const id of [a, b]) { const r = await get(id); assert.equal(r.status, 'accepted'); assert.equal(r.exch_state, ''); assert.match(r.exch_ref, /^\d{16}$/); }
  assert.equal(nse.adds, 2);
  assert.equal((await get(old)).status, 'queued');

  // mandate approved at NSE shows up on the next poll
  const appB = nse.apps.get((await get(b)).app_no); appB.upiPaymentStatusFlag = 100; appB.dpVerStatusFlag = 'S';
  await db.query('UPDATE broker_bids SET exch_checked_at = NULL');
  await tick();
  assert.equal((await get(b)).sub_status, 'mandate_accepted');

  // refused change restores the real bid, then an accepted change and a cancel
  nse.refuse = { reasonCode: 27, reason: 'Modification of quantity not allowed for issue DEMOIPO' };
  await modifyBid(broker, a, { qty: 40, cutoff: true });
  await tick();
  let r = await get(a);
  assert.deepEqual([r.status, r.qty, Number(r.amount)], ['accepted', 20, 2000]);
  assert.match(r.exch_msg, /27/);
  nse.refuse = null;
  await modifyBid(broker, a, { qty: 40, price: 95, cutoff: false });
  await tick();
  r = await get(a);
  assert.deepEqual([r.status, r.qty, nse.live(r.app_no).quantity, nse.live(r.app_no).price], ['accepted', 40, 40, 95]);
  await cancelBid(broker, a);
  assert.equal((await get(a)).status, 'cancel_requested');
  await tick();
  assert.equal((await get(a)).status, 'cancelled');
  assert.equal(nse.live(r.app_no), null);

  // not sent before the close: told plainly
  const late = await place(4);
  await tick(new Date(`${addDays(today, 3)}T12:00:00+05:30`));
  assert.equal((await get(late)).status, 'rejected');
  assert.match((await get(late)).exch_msg, /before bidding closed/);

  // switched off: nothing is sent
  const off = await place(5);
  await saveNse({ sendBids: false }, 'test'); resetMasterCache();
  const before = nse.adds; await tick();
  assert.equal(nse.adds, before);
  assert.equal((await get(off)).status, 'queued');
});
