// NSE eIPO bidding: sends partner applications (broker_bids) to NSE through the member Web API
// ("Protocol for WEB API" v1.20.7, POST /v1/transactions/add and /v1/transactions/fetch) and keeps
// NSE's reply, DP verification and UPI mandate status on each application.
//
// Safety rules
//   - Only rows stamped exchange 'NSE' are read (lib/bid-routing.js). Nothing here can move a row
//     to another exchange, and rows saved before exchange bidding existed are never picked up.
//   - A row is claimed (exch_state 'sending', committed) before NSE is called. When the outcome is not
//     certain (timeout, 5xx, NSE system error) it becomes 'unknown', and NSE is asked for the
//     application by its number before anything is sent again. No blind resends.
//   - Modify and cancel read the application from NSE first: that gives the timestamp and bid
//     reference NSE wants back, and shows when the change has already been made. A change or cancel
//     that could not be sent before bidding closed is undone here, so the partner sees the real bid.
//   - UPI applications only. For bank ASBA a member must send NSE's bank and location codes, which
//     the app does not hold; those applications stay queued for the printed form.
import * as db from './db.js';
import * as panCrypto from './crypto-pan.js';
import * as routing from './bid-routing.js';
import { log } from './log.js';
import { addDays } from './dates.js';
import { nseSession, nseDate, baseUrlFor, NSE_BASE_URLS } from './nse.js';
import { loadNseConfig } from './integrations.js';

export const EXCHANGE = 'NSE';
const SEND_LIMIT = 200;         // applications per tick (NSE allows far more; keeps a tick short)
const POLL_LIMIT = 200;
const MASTER_TTL_MS = 30 * 60000;
const str = (v) => String(v ?? '').trim();

// ---------------------------------------------------------------------------------------------
// Pure: time window, category, payload
// ---------------------------------------------------------------------------------------------
/** Date → { date: 'yyyy-mm-dd', time: 'HH:MM:SS' } in IST. Pure. */
export function istParts(at = new Date()) {
  const s = new Date(at.getTime() + 330 * 60000).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 19) };
}

/** NSE's category group for one of our categories, as listed in the master's categoryDetails. Pure. */
const groupsFor = (category) => (category === 'hni' ? ['NIB', 'NII'] : category === 'employee' ? ['EMP', 'EMPLOYEE'] : ['RETAIL', 'INDIV']);

/** Is NSE taking bids for this master row (and category, when given) at this moment? Pure. */
export function windowOpen(row, category = null, at = new Date()) {
  const { date, time } = istParts(at);
  const from = nseDate(row?.biddingStartDate), to = nseDate(row?.biddingEndDate);
  if (!from || !to || date < from || date > to) return false;
  let start = str(row.dailyStartTime) || '10:00:00', end = str(row.dailyEndTime) || '17:00:00';
  const c = category && (Array.isArray(row.categoryDetails) ? row.categoryDetails : []).find((x) => groupsFor(category).includes(str(x?.code).toUpperCase()));
  if (c) {
    start = str(c.startTime) || start;
    end = (date === to && str(c.lastDayEndTime)) || str(c.endTime) || end;
  }
  return time >= start && time < end;
}

/**
 * NSE sub-category code for an application. NSE uses IND for individuals in both the retail and the
 * non-institutional (HNI) book, the bid amount decides which; EMP for employees, CO for companies.
 * → { code } or { error }. Pure.
 */
export function nseCategory(bid, row) {
  if (bid.category === 'employee') return { code: 'EMP' };
  const listed = new Set((Array.isArray(row?.subCategorySettings) ? row.subCategorySettings : []).map((x) => str(x?.subCatCode).toUpperCase()));
  const tax = str(bid.tax_status).toUpperCase() || 'IND';
  if (tax === 'IND') return { code: 'IND' };
  if (tax === 'CORP') return { code: 'CO' };
  if (listed.has(tax)) return { code: tax };
  if (tax === 'HUF') return { code: 'IND' };
  return { error: `NSE does not list a category for this client's status (${tax}) in this IPO.` };
}

const capPrice = (bid, row) => Number(row?.cutoffPrice || row?.maxPrice) || Number(bid.price);
const round2 = (n) => Math.round(Number(n) * 100) / 100;

/**
 * Request for POST /v1/transactions/add. Pure.
 *   action: 'new' | 'modify' | 'cancel'; bid: broker_bids row + client_name, pan, tax_status;
 *   current: the application as NSE holds it (needed for modify and cancel).
 */
export function buildPayload(action, bid, { symbol, category, row, pan, current = null }) {
  const live = current && liveBid(current);
  const cutoff = Boolean(bid.cutoff);
  const price = cutoff ? capPrice(bid, row) : Number(bid.price);
  const line = { activityType: action, quantity: Number(bid.qty), atCutOff: cutoff };
  if (action === 'cancel' && live) { line.quantity = Number(live.quantity); line.atCutOff = Boolean(live.atCutOff); }
  if (action !== 'new') line.bidReferenceNumber = Number(live ? live.bidReferenceNumber : bid.exch_ref);
  if (action === 'cancel' && live) {
    if (!line.atCutOff) line.price = round2(live.price);
    if (Number(live.amount) > 0) line.amount = round2(live.amount);
  } else {
    if (!cutoff) line.price = round2(price);
    line.amount = round2(Number(bid.qty) * price);
  }
  line.remark = str(bid.app_no).slice(0, 30);
  const cdsl = bid.dp_type === 'CDSL';
  const out = {
    symbol,
    applicationNumber: bid.app_no,
    category,
    clientName: str(bid.client_name).slice(0, 50),
    depository: bid.dp_type,
    dpId: cdsl ? null : bid.dp_id,
    clientBenId: Number(cdsl ? `${bid.dp_id}${bid.dp_client_id}` : bid.dp_client_id),
    nonASBA: false,
    pan,
    allotmentMode: 'demat',
    upiFlag: 'Y',
    upi: bid.upi,
    bankCode: null,
    locationCode: null,
    bids: [line],
  };
  if (action === 'cancel' && current) {
    // cancel the application exactly as NSE holds it, whatever was edited here since
    for (const k of ['category', 'depository', 'dpId', 'clientBenId', 'upi', 'clientName']) if (current[k] !== undefined && current[k] !== null) out[k] = current[k];
  }
  if (action !== 'new' && current?.timestamp) out.timestamp = current.timestamp;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Pure: reading NSE's answers
// ---------------------------------------------------------------------------------------------
/** The bid that is in force on an application, or null (none, failed or cancelled). Pure. */
export function liveBid(tx) {
  const bids = (Array.isArray(tx?.bids) ? tx.bids : []).filter((b) => b && b.bidReferenceNumber && str(b.status || 'success').toLowerCase() === 'success');
  const last = new Map();
  for (const b of bids) last.set(String(b.bidReferenceNumber), b);
  const live = [...last.values()].filter((b) => str(b.activityType).toLowerCase() !== 'cancel');
  return live[live.length - 1] || null;
}

// The outcome is not known: ask NSE for the application before doing anything else.
const UNSURE_CODES = new Set([1504, 9998, 9999]);
// Nothing wrong with the application: NSE isn't taking bids now, or our access needs attention. Keep it and try later.
const HOLD_CODES = new Set([3, 4, 5, 6, 7, 20]);

/** NSE's reply to transactions/add → { kind: 'ok' | 'rejected' | 'hold' | 'unknown', ref, code, reason }. Pure. */
export function readReply(res) {
  const line = Array.isArray(res?.bids) ? res.bids[0] : null;
  const ok = (x) => str(x?.status).toLowerCase() === 'success';
  const ref = line?.bidReferenceNumber ? String(line.bidReferenceNumber) : '';
  if (ok(res) && line && ok(line)) return { kind: 'ok', ref, code: null, reason: '' };
  // 501 "Bid level error" only points at the bid line, which has the real reason
  const src = line && !ok(line) && (line.reason || line.reasonCode) ? line : res;
  const code = Number(src?.reasonCode) || null;
  const reason = str(src?.reason || res?.reason || res?.message).slice(0, 250);
  if (/API limit reached/i.test(reason) || HOLD_CODES.has(code)) return { kind: 'hold', ref: '', code, reason };
  if (UNSURE_CODES.has(code) || !str(res?.status) || (ok(res) && !line)) return { kind: 'unknown', ref: '', code, reason: reason || 'NSE sent an incomplete reply' };
  return { kind: 'rejected', ref: '', code, reason: reason || 'NSE gave no reason' };
}
const reasonText = (r) => `${r.reason}${r.code ? ` (NSE code ${r.code})` : ''}`;

const UPI_TEXT = {
  0: ['mandate_pending', 'UPI mandate request sent'], 1: ['mandate_rejected', 'UPI mandate request failed'],
  10: ['mandate_pending', 'UPI mandate sent, waiting for the client to approve'], 11: ['mandate_rejected', 'UPI ID is not valid'],
  12: ['mandate_rejected', 'Rejected by the sponsor bank'], 13: ['mandate_rejected', "The client's bank does not support IPO mandates"],
  21: ['mandate_rejected', "Rejected by the client's bank"], 22: ['mandate_rejected', "The client's bank had a technical problem"],
  31: ['mandate_declined', 'The client declined the UPI mandate'], 100: ['mandate_accepted', 'UPI mandate approved, amount blocked'],
  110: ['', 'Blocked amount released'],
};
/** DP and UPI status of an application at NSE → { subStatus, message }. Pure. */
export function statusFromTx(tx) {
  if (str(tx?.dpVerStatusFlag).toUpperCase() === 'F') {
    return { subStatus: 'pan_dp_mismatch', message: `PAN / demat check failed${str(tx.dpVerReason) ? `: ${str(tx.dpVerReason).slice(0, 200)}` : ''}` };
  }
  const f = tx?.upiPaymentStatusFlag;
  const m = f === undefined || f === null || f === '' ? null : UPI_TEXT[Number(f)];
  return m ? { subStatus: m[0], message: m[1] } : { subStatus: 'not_received', message: 'Accepted by NSE' };
}

/** Our columns as NSE holds the bid, to undo a change that NSE refused. Pure. */
export function columnsFromTx(tx, bid, row) {
  const live = liveBid(tx);
  if (!live) return {};
  const cutoff = Boolean(live.atCutOff);
  const price = cutoff ? Math.round(capPrice(bid, row)) : Math.round(Number(live.price));
  const out = { qty: Number(live.quantity), price, cutoff, amount: Number(live.quantity) * price };
  if (str(tx.upi)) out.upi = str(tx.upi);
  const ben = str(tx.clientBenId);
  if (tx.depository === 'NSDL' && str(tx.dpId) && ben) Object.assign(out, { dpType: 'NSDL', dpId: str(tx.dpId), dpClientId: ben.padStart(8, '0') });
  if (tx.depository === 'CDSL' && ben.length === 16) Object.assign(out, { dpType: 'CDSL', dpId: ben.slice(0, 8), dpClientId: ben.slice(8) });
  const lastEdit = [...(bid.history || [])].reverse().find((h) => h.action === 'modified');
  if (lastEdit?.from?.category) out.category = lastEdit.from.category;
  return out;
}

/** Does NSE already hold the bid the way we want it? Pure. */
export function sameBid(tx, bid) {
  const l = liveBid(tx);
  if (!l) return false;
  const ben = Number(bid.dp_type === 'CDSL' ? `${bid.dp_id}${bid.dp_client_id}` : bid.dp_client_id);
  return Number(l.quantity) === Number(bid.qty) && Boolean(l.atCutOff) === Boolean(bid.cutoff) && (bid.cutoff || Number(l.price) === Number(bid.price))
    && str(tx.upi).toLowerCase() === str(bid.upi).toLowerCase() && Number(tx.clientBenId) === ben;
}

// ---------------------------------------------------------------------------------------------
// One application
// ---------------------------------------------------------------------------------------------
const event = (action, extra = {}) => ({ at: new Date().toISOString(), action, by: 'system:nse', source: EXCHANGE, ...extra });

function accepted(ref, tx, action) {
  const s = tx ? statusFromTx(tx) : { subStatus: 'not_received', message: 'Accepted by NSE' };
  return { status: 'accepted', exchRef: ref, subStatus: s.subStatus, msg: s.message, history: event(action, { ref }) };
}

/**
 * Sends one claimed application. bid.action: 'N' | 'M' | 'D'; bid.unknown: an earlier attempt may
 * have reached NSE. → { patch } to save and release, or { unknown: reason } to keep it for a lookup.
 */
export async function processBid(session, bid, { symbol, row, pan, closed = false, at = new Date() }) {
  const { action } = bid;
  let current = null;
  try {
    if (action !== 'N' || bid.unknown) current = await session.fetchTransaction(symbol, bid.app_no);
  } catch (err) {
    if (bid.unknown) return { unknown: err.message, error: err };
    return { patch: { msg: `Waiting to send: ${str(err.message).slice(0, 200)}` }, error: err };
  }
  const live = current && liveBid(current);

  if (action === 'N' && live) return { patch: accepted(String(live.bidReferenceNumber), current, 'nse_accepted') };
  if (action === 'D' && !live) return { patch: { status: 'cancelled', subStatus: '', msg: 'Cancelled at NSE', history: event('nse_cancelled') } };
  if (action === 'M' && !live) return { patch: { status: 'cancelled', subStatus: '', msg: 'NSE no longer has this bid, so it could not be changed', history: event('nse_not_found') } };
  if (action === 'M' && sameBid(current, bid)) return { patch: accepted(String(live.bidReferenceNumber), current, 'nse_modified') };

  // Put the row back to the bid NSE holds, with the reason
  const stands = (why, name, extra) => ({
    patch: {
      ...columnsFromTx(current, bid, row),
      status: 'accepted', exchRef: String(live.bidReferenceNumber), subStatus: statusFromTx(current).subStatus,
      msg: `${action === 'M' ? 'Change' : 'Cancellation'} ${why}. The earlier bid still stands.`,
      history: event(name, extra),
    },
  });
  if (action !== 'N' && closed) return stands('not sent to NSE before bidding closed', 'nse_not_sent', { reason: 'bidding closed' });

  const cat = nseCategory(bid, row);
  if (action === 'N' && cat.error) return { patch: { status: 'rejected', msg: `Not sent to NSE: ${cat.error}`, history: event('nse_not_sent', { reason: cat.error }) } };
  if (action === 'N' && !pan) return { patch: { msg: "Not sent yet: the client's PAN could not be read" } };
  if (!row || !windowOpen(row, bid.category, at)) return { patch: { msg: 'Waiting for NSE bidding hours' } };

  const verb = { N: 'new', M: 'modify', D: 'cancel' }[action];
  let res;
  try {
    res = await session.addTransaction(buildPayload(verb, bid, { symbol, category: cat.code || str(current?.category), row, pan, current }));
  } catch (err) {
    // 4xx: NSE refused the request itself, so nothing was entered. Anything else may have gone through.
    if (err.status >= 400 && err.status < 500) return { patch: { msg: `Not accepted yet: ${str(err.message).slice(0, 200)}` }, error: err };
    return { unknown: err.message, error: err };
  }
  const r = readReply(res);
  if (r.kind === 'unknown') return { unknown: reasonText(r) };
  if (r.kind === 'hold') return { patch: { msg: `Waiting for NSE: ${reasonText(r)}` }, held: true };
  if (r.kind === 'ok') {
    if (action === 'D') return { patch: { status: 'cancelled', subStatus: '', msg: 'Cancelled at NSE', history: event('nse_cancelled') } };
    if (!r.ref && !live) return { unknown: 'NSE accepted the bid without a reference number' };
    return { patch: accepted(r.ref || String(live.bidReferenceNumber), res, action === 'N' ? 'nse_accepted' : 'nse_modified') };
  }
  // refused
  if (action === 'N') return { patch: { status: 'rejected', subStatus: '', msg: reasonText(r), history: event('nse_rejected', { code: r.code, reason: r.reason }) } };
  return stands(`refused by NSE: ${reasonText(r)}`, action === 'M' ? 'nse_modify_refused' : 'nse_cancel_refused', { code: r.code, reason: r.reason });
}

// ---------------------------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------------------------
let master = { at: 0, key: '', rows: new Map() };
async function masterRows(session, key) {
  if (master.key === key && Date.now() - master.at < MASTER_TTL_MS) return master.rows;
  const rows = new Map((await session.ipoMaster()).map((r) => [str(r.symbol).toUpperCase(), r]));
  master = { at: Date.now(), key, rows };
  return rows;
}
export function resetMasterCache() { master = { at: 0, key: '', rows: new Map() }; }

const symbolOf = (details) => str(details?.nseSymbol).toUpperCase();
const panOf = (enc) => { try { return panCrypto.decrypt(enc, 'pan'); } catch { return ''; } };

/** Why partner bids can't go to NSE right now, or null when they can. Pure. */
export function biddingProblem(cfg, env = process.env) {
  if (!cfg || !cfg.enabled || !cfg.sendBids) return 'off';
  if (!cfg.member || !cfg.loginId || !cfg.password) return 'NSE login details are missing';
  if (cfg.loginBlocked) return 'NSE rejected the login; check the password in Integrations';
  if (cfg.environment === 'uat' && env.NODE_ENV === 'production') return 'The environment is UAT, so real applications are not sent';
  return null;
}

/** Keeps a claimed row for a lookup. The history entry is written once, not on every retry. */
async function keepUnknown(w, why) {
  if (w.unknown) await db.query("UPDATE broker_bids SET exch_state = 'unknown', exch_claimed_at = NULL WHERE id = $1", [w.id]);
  else await routing.markUnknown(w.id, `No clear answer from NSE yet, checking: ${str(why).slice(0, 200)}`, 'system:nse', { source: EXCHANGE });
}

async function claimWork(at, rows) {
  const unknown = await routing.claimBids(EXCHANGE, { limit: SEND_LIMIT, unknownOnly: true });
  const ipos = (await db.query("SELECT id, details FROM ipos WHERE deleted_at IS NULL AND details->>'nseSymbol' <> ''")).rows;
  const open = ipos.filter((i) => { const r = rows.get(symbolOf(i.details)); return r && ['retail', 'hni', 'employee'].some((c) => windowOpen(r, c, at)); }).map((i) => i.id);
  const fresh = open.length ? await routing.claimBids(EXCHANGE, { limit: SEND_LIMIT, ipoIds: open }) : [];
  const { date } = istParts(at);
  const shut = (await db.query(
    `SELECT DISTINCT b.ipo_id FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id WHERE b.exchange = $1 AND b.status IN ('submitted','cancel_requested') AND i.close_date < $2`,
    [EXCHANGE, date])).rows.map((x) => x.ipo_id);
  const late = shut.length ? await routing.claimBids(EXCHANGE, { limit: SEND_LIMIT, ipoIds: shut }) : [];
  return [...unknown, ...fresh, ...late];
}

async function hasWork(at) {
  const { date } = istParts(at);
  const r = await db.query(
    `SELECT 1 FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id WHERE b.exchange = $1 AND b.pay_mode = 'upi' AND (
       b.exch_state <> '' OR (b.status IN ('queued','submitted','cancel_requested') AND i.open_date <= $2 AND i.close_date >= $2)
       OR (b.status IN ('submitted','cancel_requested') AND i.close_date < $2)
       OR (b.status = 'accepted' AND i.close_date >= $3 AND (b.exch_checked_at IS NULL OR b.exch_checked_at < now() - interval '5 minutes'))) LIMIT 1`,
    [EXCHANGE, date, addDays(date, -4)],
  );
  return r.rows.length > 0;
}

/** Applications that never reached NSE before bidding closed: tell the partner plainly. */
async function expireUnsent(at) {
  const { date } = istParts(at);
  const h = event('nse_not_sent', { reason: 'bidding closed' });
  const r = await db.query(
    `UPDATE broker_bids b SET status = 'rejected', exch_msg = left('Not sent to NSE before bidding closed' || CASE WHEN b.exch_msg <> '' THEN '. ' || b.exch_msg ELSE '' END, 300),
       history = b.history || $3::jsonb, updated_at = now()
     FROM ipos i WHERE i.id = b.ipo_id AND b.exchange = $1 AND b.pay_mode = 'upi' AND b.status = 'queued' AND b.exch_state = '' AND b.exch_ref = '' AND i.close_date < $2`,
    [EXCHANGE, date, JSON.stringify([h])],
  );
  return r.rowCount;
}

async function pollStatuses(session, at) {
  const { date } = istParts(at);
  const due = (await db.query(
    `SELECT b.id, b.app_no, b.sub_status, b.exch_msg, i.details FROM broker_bids b JOIN ipos i ON i.id = b.ipo_id
     WHERE b.exchange = $1 AND b.status = 'accepted' AND b.exch_state = '' AND i.close_date >= $2
       AND (b.exch_checked_at IS NULL OR b.exch_checked_at < now() - CASE WHEN b.sub_status = 'mandate_accepted' THEN interval '30 minutes' ELSE interval '5 minutes' END)
     ORDER BY b.exch_checked_at NULLS FIRST LIMIT ${POLL_LIMIT}`, [EXCHANGE, addDays(date, -4)])).rows;
  let changed = 0;
  for (const b of due) {
    const tx = await session.fetchTransaction(symbolOf(b.details), b.app_no);
    if (!tx) { await db.query('UPDATE broker_bids SET exch_checked_at = now() WHERE id = $1', [b.id]); continue; }
    const gone = !liveBid(tx);
    const s = gone ? { subStatus: '', message: 'Cancelled at NSE' } : statusFromTx(tx);
    const same = !gone && s.subStatus === b.sub_status;
    // Only while nothing else is happening to the row: a partner's change or cancel always wins.
    const r = same
      ? await db.query('UPDATE broker_bids SET exch_checked_at = now() WHERE id = $1', [b.id])
      : await db.query(
        `UPDATE broker_bids SET status = $2, sub_status = $3, exch_msg = $4, history = history || $5::jsonb, exch_checked_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'accepted' AND exch_state = ''`,
        [b.id, gone ? 'cancelled' : 'accepted', s.subStatus, s.message, JSON.stringify([event(gone ? 'nse_cancelled' : 'nse_status', { status: s.message })])]);
    if (!same) changed += r.rowCount;
  }
  return { checked: due.length, changed };
}

let running = false;
/** Called every minute by the scheduler (one instance only). Sends due applications, then refreshes statuses. */
export async function nseBidTick(env = process.env, { fetchImpl = fetch, at = new Date() } = {}) {
  if (running) return null;
  running = true;
  try {
    const cfg = await loadNseConfig(env);
    if (biddingProblem(cfg, env)) return null;
    const expired = await expireUnsent(at);
    if (!(await hasWork(at))) return expired ? { expired } : null;
    const baseUrl = baseUrlFor(cfg.environment, cfg.baseUrl);
    const session = nseSession({ baseUrl, member: cfg.member, loginId: cfg.loginId, password: cfg.password, userAgent: cfg.userAgent }, { fetchImpl });
    try { await session.login(); } catch (err) {
      if (err.code === 'loginRejected' && cfg.onLoginRejected) await cfg.onLoginRejected(err);
      log.warn('NSE bidding: login failed', { err: err.message });
      return { error: err.message };
    }
    const out = { expired, sent: 0, unknown: 0, held: 0 };
    try {
      const rows = await masterRows(session, baseUrl);
      const work = await claimWork(at, rows);
      const ids = work.map((w) => w.id);
      const extra = new Map((ids.length ? (await db.query(
        `SELECT b.id, c.name AS client_name, c.pan_enc, c.tax_status, i.details, i.close_date::text AS close_date FROM broker_bids b JOIN broker_clients c ON c.id = b.client_id JOIN ipos i ON i.id = b.ipo_id
         WHERE b.id = ANY($1::uuid[])`, [ids])).rows : []).map((x) => [x.id, x]));
      let stop = null;
      for (const w of work) {
        const x = extra.get(w.id);
        // Lost session or NSE unreachable: hand the rest back untouched instead of failing one by one.
        if (stop) { if (w.unknown) await keepUnknown(w); else await routing.finishBid(w.id, {}); out.held++; continue; }
        const symbol = symbolOf(x.details);
        const r = await processBid(session, { ...w, client_name: x.client_name, tax_status: x.tax_status }, { symbol, row: rows.get(symbol), pan: panOf(x.pan_enc), closed: x.close_date < istParts(at).date, at });
        if (r.unknown) { await keepUnknown(w, r.unknown); out.unknown++; } else { await routing.finishBid(w.id, r.patch); if (r.patch.status) out.sent++; else out.held++; }
        if (r.error && (r.error.status === 401 || r.error.code === 'unreachable')) stop = r.error;
      }
      if (!stop) out.polled = await pollStatuses(session, at);
      else out.error = stop.message;
    } finally {
      await session.logout();
    }
    if (out.sent || out.unknown || out.held || out.error) log.info('NSE bidding', out);
    return out;
  } finally {
    running = false;
  }
}

// ---------------------------------------------------------------------------------------------
// Test bid on NSE's UAT system (Integrations screen). Always UAT, never a client's data.
// ---------------------------------------------------------------------------------------------
const TEST_CLIENT = { client_name: 'TEST CLIENT', tax_status: 'IND', category: 'retail', dp_type: 'NSDL', dp_id: 'IN300000', dp_client_id: '10000001', upi: 'testclient@upi', history: [] };

/** Places, changes, reads back and cancels one made-up application on UAT. → { ok, steps } */
export async function runUatBidTest(cfg, { fetchImpl = fetch, at = new Date() } = {}) {
  const steps = [];
  const step = async (label, fn) => {
    try { steps.push({ label, ok: true, detail: (await fn()) || '' }); return true; } catch (err) {
      steps.push({ label, ok: false, detail: str(err.message || err).slice(0, 300) }); return false;
    }
  };
  const s = nseSession({ baseUrl: NSE_BASE_URLS.uat, member: cfg.uatMember, loginId: cfg.uatLoginId, password: cfg.uatPassword, userAgent: cfg.userAgent }, { fetchImpl });
  const pan = 'AAAPT1234A';
  let row; let bid; let placed = false;
  const send = async (verb, b) => {
    const current = verb === 'new' ? null : await s.fetchTransaction(row.symbol, b.app_no);
    if (verb !== 'new' && !current) throw new Error('NSE has no record of the test application');
    const r = readReply(await s.addTransaction(buildPayload(verb, b, { symbol: row.symbol, category: 'IND', row, pan, current })));
    if (r.kind !== 'ok') throw new Error(reasonText(r));
    return r;
  };
  if (await step('UAT login', async () => { await s.login(); return 'Logged in'; })) {
    try {
      const found = await step('Find an open test issue', async () => {
        row = (await s.ipoMaster()).find((x) => str(x.issueType || 'EQUITY').toUpperCase() === 'EQUITY' && windowOpen(x, 'retail', at));
        if (!row) throw new Error('No equity issue is open for retail bids on UAT right now. Try between 10:00 and 17:00, or ask NSE to open a test issue.');
        const lot = Number(row.minBidQuantity) || Number(row.lotSize);
        bid = { ...TEST_CLIENT, app_no: `UT${at.getTime().toString(36).toUpperCase()}`, qty: lot, price: Number(row.maxPrice || row.cutoffPrice), cutoff: false };
        return `${row.symbol}, ${lot} shares at ₹${bid.price}`;
      });
      if (found && await step('Place a bid', async () => { const r = await send('new', bid); placed = true; return `NSE bid reference ${r.ref}`; })) {
        await step('Change the bid to cut-off', async () => { await send('modify', { ...bid, cutoff: true }); return 'Accepted'; });
        await step('Read it back', async () => { const t = await s.fetchTransaction(row.symbol, bid.app_no); if (!t) throw new Error('NSE has no record of it'); return statusFromTx(t).message; });
      }
      if (placed) await step('Cancel the bid', async () => { await send('cancel', bid); return 'Cancelled'; });
    } finally { await s.logout(); }
  }
  return { at: new Date().toISOString(), ok: steps.every((x) => x.ok), steps };
}
