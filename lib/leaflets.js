// IPO leaflets: one per IPO, filled from the ipos table (exchange data) plus a few facts the exchange does
// not send (logo, lead managers, fresh issue / offer for sale). An admin publishes it; partners add their own
// branding and download or share it. The picture itself is drawn by public/js/leaflet.js.
import * as db from './db.js';
import { HttpError } from './http.js';
import { todayIST, addDays } from './dates.js';
import { LOGO_FILE_RE } from './validate.js';
import { rowToIpo, statusOf, afterAllotDates, applyLimits, audit, FIX_FIELDS } from './core.js';
import { activeBrokerRow, brandOf } from './partner-profile.js';

const SETTINGS_KEY = 'leaflet_settings';
export const SHARE_KINDS = ['jpg', 'pdf', 'whatsapp'];
/** Partners keep seeing a leaflet for this long after the IPO closes. */
const KEEP_DAYS = 60;
export const DEFAULT_SETTINGS = Object.freeze({
  headline: 'Now Invest in Initial Public Offering', subSyndicate: '',
  contact: 'If you wish to subscribe or in case of any queries please feel free to get in touch with us.',
  note: 'Application made using third party, third party UPI or ASBA A/c. are liable to be rejected. For additional information & risk factors please refer to the Red Herring Prospectus.',
  legal: '', autoPublish: false,
});
const LIMITS = { headline: 60, subSyndicate: 160, contact: 240, note: 500, legal: 1200 };

// ---------------------------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------------------------
/** What still has to be added before the leaflet can go out. */
export function missingOf(l) {
  return [!l.logoUrl && 'logo', !l.leadManagers && 'lead managers', !(l.sizeLow > 0) && 'issue size'].filter(Boolean);
}

/** ipos row (rowToIpo) + ipo_leaflets row → every value the leaflet prints. */
export function leafletOf(i, row, t) {
  const fresh = row?.fresh_shares == null ? null : Number(row.fresh_shares);
  const ofs = row?.ofs_shares == null ? null : Number(row.ofs_shares);
  const shares = (fresh || 0) + (ofs || 0);
  const sizeHigh = shares ? (shares * i.priceHigh) / 1e7 : Number(i.sizeCr) || 0;
  const sizeLow = shares ? (shares * i.priceLow) / 1e7 : sizeHigh * (i.priceLow / i.priceHigh);
  const d = i.details || {}; const after = afterAllotDates(i); const lim = applyLimits(i);
  const r = d.reservation || {};
  const l = {
    id: i.id, name: i.name, type: i.type, status: statusOf(i, t), open: i.open, close: i.close, allot: i.allot, list: i.list, refund: after.refund, demat: after.demat,
    priceLow: i.priceLow, priceHigh: i.priceHigh, lot: i.lot, faceValue: d.faceValue ?? null, issueType: d.issueType || (i.priceLow === i.priceHigh ? 'Fixed Price Issue' : '100% Book Building'),
    exch: String(i.exch || '').replace(/\s*·\s*/g, ' & '), leadManagers: i.leadManagers, registrar: i.registrar, logo: i.logo, logoUrl: i.logo ? `/logo/${i.logo}` : null,
    freshShares: fresh, ofsShares: ofs, sizeLow, sizeHigh,
    reservation: r.qib != null && r.nii != null && r.retail != null ? { qib: r.qib, nii: r.nii, retail: r.retail } : null,
    categories: lim ? ['retail', 'shni', 'bhni'].map((k) => ({ key: k, shares: lim[k].minShares, amount: lim[k].minAmount })) : [],
    state: row?.status || 'draft', publishedAt: row?.published_at || null,
  };
  l.missing = missingOf(l);
  return l;
}

/** Admin's leaflet form. Keys left out stay unchanged; '' clears. → { ok, value, fields } */
export function validateLeaflet(b = {}) {
  const f = {}; const v = {};
  const has = (k) => b[k] !== undefined;
  const blank = (x) => x === null || x === '';
  if (has('logo')) { v.logo = blank(b.logo) ? null : String(b.logo); if (v.logo && !LOGO_FILE_RE.test(v.logo)) f.logo = 'Upload the logo again.'; }
  if (has('leadManagers')) v.leadManagers = String(b.leadManagers ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  for (const k of ['freshShares', 'ofsShares']) if (has(k)) {
    v[k] = blank(b[k]) ? null : Number(String(b[k]).replace(/,/g, ''));
    if (v[k] !== null && !(Number.isSafeInteger(v[k]) && v[k] >= 0 && v[k] <= 1e11)) f[k] = 'Enter a whole number of shares.';
  }
  if (has('faceValue')) { v.faceValue = blank(b.faceValue) ? null : Number(b.faceValue); if (v.faceValue !== null && !(v.faceValue > 0 && v.faceValue <= 100000)) f.faceValue = 'Enter the face value in rupees.'; }
  const R = ['qib', 'nii', 'retail'];
  if (R.some(has)) {
    if (R.every((k) => blank(b[k] ?? ''))) v.reservation = null;
    else {
      v.reservation = {};
      for (const k of R) { const n = blank(b[k] ?? '') ? NaN : Number(b[k]); if (!(n >= 0 && n <= 100)) f[k] = 'Enter all three, 0 to 100.'; else v.reservation[k] = n; }
      if (!R.some((k) => f[k]) && v.reservation.qib + v.reservation.nii + v.reservation.retail > 100.5) f.retail = 'These add up to more than 100%.';
    }
  }
  return { ok: !Object.keys(f).length, value: v, fields: f };
}

// ---------------------------------------------------------------------------------------------
// Settings (meta)
// ---------------------------------------------------------------------------------------------
export async function getSettings() {
  const r = await db.one('SELECT value FROM meta WHERE key = $1', [SETTINGS_KEY]);
  return { ...DEFAULT_SETTINGS, ...(r && r.value && typeof r.value === 'object' ? r.value : {}) };
}
export async function putSettings(b = {}, actor) {
  const next = await getSettings(); const f = {};
  for (const [k, max] of Object.entries(LIMITS)) if (typeof b[k] === 'string') {
    next[k] = b[k].replace(/\s+/g, ' ').trim();
    if (next[k].length > max) f[k] = `Use at most ${max} characters.`;
  }
  if (!next.headline) f.headline = 'Enter a headline.';
  if (b.autoPublish !== undefined) next.autoPublish = b.autoPublish === true;
  if (Object.keys(f).length) throw new HttpError(400, FIX_FIELDS, f);
  await db.query('INSERT INTO meta (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()', [SETTINGS_KEY, next]);
  await audit(actor, 'leaflet_settings', 'settings', `Auto publish ${next.autoPublish ? 'on' : 'off'}`);
  return { settings: next };
}

// ---------------------------------------------------------------------------------------------
// Back office
// ---------------------------------------------------------------------------------------------
async function load(where = '', params = []) {
  const t = todayIST();
  const rows = await db.many(
    `SELECT i.*, l.status AS l_status, l.fresh_shares, l.ofs_shares, l.published_at,
       (SELECT count(*) FROM leaflet_shares s WHERE s.ipo_id = i.id)::int AS partners
     FROM ipos i LEFT JOIN ipo_leaflets l ON l.ipo_id = i.id WHERE i.deleted_at IS NULL ${where} ORDER BY i.open_date DESC, i.name`, params);
  return rows.map((r) => ({ ...leafletOf(rowToIpo(r), { ...r, status: r.l_status }, t), partners: r.partners }));
}
async function one(id) {
  const l = (await load('AND i.id = $1', [String(id)]))[0];
  if (!l) throw new HttpError(404, 'IPO not found');
  return l;
}

export async function adminList() { return { leaflets: await load('AND i.close_date >= $1', [addDays(todayIST(), -KEEP_DAYS)]), settings: await getSettings() }; }
export async function adminGet(id) { return { leaflet: await one(id), settings: await getSettings() }; }

export async function adminSave(id, body, actor) {
  const cur = await one(id);
  const v = validateLeaflet(body);
  if (!v.ok) throw new HttpError(400, FIX_FIELDS, v.fields);
  const x = v.value; const pick = (k, c) => (x[k] === undefined ? c : x[k]);
  await db.tx(async (q) => {
    await q.query('UPDATE ipos SET logo = $2, lead_managers = $3, updated_at = now() WHERE id = $1', [cur.id, pick('logo', cur.logo), pick('leadManagers', cur.leadManagers)]);
    if (x.faceValue !== undefined) await q.query("UPDATE ipos SET details = CASE WHEN $2::numeric IS NULL THEN details - 'faceValue' ELSE details || jsonb_build_object('faceValue', $2::numeric) END WHERE id = $1", [cur.id, x.faceValue]);
    // other reservation keys (employee, shareholder) entered on the IPO page are kept
    if (x.reservation !== undefined) await q.query(
      `UPDATE ipos SET details = details || jsonb_build_object('reservation', (coalesce(details->'reservation', '{}'::jsonb) - 'qib' - 'nii' - 'retail') || $2::jsonb) WHERE id = $1`, [cur.id, x.reservation || {}]);
    await q.query(
      `INSERT INTO ipo_leaflets (ipo_id, fresh_shares, ofs_shares, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (ipo_id) DO UPDATE SET fresh_shares = EXCLUDED.fresh_shares, ofs_shares = EXCLUDED.ofs_shares, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [cur.id, pick('freshShares', cur.freshShares), pick('ofsShares', cur.ofsShares), actor]);
    // a published leaflet must never lose something it needs
    const after = (await q.query('SELECT i.*, l.fresh_shares, l.ofs_shares FROM ipos i JOIN ipo_leaflets l ON l.ipo_id = i.id WHERE i.id = $1', [cur.id])).rows[0];
    const miss = leafletOf(rowToIpo(after), after, todayIST()).missing;
    if (cur.state === 'published' && miss.length) throw new HttpError(409, `Partners can see this leaflet, so it needs the ${miss.join(' and ')}. Take it down first.`);
    await audit(actor, 'leaflet_update', cur.name, `Changed ${Object.keys(x).join(', ') || 'nothing'}`, q);
  });
  return { leaflet: await one(id) };
}

export async function adminPublish(id, body, actor) {
  const cur = await one(id); const on = body?.published === true;
  if (on) {
    if (cur.missing.length) throw new HttpError(409, `Add the ${cur.missing.join(' and ')} first.`);
    if (!(await getSettings()).legal) throw new HttpError(409, 'Add the legal line in Leaflet settings first.');
  }
  await db.query(
    `INSERT INTO ipo_leaflets (ipo_id, status, published_at, updated_by) VALUES ($1, $2, CASE WHEN $3::boolean THEN now() END, $4)
     ON CONFLICT (ipo_id) DO UPDATE SET status = EXCLUDED.status, published_at = coalesce(EXCLUDED.published_at, ipo_leaflets.published_at), updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [cur.id, on ? 'published' : 'down', on, actor]);
  await audit(actor, on ? 'leaflet_publish' : 'leaflet_take_down', cur.name);
  return { leaflet: await one(id) };
}

/** Scheduler: publish complete drafts when the admin asked for it. Leaflets taken down by hand stay down. */
export async function autoPublish() {
  const s = await getSettings();
  if (!s.autoPublish || !s.legal) return 0;
  const due = (await load("AND i.close_date >= $1 AND coalesce(l.status, 'draft') = 'draft'", [todayIST()])).filter((l) => !l.missing.length);
  for (const l of due) await adminPublish(l.id, { published: true }, 'auto');
  return due.length;
}

// ---------------------------------------------------------------------------------------------
// Partner
// ---------------------------------------------------------------------------------------------
const forPartner = ({ partners, missing, logo, state, ...l }) => l;
export async function partnerList(brokerId) {
  const b = await activeBrokerRow(brokerId);
  const { autoPublish: _a, ...settings } = await getSettings();
  const list = await load("AND l.status = 'published' AND i.close_date >= $1", [addDays(todayIST(), -KEEP_DAYS)]);
  return { leaflets: list.map(forPartner), settings, brand: brandOf(b) };
}
export async function partnerShared(brokerId, id, body = {}) {
  const b = await activeBrokerRow(brokerId);
  if (!SHARE_KINDS.includes(body.kind)) throw new HttpError(400, 'Unknown share type.');
  const l = (await load("AND i.id = $1 AND l.status = 'published'", [String(id)]))[0];
  if (!l) throw new HttpError(404, 'This leaflet is no longer available.');
  await db.query(
    `INSERT INTO leaflet_shares (ipo_id, broker_id, ${body.kind}) VALUES ($1, $2, 1)
     ON CONFLICT (ipo_id, broker_id) DO UPDATE SET ${body.kind} = leaflet_shares.${body.kind} + 1, last_at = now()`, [l.id, b.id]);
  return { ok: true };
}
