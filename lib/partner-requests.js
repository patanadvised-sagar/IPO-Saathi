// Partner sign-up: someone without a partner account confirms their mobile, fills a short profile and
// waits for the back office. Until approval they hold a 'broker_applicant' session, which opens only
// their own request and nothing of the partner portal. Approval creates the brokers row.
import crypto from 'node:crypto';
import * as db from './db.js';
import { HttpError } from './http.js';
import { isUuid } from './validate.js';
import { audit, RateLimiter, FIX_FIELDS } from './core.js';
import { validateBrokerInput, encOrNull, uniqueCode, normalizeCode } from './partners.js';
import { validateProfile } from './partner-profile.js';

const NOT_FOUND = 'Request not found';
const PROFILE_KEYS = ['bizType', 'addr', 'landmark', 'pincode', 'state'];
const limiter = new RateLimiter(10, 60 * 60 * 1000);

/** Session subject: "v:<phone>" when the code went out by SMS, "t:<phone>" when it was shown on screen. */
export const applicantOf = (subject) => ({ phone: String(subject).slice(2), verified: String(subject).startsWith('v:') });

const oneLine = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '');

/** saved: the earlier request when details are being corrected; a blank PAN or account then keeps the saved one. Pure. */
export function validateRequest(body = {}, phone, saved = null) {
  const b = {};
  for (const k of ['firm', 'name', 'email', 'city', 'regNo', 'pan', 'gstin', 'bankName', 'bankAcc', 'ifsc', ...PROFILE_KEYS]) b[k] = oneLine(body?.[k]);
  const a = validateBrokerInput({ ...b, phone }, { isNew: true });
  const p = validateProfile(Object.fromEntries(PROFILE_KEYS.map((k) => [k, b[k]])));
  const need = {};
  const want = (k, msg) => { if (!b[k]) need[k] = msg; };
  want('bizType', 'Choose the type of business.'); want('email', 'Enter your email.');
  if (!b.pan && !saved?.pan_enc) need.pan = 'Enter your PAN.';
  want('addr', 'Enter your address.'); want('city', 'Enter your city.'); want('state', 'Enter your state.'); want('pincode', 'Enter the PIN code.');
  if (b.bankAcc && !b.bankName) need.bankName = 'Enter the bank name.';
  const g = a.value.gstin; const pan = a.value.pan;
  if (g && pan && !a.fields.gstin && !a.fields.pan && g.slice(2, 12) !== pan) need.gstin = 'This GSTIN belongs to a different PAN.';
  if (body?.agree !== true) need.agree = 'Please confirm this to continue.';
  const fields = { ...p.fields, ...need, ...a.fields };
  return { ok: !Object.keys(fields).length, fields, value: { ...a.value, profile: Object.fromEntries(Object.entries(p.patch).filter(([, v]) => v)) } };
}

const refOf = (r) => `P-${r.no}`;
const details = (r) => ({
  firm: r.firm, name: r.name, email: r.email, city: r.city, regNo: r.reg_no, gstin: r.gstin, panMasked: r.pan_masked,
  bankName: r.bank_name, bankAccMasked: r.bank_acc_masked, ifsc: r.ifsc, ...Object.fromEntries(PROFILE_KEYS.map((k) => [k, r.profile?.[k] || ''])),
});

// ---------------------------------------------------------------------------------------------
// The applicant's side
// ---------------------------------------------------------------------------------------------
export async function applicantView(subject) {
  const { phone } = applicantOf(subject);
  const r = await db.one('SELECT * FROM partner_requests WHERE phone = $1', [phone]);
  // Also true when the back office added this mobile by hand while the request was waiting.
  const b = await db.one("SELECT code FROM brokers WHERE phone = $1 AND status = 'active'", [phone]);
  return {
    phone, status: b ? 'approved' : r ? r.status : 'new', code: b ? b.code : null,
    ref: r ? refOf(r) : null, submittedAt: r ? r.submitted_at : null, decidedAt: r ? r.decided_at : null,
    note: r && !b ? r.note : '', details: r ? details(r) : null,
  };
}

export async function submitRequest(subject, body, ip) {
  const { phone, verified } = applicantOf(subject);
  if (await db.one('SELECT 1 FROM brokers WHERE phone = $1', [phone])) throw new HttpError(409, 'This mobile already has a partner account. Please sign in.');
  const saved = await db.one('SELECT * FROM partner_requests WHERE phone = $1', [phone]);
  if (saved && saved.status !== 'changes') throw new HttpError(409, 'Your request has already been sent.');
  const v = validateRequest(body, phone, saved);
  if (!v.ok) throw new HttpError(400, Object.values(v.fields)[0] || FIX_FIELDS, v.fields);
  if (!limiter.hit(`ip:${ip}`) || !limiter.hit(phone)) throw new HttpError(429, 'Too many requests from here. Try again in an hour.');
  const x = v.value;
  const pan = x.pan ? encOrNull(x.pan, 'pan') : { enc: saved.pan_enc, masked: saved.pan_masked };
  // No account number typed: keep the saved one while its bank is still filled in.
  const acc = x.bankAcc ? encOrNull(x.bankAcc, 'bank') : saved && x.ifsc ? { enc: saved.bank_acc_enc, masked: saved.bank_acc_masked } : { enc: null, masked: '' };
  await db.tx(async (q) => {
    const out = await q.query(
      `INSERT INTO partner_requests (id, phone, phone_verified, firm, name, email, city, reg_no, pan_enc, pan_masked, gstin, bank_name, bank_acc_enc, bank_acc_masked, ifsc, profile)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (phone) DO UPDATE SET phone_verified=EXCLUDED.phone_verified, firm=EXCLUDED.firm, name=EXCLUDED.name, email=EXCLUDED.email, city=EXCLUDED.city,
         reg_no=EXCLUDED.reg_no, pan_enc=EXCLUDED.pan_enc, pan_masked=EXCLUDED.pan_masked, gstin=EXCLUDED.gstin, bank_name=EXCLUDED.bank_name,
         bank_acc_enc=EXCLUDED.bank_acc_enc, bank_acc_masked=EXCLUDED.bank_acc_masked, ifsc=EXCLUDED.ifsc, profile=EXCLUDED.profile,
         status='pending', rev=partner_requests.rev+1, submitted_at=now()
       WHERE partner_requests.status = 'changes' RETURNING *`,
      [crypto.randomUUID(), phone, verified, x.firm, x.name, x.email, x.city, x.regNo, pan.enc, pan.masked, x.gstin, x.bankName, acc.enc, acc.masked, x.ifsc, x.profile]);
    const r = out.rows[0];
    if (!r) throw new HttpError(409, 'Your request has already been sent.');
    await audit('partner-signup', 'partner_request', refOf(r), `${r.firm} (${r.name})${r.rev > 1 ? ', sent again' : ''}`, q);
  });
  return applicantView(subject);
}

// ---------------------------------------------------------------------------------------------
// The back office's side
// ---------------------------------------------------------------------------------------------
const adminRow = (r) => ({ id: r.id, ref: refOf(r), status: r.status, firm: r.firm, name: r.name, city: r.city, bizType: r.profile?.bizType || '', submittedAt: r.submitted_at, decidedAt: r.decided_at, rev: r.rev, brokerId: r.broker_id });

export async function adminListRequests() {
  const rows = await db.many("SELECT * FROM partner_requests ORDER BY (status = 'pending') DESC, CASE WHEN status = 'pending' THEN submitted_at END, coalesce(decided_at, submitted_at) DESC LIMIT 500");
  const n = await db.one("SELECT count(*)::int AS n FROM partner_requests WHERE status = 'pending'");
  return { requests: rows.map(adminRow), pending: n.n };
}

/** The full mobile is shown here (not masked) because the back office has to call the applicant. */
export async function adminGetRequest(id) {
  const r = isUuid(id) ? await db.one('SELECT * FROM partner_requests WHERE id = $1', [id]) : null;
  if (!r) throw new HttpError(404, NOT_FOUND);
  const same = r.status === 'approved' ? [] : await db.many(
    'SELECT id, code, firm, (phone = $1) AS phone, (lower(email) = lower($2)) AS email, (upper(reg_no) = upper($3)) AS reg FROM brokers WHERE phone = $1 OR (email <> \'\' AND lower(email) = lower($2)) OR (reg_no <> \'\' AND upper(reg_no) = upper($3)) LIMIT 5',
    [r.phone, r.email, r.reg_no]);
  const b = r.broker_id ? await db.one('SELECT code FROM brokers WHERE id = $1', [r.broker_id]) : null;
  return { request: { ...adminRow(r), ...details(r), phone: r.phone, phoneVerified: r.phone_verified, note: r.note, decidedBy: r.decided_by, brokerCode: b ? b.code : null,
    matches: same.map((m) => ({ id: m.id, code: m.code, firm: m.firm, on: [m.phone && 'mobile', m.email && 'email', m.reg && 'registration number'].filter(Boolean) })) } };
}

/** body: { action: 'approve'|'changes'|'reject', rev, note?, code? } */
export async function adminDecide(id, body, actor) {
  const action = body?.action; const note = oneLine(body?.note).slice(0, 400);
  if (!['approve', 'changes', 'reject'].includes(action)) throw new HttpError(400, 'Choose what to do with this request.');
  if (action !== 'approve' && !note) throw new HttpError(400, 'Write a message for the applicant.', { note: 'Write a message for the applicant.' });
  const code = normalizeCode(body?.code);
  if (action === 'approve' && code && !/^[A-Z0-9]{4,10}$/.test(code)) throw new HttpError(400, 'Code: 4–10 letters or digits.', { code: 'Code: 4–10 letters or digits.' });
  if (!isUuid(id)) throw new HttpError(404, NOT_FOUND);
  await db.tx(async (q) => {
    const r = (await q.query('SELECT * FROM partner_requests WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!r) throw new HttpError(404, NOT_FOUND);
    if (r.status === 'approved') throw new HttpError(409, 'This request is already approved.');
    if (Number(body?.rev) !== r.rev) throw new HttpError(409, 'The applicant changed their details. The new ones are shown now: check them, then decide.');
    if (action !== 'approve') {
      await q.query('UPDATE partner_requests SET status = $2, note = $3, decided_at = now(), decided_by = $4 WHERE id = $1', [id, action === 'reject' ? 'rejected' : 'changes', note, actor]);
      await audit(actor, action === 'reject' ? 'partner_request_reject' : 'partner_request_changes', refOf(r), `${r.firm}: ${note}`, q);
      return;
    }
    if ((await q.query('SELECT 1 FROM brokers WHERE phone = $1', [r.phone])).rows.length) throw new HttpError(409, 'A partner with this mobile already exists.');
    const brokerId = crypto.randomUUID(); const c = await uniqueCode(q, code || null, r.firm);
    await q.query(
      `INSERT INTO brokers (id, code, name, firm, phone, email, reg_no, city, pan_enc, pan_masked, gstin, bank_name, bank_acc_enc, bank_acc_masked, ifsc, status, profile, profile_by, profile_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'active',$16,'partner',$17)`,
      [brokerId, c, r.name, r.firm, r.phone, r.email, r.reg_no, r.city, r.pan_enc, r.pan_masked, r.gstin, r.bank_name, r.bank_acc_enc, r.bank_acc_masked, r.ifsc, r.profile, r.submitted_at]);
    await q.query("UPDATE partner_requests SET status = 'approved', note = '', broker_id = $2, decided_at = now(), decided_by = $3, pan_enc = NULL, bank_acc_enc = NULL WHERE id = $1", [id, brokerId, actor]);
    await audit(actor, 'partner_request_approve', c, `${refOf(r)} ${r.firm} (${r.name})`, q);
  });
  return adminGetRequest(id);
}
