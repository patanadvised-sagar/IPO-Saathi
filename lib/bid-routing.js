// Exchange-neutral bid outbox shared by the BSE iBBS and NSE eIPO senders.
//
// - Routing: the admin picks where NEW partner applications go (integration_settings 'routing',
//   config.exchange = 'BSE' | 'NSE' | ''). The choice is stamped on each application when it is placed
//   (lib/broker-ipo.js INSERT reads ROUTING_SQL), so changing the setting never moves existing ones.
//   Applications with exchange '' are never sent automatically.
// - Old applications saved with exchange '' can never be stamped later (migration 0007 trigger).
// - Claim: a sender takes its own applications atomically (FOR UPDATE SKIP LOCKED) and marks them
//   'sending'. Each claimed row says which action it needs: N (new), M (modify) or D (cancel), from
//   status + exch_ref. A sender ALWAYS ends a claim with finishBid() or markUnknown().
// - Unknown: a send that got no answer is 'unknown'. Such rows come back from claimBids() with
//   unknown = true, and the sender must ask the exchange whether the application exists before
//   sending again. A 'sending' claim older than 5 minutes (crash) becomes 'unknown' too.
// - The exchange of an application can't change once it has been sent (migration 0007 trigger).
import * as db from './db.js';
import { HttpError } from './http.js';

export const EXCHANGES = ['BSE', 'NSE'];
const STALE_MINUTES = 5;

/**
 * Exchange for a new application. Pure.
 *   ipoExch: ipos.exch ('NSE SME' → NSE only, 'BSE SME' → BSE only, anything else → the admin's choice)
 *   routing: 'BSE' | 'NSE' | ''      enabled: { BSE: bool, NSE: bool } (bidding switched on and set up)
 * Never falls back to the other exchange: if the target isn't enabled the answer is ''.
 */
export function routeFor(ipoExch, routing, enabled = {}) {
  const e = String(ipoExch || '').toUpperCase();
  const sme = /\bSME\b/.test(e);
  const hasN = /\bNSE\b|EMERGE/.test(e); const hasB = /\bBSE\b/.test(e);
  let target = routing;
  if (sme && hasN && !hasB) target = 'NSE';
  else if (sme && hasB && !hasN) target = 'BSE';
  if (!EXCHANGES.includes(target)) return '';
  return enabled[target] ? target : '';
}

/**
 * Bidding switched on per exchange, from integration_settings: row 'bse' / 'nse' with
 * config.enabled AND config.sendBids both true. → { BSE, NSE, routing }
 */
export async function routingState(q = db) {
  let rows = [];
  try { rows = (await q.query(`SELECT name, config FROM integration_settings WHERE name IN ('routing','bse','nse')`)).rows; } catch (err) {
    if (!(err && err.code === '42P01')) throw err;
  }
  const by = Object.fromEntries(rows.map((r) => [r.name, r.config || {}]));
  const on = (c) => Boolean(c && c.enabled === true && c.sendBids === true);
  const ex = by.routing?.exchange;
  return { routing: EXCHANGES.includes(ex) ? ex : '', BSE: on(by.bse), NSE: on(by.nse) };
}

/** Exchange to stamp on a new application for this IPO (call inside the INSERT's transaction). */
export async function exchangeForNewBid(q, ipoExch) {
  const st = await routingState(q);
  return routeFor(ipoExch, st.routing, st);
}

/** Pending action for a bid row, or null. Pure. */
export function pendingAction(b) {
  const ref = String(b.exch_ref || '');
  if (b.status === 'queued' && !ref) return 'N';
  if (b.status === 'submitted' && ref) return 'M';
  if (b.status === 'cancel_requested' && ref) return 'D';
  return null;
}

export async function getRouting() {
  try {
    const r = await db.query(`SELECT config, updated_at, updated_by FROM integration_settings WHERE name = 'routing'`);
    const row = r.rows[0];
    const ex = row?.config?.exchange;
    return { exchange: EXCHANGES.includes(ex) ? ex : '', updatedAt: row?.updated_at || null, updatedBy: row?.updated_by || '' };
  } catch (err) {
    if (err && err.code === '42P01') return { exchange: '', updatedAt: null, updatedBy: '' };
    throw err;
  }
}

/** PUT <crm>/api/integrations/routing { exchange: 'BSE' | 'NSE' | '' } */
export async function setRouting(body, actor) {
  const ex = String(body?.exchange ?? '').trim().toUpperCase();
  if (ex && !EXCHANGES.includes(ex)) throw new HttpError(400, 'Pick BSE, NSE or none.', { exchange: 'Pick BSE, NSE or none.' });
  await db.query(
    `INSERT INTO integration_settings (name, config, updated_at, updated_by) VALUES ('routing', $1, now(), $2)
     ON CONFLICT (name) DO UPDATE SET config = EXCLUDED.config, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [{ exchange: ex }, String(actor || '').slice(0, 120)],
  );
  await db.query('INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)', [String(actor || 'admin').slice(0, 120), 'integration_update', 'routing', `new applications go to ${ex || 'no exchange'}`]);
  return getRouting();
}

/**
 * Claims up to `limit` UPI applications of one exchange that need sending, atomically.
 * opts: today (yyyy-mm-dd, IST) — only IPOs open that day; ipoIds — only these IPOs;
 * unknownOnly — only 'unknown' rows, at any date (to resolve them with the exchange).
 * → rows with { ...broker_bids, client_name, pan_enc, details, price_high, action, unknown }.
 */
export async function claimBids(exchange, { today = null, limit = 50, ipoIds = null, unknownOnly = false } = {}) {
  if (!EXCHANGES.includes(exchange)) throw new Error(`unknown exchange ${exchange}`);
  return db.tx(async (q) => {
    await q.query(
      `UPDATE broker_bids SET exch_state = 'unknown' WHERE exchange = $1 AND exch_state = 'sending' AND exch_claimed_at < now() - interval '${STALE_MINUTES} minutes'`,
      [exchange],
    );
    const cond = [`b.exchange = $1`, `b.pay_mode = 'upi'`,
      `((b.status = 'queued' AND b.exch_ref = '') OR (b.status IN ('submitted','cancel_requested') AND b.exch_ref <> '') OR b.exch_state = 'unknown')`];
    const params = [exchange, limit];
    if (unknownOnly) cond.push(`b.exch_state = 'unknown'`);
    else {
      cond.push(`b.exch_state IN ('', 'unknown')`);
      if (today) { params.push(today); cond.push(`i.open_date <= $${params.length} AND i.close_date >= $${params.length}`); }
    }
    if (Array.isArray(ipoIds)) { params.push(ipoIds.map(String)); cond.push(`b.ipo_id = ANY($${params.length}::text[])`); }
    const r = await q.query(
      `WITH c AS (
         SELECT b.id, b.exch_state AS prev_state FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id
          WHERE ${cond.join(' AND ')}
          ORDER BY b.updated_at LIMIT $2 FOR UPDATE OF b SKIP LOCKED)
       UPDATE broker_bids b SET exch_state = 'sending', exch_claimed_at = now() FROM c WHERE b.id = c.id
       RETURNING b.*, c.prev_state`,
      params,
    );
    if (!r.rows.length) return [];
    const extra = await q.query(
      `SELECT b.id, cl.name AS client_name, cl.pan_enc, i.details, i.price_high
         FROM broker_bids b JOIN broker_clients cl ON cl.id = b.client_id JOIN ipos i ON i.id = b.ipo_id WHERE b.id = ANY($1::uuid[])`,
      [r.rows.map((x) => x.id)],
    );
    const byId = new Map(extra.rows.map((x) => [x.id, x]));
    return r.rows.map((x) => ({ ...x, ...byId.get(x.id), action: pendingAction(x), unknown: x.prev_state === 'unknown' }));
  });
}

/** Columns finishBid may set (patch key → column). */
const FINISH_COLS = {
  status: 'status', subStatus: 'sub_status', exchRef: 'exch_ref', msg: 'exch_msg', category: 'category', qty: 'qty', price: 'price',
  cutoff: 'cutoff', amount: 'amount', upi: 'upi', dpType: 'dp_type', dpId: 'dp_id', dpClientId: 'dp_client_id',
};

/**
 * Ends a claim. patch: any of FINISH_COLS keys (undefined / null = keep), plus history: one entry
 * ({ action, by, ... }). An empty patch only releases the claim. After a rejected modify, pass the
 * old values back (qty, price, cutoff, category, amount …) so the row matches the exchange again.
 */
export async function finishBid(id, patch = {}) {
  const sets = [`exch_state = ''`, `exch_claimed_at = NULL`];
  const params = [id];
  for (const [k, col] of Object.entries(FINISH_COLS)) {
    if (patch[k] === undefined || patch[k] === null) continue;
    params.push(k === 'msg' ? String(patch[k]).slice(0, 300) : patch[k]);
    sets.push(`${col} = $${params.length}`);
  }
  if (patch.history) {
    params.push(JSON.stringify([{ at: new Date().toISOString(), ...patch.history }]));
    sets.push(`history = history || $${params.length}::jsonb`);
  }
  if (params.length > 1) sets.push('updated_at = now()');
  await db.query(`UPDATE broker_bids SET ${sets.join(', ')} WHERE id = $1`, params);
}

/** Marks that a status poll was done for these applications. */
export async function markChecked(ids) {
  if (ids.length) await db.query('UPDATE broker_bids SET exch_checked_at = now() WHERE id = ANY($1::uuid[])', [ids]);
}

/** Ends a claim without a change: the exchange was not reached at all (safe to send again). */
export async function releaseBid(id, msg) {
  await db.query(`UPDATE broker_bids SET exch_state = '', exch_claimed_at = NULL, exch_msg = COALESCE($2, exch_msg) WHERE id = $1`, [id, msg ? String(msg).slice(0, 300) : null]);
}

/** Ends a claim as unknown: the request may have reached the exchange; check before resending. */
export async function markUnknown(id, msg, by, extra = {}) {
  const h = JSON.stringify([{ at: new Date().toISOString(), action: 'no_answer', by, ...extra }]);
  await db.query(`UPDATE broker_bids SET exch_state = 'unknown', exch_claimed_at = NULL, exch_msg = $2, history = CASE WHEN exch_state = 'unknown' THEN history ELSE history || $3::jsonb END WHERE id = $1`, [id, String(msg || '').slice(0, 300), h]);
}
