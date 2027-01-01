// Partner (broker) profile: the branding printed on IPO leaflets plus address and nominee details.
// The partner and the back office edit the same record. Login mobile, PAN, GSTIN, registration number
// and bank are shown to the partner but only the back office can change them (lib/partners.js).
import * as db from './db.js';
import { HttpError } from './http.js';
import { isIsoDate, todayIST } from './dates.js';
import { normalizePhone, isUuid, LOGO_FILE_RE } from './validate.js';
import { adminUploadLogo, audit, maskPhone, RateLimiter, FIX_FIELDS } from './core.js';

export const BUSINESS_TYPES = ['Individual', 'HUF', 'Proprietorship', 'Partnership', 'LLP', 'Company'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TEXT = { brandName: 40, website: 80, addr: 160, landmark: 80, state: 60, addr2: 160, landmark2: 80, city2: 60, state2: 60, nomName: 80, nomRel: 40 };
const clean = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** Keys left out of the request are left unchanged; an empty value clears the key. → { ok, patch, cols, fields } */
export function validateProfile(b = {}, { today = todayIST() } = {}) {
  const f = {}; const patch = {}; const cols = {};
  const has = (k) => b[k] !== undefined && b[k] !== null;
  if (has('firm')) { cols.firm = clean(b.firm, 120); if (!cols.firm) f.firm = 'Enter the full name or firm name.'; }
  if (has('name')) { cols.name = clean(b.name, 80); if (!cols.name) f.name = 'Enter the contact person.'; }
  if (has('city')) cols.city = clean(b.city, 60);
  for (const [k, max] of Object.entries(TEXT)) if (has(k)) patch[k] = clean(b[k], max);
  if (has('brandPhone')) { const raw = String(b.brandPhone).trim(); patch.brandPhone = raw ? normalizePhone(raw) || '' : ''; if (raw && !patch.brandPhone) f.brandPhone = 'Enter a 10 digit mobile number.'; }
  if (has('brandEmail')) { patch.brandEmail = clean(b.brandEmail, 120); if (patch.brandEmail && !EMAIL_RE.test(patch.brandEmail)) f.brandEmail = 'Enter a full email address.'; }
  if (has('bizType')) { patch.bizType = String(b.bizType); if (patch.bizType && !BUSINESS_TYPES.includes(patch.bizType)) f.bizType = 'Choose a type from the list.'; }
  for (const k of ['pincode', 'pincode2']) if (has(k)) { patch[k] = String(b[k]).replace(/\s/g, ''); if (patch[k] && !/^[1-9]\d{5}$/.test(patch[k])) f[k] = 'PIN code has 6 digits.'; }
  for (const k of ['birthDate', 'nomDob']) if (has(k)) { patch[k] = String(b[k]); if (patch[k] && (!isIsoDate(patch[k]) || patch[k] > today || patch[k] < '1850-01-01')) f[k] = 'Enter a past date.'; }
  if (has('logo')) { patch.logo = String(b.logo); if (patch.logo && !LOGO_FILE_RE.test(patch.logo)) f.logo = 'Upload the logo again.'; }
  if (has('addrDiffers')) patch.addrDiffers = b.addrDiffers === true;
  return { ok: !Object.keys(f).length, patch, cols, fields: f };
}

const prof = (r) => (r.profile && typeof r.profile === 'object' && !Array.isArray(r.profile) ? r.profile : {});

/** What a leaflet prints for this partner. Falls back to the firm's own name, login mobile and email. */
export function brandOf(r) {
  const p = prof(r);
  return { code: r.code, name: p.brandName || r.firm, phone: p.brandPhone || r.phone, email: p.brandEmail || r.email || '', logoUrl: p.logo ? `/logo/${p.logo}` : null };
}

const COMPLETE = ['logo', 'brandPhone', 'brandEmail', 'bizType', 'birthDate', 'addr', 'pincode', 'state', 'nomName', 'nomRel'];
export function completeness(r) {
  const p = prof(r);
  const done = [...COMPLETE.map((k) => p[k]), r.firm, r.name, r.city, r.reg_no, r.pan_masked, r.bank_acc_masked || r.upi];
  return Math.round((done.filter(Boolean).length / done.length) * 100);
}

/** admin: the login mobile stays masked, as everywhere in the back office. */
export function profileView(r, { admin = false } = {}) {
  const p = prof(r); const b = brandOf(r);
  if (admin && !p.brandPhone) b.phone = maskPhone(r.phone);
  return {
    id: r.id, code: r.code, firm: r.firm, name: r.name, city: r.city, ...p, logo: p.logo || '', brand: b, pct: completeness(r),
    savedBy: r.profile_by || '', savedAt: r.profile_at || null,
    locked: { mobile: maskPhone(r.phone), pan: r.pan_masked || '', regNo: r.reg_no || '', gstin: r.gstin || '', bankName: r.bank_name || '', bankAcc: r.bank_acc_masked || '', ifsc: r.ifsc || '' },
  };
}

async function row(id, { active = false } = {}) {
  const r = isUuid(id) ? await db.one('SELECT * FROM brokers WHERE id = $1', [id]) : null;
  if (!r) throw new HttpError(404, 'Broker not found');
  if (active && r.status !== 'active') throw new HttpError(401, 'Please sign in.');
  return r;
}
export const activeBrokerRow = (id) => row(id, { active: true });

async function save(r, body, by, actor) {
  const v = validateProfile(body);
  if (!v.ok) throw new HttpError(400, FIX_FIELDS, v.fields);
  const changed = [...Object.keys(v.cols).filter((k) => v.cols[k] !== (r[k] ?? '')), ...Object.keys(v.patch).filter((k) => v.patch[k] !== (prof(r)[k] ?? (k === 'addrDiffers' ? false : '')))];
  // jsonb || keeps keys saved meanwhile by the other side; empty values are dropped.
  const out = (await db.query(
    `UPDATE brokers SET firm = coalesce($2, firm), name = coalesce($3, name), city = coalesce($4, city),
       profile = (SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(profile || $5::jsonb) WHERE value NOT IN ('""'::jsonb, 'false'::jsonb)),
       profile_by = $6, profile_at = now(), updated_at = now() WHERE id = $1 RETURNING *`,
    [r.id, v.cols.firm ?? null, v.cols.name ?? null, v.cols.city ?? null, v.patch, by])).rows[0];
  await audit(actor, 'partner_profile', r.code, changed.length ? `Changed ${changed.join(', ')}` : 'No changes');
  return out;
}

export async function partnerProfile(brokerId) { return { profile: profileView(await activeBrokerRow(brokerId)) }; }
export async function partnerSaveProfile(brokerId, body) {
  const r = await activeBrokerRow(brokerId);
  return { profile: profileView(await save(r, body, 'partner', `partner:${r.code}`)) };
}
export async function adminProfile(id) { return { profile: profileView(await row(id), { admin: true }) }; }
export async function adminSaveProfile(id, body, actor) { return { profile: profileView(await save(await row(id), body, 'admin', actor), { admin: true }) }; }

const uploads = new RateLimiter(20, 60 * 60 * 1000);
export async function partnerUploadLogo(brokerId, contentType, buf, env = process.env) {
  const r = await activeBrokerRow(brokerId);
  if (!uploads.hit(r.id)) throw new HttpError(429, 'Too many logo uploads. Try again in an hour.');
  return adminUploadLogo(contentType, buf, `partner:${r.code}`, env);
}
