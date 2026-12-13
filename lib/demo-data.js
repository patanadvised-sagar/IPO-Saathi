// Demo dataset for dev/UAT (owner change request 3: "add some dummy data for better view").
// Pure: no database, no clock. tools/seed.js and the optional SEED_DEMO auto-seed pass in
// "today" (IST, respects TODAY_OVERRIDE via lib/dates.js) and "now", and lib/core.js writes it.
//
// The first 13 IPOs are the prototype's sample data (backend/seed_data.py) with the same names
// and values. Their dates are written as in the prototype, whose "today" is 2026-10-07
// (DEMO_ANCHOR); every date is shifted by (today − anchor) so the status mix — open, closed,
// upcoming, listed — always looks live. With TODAY_OVERRIDE=2026-10-07 the data matches the
// prototype exactly. Five extra fictional IPOs round out the mix. All companies are fictional.
import crypto from 'node:crypto';
import { addDays, isIsoDate } from './dates.js';

export const DEMO_ANCHOR = '2026-10-07';
export const DEMO_ACTOR = 'demo-seed';

const IPOS = [
  // --- prototype sample data (backend/seed_data.py) -------------------------------------------
  { key: 'arav', name: 'Aravalli Green Energy', ini: 'AG', tint: 1, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 312, priceHigh: 328, lot: 45, sizeCr: 1240, gmp: 64, gmpHistory: [38, 42, 47, 51, 58, 61, 64], open: '2026-10-06', close: '2026-10-08', allot: '2026-10-09', list: '2026-10-13', subs: { qib: 1.2, nii: 4.8, retail: 3.9, total: 3.1 }, leadManagers: 'Northgate Capital, Harbour Securities', registrar: 'Konark Registry', about: 'Builds and runs utility-scale solar and wind parks in Rajasthan and Gujarat. The fresh issue funds 600 MW of new capacity and repays part of its project debt.' },
  { key: 'kave', name: 'Kaveri Precision Tools', ini: 'KP', tint: 2, type: 'SME', exch: 'NSE Emerge', priceLow: 77, priceHigh: 82, lot: 1600, sizeCr: 38, gmp: 21, gmpHistory: [8, 10, 12, 15, 17, 19, 21], open: '2026-10-05', close: '2026-10-07', allot: '2026-10-08', list: '2026-10-12', subs: { qib: 22.4, nii: 61.7, retail: 54.1, total: 48.2 }, leadManagers: 'Meru Advisors', registrar: 'Bharat Share Registry', about: 'Makes carbide cutting tools and dies for auto-component manufacturers from two plants near Coimbatore.' },
  { key: 'decc', name: 'Deccan Solar Glass', ini: 'DS', tint: 3, type: 'SME', exch: 'BSE SME', priceLow: 118, priceHigh: 124, lot: 1000, sizeCr: 52, gmp: 30, gmpHistory: [18, 20, 22, 25, 27, 29, 30], open: '2026-10-07', close: '2026-10-09', allot: '2026-10-12', list: '2026-10-14', subs: { qib: 0.4, nii: 1.1, retail: 2.6, total: 1.4 }, leadManagers: 'Saraswati Capital Markets', registrar: 'Bharat Share Registry', about: 'Produces tempered cover glass for solar modules. Proceeds fund a second furnace line in Telangana.' },
  { key: 'indu', name: 'Indus Medtech', ini: 'IM', tint: 4, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 520, priceHigh: 548, lot: 27, sizeCr: 1980, gmp: 142, gmpHistory: [96, 104, 118, 126, 131, 138, 142], open: '2026-09-30', close: '2026-10-05', allot: '2026-10-06', list: '2026-10-08', subs: { qib: 88.3, nii: 57.9, retail: 19.6, total: 61.5 }, leadManagers: 'Harbour Securities, Northgate Capital', registrar: 'Konark Registry', about: 'Manufactures orthopaedic implants and surgical consumables, with exports to over 40 countries.' },
  { key: 'gang', name: 'Ganga Textiles', ini: 'GT', tint: 5, type: 'SME', exch: 'BSE SME', priceLow: 66, priceHigh: 70, lot: 2000, sizeCr: 18, gmp: 9, gmpHistory: [4, 5, 6, 8, 9, 9, 9], open: '2026-10-01', close: '2026-10-06', allot: '2026-10-07', list: '2026-10-09', subs: { qib: 6.2, nii: 14.8, retail: 13.1, total: 12.3 }, leadManagers: 'Meru Advisors', registrar: 'Deccan Registrars', about: 'Spins cotton and blended yarn for home-textile exporters from its mill in Kanpur.' },
  { key: 'coas', name: 'Coastline Logistics', ini: 'CL', tint: 2, type: 'SME', exch: 'BSE SME', priceLow: 96, priceHigh: 101, lot: 1200, sizeCr: 24, gmp: 0, gmpHistory: [0, 0, 0, 0, 0, 0, 0], open: '2026-10-12', close: '2026-10-14', allot: '2026-10-15', list: '2026-10-19', subs: null, leadManagers: 'Saraswati Capital Markets', registrar: 'Deccan Registrars', about: 'Operates cold-chain warehouses and last-mile trucking along the western coast.' },
  { key: 'nimb', name: 'Nimbus Payments', ini: 'NP', tint: 1, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 410, priceHigh: 432, lot: 34, sizeCr: 2850, gmp: 95, gmpHistory: [60, 66, 72, 80, 86, 91, 95], open: '2026-10-14', close: '2026-10-16', allot: '2026-10-19', list: '2026-10-21', subs: null, leadManagers: 'Northgate Capital, Indus Bay Securities', registrar: 'Konark Registry', about: 'Runs a merchant payments network and point-of-sale lending for small retailers.' },
  { key: 'pinn', name: 'Pinnacle Edutech', ini: 'PE', tint: 3, type: 'SME', exch: 'NSE Emerge', priceLow: 54, priceHigh: 57, lot: 2000, sizeCr: 21, gmp: 6, gmpHistory: [2, 3, 3, 4, 5, 6, 6], open: '2026-10-15', close: '2026-10-19', allot: '2026-10-20', list: '2026-10-22', subs: null, leadManagers: 'Meru Advisors', registrar: 'Bharat Share Registry', about: 'Sells test-prep courses and classroom software to schools in tier-2 cities.' },
  { key: 'saff', name: 'Saffron Foods & Beverages', ini: 'SF', tint: 4, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 145, priceHigh: 152, lot: 98, sizeCr: 620, gmp: 18, gmpHistory: [10, 11, 13, 14, 16, 17, 18], open: '2026-10-21', close: '2026-10-23', allot: '2026-10-26', list: '2026-10-28', subs: null, leadManagers: 'Harbour Securities', registrar: 'Konark Registry', about: 'Makes packaged snacks and ready-to-drink beverages sold through 2 lakh retail outlets.' },
  { key: 'vist', name: 'Vistara Chem Labs', ini: 'VC', tint: 5, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 276, priceHigh: 290, lot: 51, sizeCr: 940, gmp: 22, gmpHistory: [12, 14, 15, 17, 19, 21, 22], open: '2026-10-27', close: '2026-10-29', allot: '2026-10-30', list: '2026-11-03', subs: null, leadManagers: 'Indus Bay Securities', registrar: 'Deccan Registrars', about: 'Contract manufacturer of specialty chemicals for agrochemical and pharma customers.' },
  { key: 'meri', name: 'Meridian Housing Finance', ini: 'MH', tint: 1, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 200, priceHigh: 210, lot: 71, sizeCr: 1100, gmp: 35, gmpHistory: [20, 24, 28, 30, 33, 34, 35], open: '2026-09-24', close: '2026-09-28', allot: '2026-09-29', list: '2026-10-01', listingPrice: 248, subs: { qib: 41.2, nii: 23.5, retail: 9.8, total: 27.6 }, leadManagers: 'Northgate Capital', registrar: 'Konark Registry', about: 'Affordable home-loan lender focused on first-time buyers in western India.' },
  { key: 'orbi', name: 'Orbit Cables', ini: 'OC', tint: 2, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 258, priceHigh: 272, lot: 55, sizeCr: 700, gmp: 4, gmpHistory: [22, 18, 15, 10, 8, 6, 4], open: '2026-09-22', close: '2026-09-24', allot: '2026-09-25', list: '2026-09-29', listingPrice: 255, subs: { qib: 2.1, nii: 1.4, retail: 1.9, total: 1.8 }, leadManagers: 'Indus Bay Securities', registrar: 'Bharat Share Registry', about: 'Makes power and telecom cables for utilities and data-centre builders.' },
  { key: 'sahy', name: 'Sahyadri Agro', ini: 'SA', tint: 3, type: 'SME', exch: 'BSE SME', priceLow: 104, priceHigh: 110, lot: 1200, sizeCr: 30, gmp: 48, gmpHistory: [20, 26, 31, 37, 42, 46, 48], open: '2026-09-25', close: '2026-09-29', allot: '2026-09-30', list: '2026-10-05', listingPrice: 167.2, subs: { qib: 58.3, nii: 212.4, retail: 140.7, total: 128.9 }, leadManagers: 'Saraswati Capital Markets', registrar: 'Deccan Registrars', about: 'Processes and exports dehydrated onion and garlic from Nashik.' },
  // --- extra fictional IPOs (same style, real registrar names) ---------------------------------
  { key: 'tapt', name: 'Tapti Agri Cold Storage', ini: 'TA', tint: 4, type: 'SME', exch: 'NSE Emerge', priceLow: 88, priceHigh: 93, lot: 1200, sizeCr: 27.5, gmp: 14, gmpHistory: [6, 8, 9, 11, 12, 13, 14], open: '2026-10-06', close: '2026-10-08', allot: '2026-10-09', list: '2026-10-13', subs: { qib: 3.4, nii: 9.2, retail: 11.6, total: 8.7 }, leadManagers: 'Meru Advisors', registrar: 'Bigshare Services', about: 'Runs multi-commodity cold storages for potato and onion growers across the Tapti valley in Maharashtra and Gujarat.' },
  { key: 'konk', name: 'Konkan Port Infra', ini: 'KI', tint: 5, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 365, priceHigh: 384, lot: 39, sizeCr: 1450, gmp: 41, gmpHistory: [55, 52, 48, 46, 44, 42, 41], open: '2026-09-29', close: '2026-10-01', allot: '2026-10-07', list: '2026-10-09', subs: { qib: 34.6, nii: 18.2, retail: 6.4, total: 19.8 }, leadManagers: 'Harbour Securities, Indus Bay Securities', registrar: 'KFin Technologies', about: 'Operates two all-weather cargo berths on the Konkan coast. The fresh issue funds a container yard and repays bridge loans.' },
  { key: 'ujjw', name: 'Ujjwal EV Components', ini: 'UE', tint: 1, type: 'SME', exch: 'BSE SME', priceLow: 61, priceHigh: 64, lot: 2000, sizeCr: 19.8, gmp: 8, gmpHistory: [3, 4, 5, 6, 7, 8, 8], open: '2026-10-09', close: '2026-10-13', allot: '2026-10-14', list: '2026-10-16', subs: null, leadManagers: 'Saraswati Capital Markets', registrar: 'Bigshare Services', about: 'Makes battery-pack enclosures and wiring harnesses for electric two- and three-wheelers in Pune.' },
  { key: 'shiv', name: 'Shivalik Packaging', ini: 'SP', tint: 2, type: 'SME', exch: 'BSE SME', priceLow: 140, priceHigh: 148, lot: 1000, sizeCr: 41.2, gmp: 22, gmpHistory: [30, 28, 27, 25, 24, 22, 22], open: '2026-09-15', close: '2026-09-17', allot: '2026-09-18', list: '2026-09-22', listingPrice: 170.2, subs: { qib: 18.9, nii: 74.3, retail: 52.6, total: 46.1 }, leadManagers: 'Meru Advisors', registrar: 'Link Intime India', about: 'Prints flexible laminates and pouches for FMCG brands from its plant in Baddi, Himachal Pradesh.' },
  { key: 'nilg', name: 'Nilgiri Hospitality', ini: 'NH', tint: 3, type: 'Mainboard', exch: 'NSE · BSE', priceLow: 182, priceHigh: 192, lot: 78, sizeCr: 860, gmp: 4, gmpHistory: [24, 20, 16, 11, 8, 5, 4], open: '2026-09-08', close: '2026-09-10', allot: '2026-09-11', list: '2026-09-15', listingPrice: 189.4, subs: { qib: 3.2, nii: 1.7, retail: 2.4, total: 2.6 }, leadManagers: 'Northgate Capital', registrar: 'KFin Technologies', about: 'Owns and manages 14 mid-market hotels in hill stations and pilgrimage towns across South India.' },
];

const dayNum = (s) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) / 86400000;
/** Whole days from a to b ('YYYY-MM-DD'). */
export const daysBetween = (a, b) => Math.round(dayNum(b) - dayNum(a));

/**
 * → array of IPO inputs in the shape validateIpoInput() accepts (camelCase, ISO dates), with
 * every date shifted so the anchor day becomes `today`. `key` is the prototype id.
 */
export function buildDemoIpos(today) {
  if (!isIsoDate(today)) throw new Error('buildDemoIpos: today must be YYYY-MM-DD');
  const shift = daysBetween(DEMO_ANCHOR, today);
  return IPOS.map((i) => ({
    ...i,
    gmpHistory: [...i.gmpHistory],
    subs: i.subs ? { ...i.subs } : null,
    listingPrice: i.listingPrice ?? null,
    open: addDays(i.open, shift), close: addDays(i.close, shift), allot: addDays(i.allot, shift), list: addDays(i.list, shift),
    locks: { gmp: false, subs: false, dates: false },
  }));
}

/** Stable UUID (version 4 layout) from a label, so re-seeding never duplicates rows. */
export function demoUuid(label) {
  const h = crypto.createHash('sha256').update(`ipo-saathi-demo:${label}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const ago = (now, minutes) => new Date(now.getTime() - minutes * 60000);

/**
 * Back-office activity so Dashboard / Push / Sync / Audit / Users are not empty.
 * now: Date. ids: { [demo key]: ipo id in the database }. Pure.
 */
export function buildDemoActivity(now, ids = {}) {
  const id = (k) => ids[k] || k;
  const H = 60; const D = 24 * H;

  const push = [
    { key: 'push-1', title: '3 IPOs open for bidding', body: 'Aravalli Green Energy, Kaveri Precision Tools and Deccan Solar Glass are open now. Check GMP and bid before the cut-off.', target: 'all', status: 'sent', delivered: 1284, failed: 17, at: ago(now, 3 * H) },
    { key: 'push-2', title: 'Kaveri Precision Tools closes today', body: 'Bidding closes at 5 PM. Approve your UPI mandate to confirm your bid.', target: `ipo:${id('kave')}`, status: 'sent', delivered: 412, failed: 3, at: ago(now, 5 * H) },
    { key: 'push-3', title: 'Indus Medtech allotment is out', body: 'Check every saved PAN in the Allotment tab to see if you got shares.', target: `ipo:${id('indu')}`, status: 'sent', delivered: 968, failed: 11, at: ago(now, 1 * D + 2 * H) },
    { key: 'push-4', title: 'Nimbus Payments: dates announced', body: 'Price band ₹410–432, lot of 34 shares. Add it to your watchlist to get a reminder when bidding opens.', target: 'all', status: 'sent', delivered: 1251, failed: 22, at: ago(now, 2 * D + 4 * H) },
    { key: 'push-5', title: 'Sahyadri Agro listed at ₹167.20', body: 'Listing gain of 52% over the upper price band. See the full listing day summary.', target: `ipo:${id('sahy')}`, status: 'sent', delivered: 377, failed: 2, at: ago(now, 3 * D + 1 * H) },
  ].map(({ key, at, ...m }) => ({ id: demoUuid(key), ...m, scheduledAt: null, createdAt: at }));

  const sync = [
    { key: 'sync-1', trigger: 'schedule', mode: 'light', status: 'ok', fetched: 9, added: 0, updated: 9, skipped: 0, ms: 1840, at: ago(now, 40), message: '' },
    { key: 'sync-2', trigger: 'schedule', mode: 'light', status: 'ok', fetched: 9, added: 0, updated: 8, skipped: 1, ms: 2115, at: ago(now, 2 * H + 40), message: '' },
    { key: 'sync-3', trigger: 'manual', mode: 'full', status: 'ok', fetched: 18, added: 2, updated: 16, skipped: 1, ms: 6420, at: ago(now, 5 * H + 12), message: '' },
    { key: 'sync-4', trigger: 'schedule', mode: 'full', status: 'error', fetched: 0, added: 0, updated: 0, skipped: 0, ms: 30012, at: ago(now, 1 * D + 30), message: 'Provider request timed out after 30 s' },
    { key: 'sync-5', trigger: 'schedule', mode: 'full', status: 'ok', fetched: 16, added: 1, updated: 15, skipped: 0, ms: 5987, at: ago(now, 1 * D + 6 * H), message: '' },
    { key: 'sync-6', trigger: 'schedule', mode: 'light', status: 'ok', fetched: 8, added: 0, updated: 8, skipped: 0, ms: 1702, at: ago(now, 2 * D + 3 * H), message: '' },
  ].map((s) => ({
    id: demoUuid(s.key), ts: s.at, source: 'demo', trigger: s.trigger, mode: s.mode, status: s.status, fetched: s.fetched, added: s.added,
    updated: s.updated, skippedLocked: s.skipped, durationMs: s.ms, message: s.message || 'Demo data (tools/seed.js)',
  }));

  const audit = [
    { at: ago(now, 40), action: 'sync', target: 'light · schedule', detail: 'ok: fetched 9, added 0, updated 9, locked skips 0' },
    { at: ago(now, 3 * H), action: 'push', target: 'all', detail: 'sent: 3 IPOs open for bidding' },
    { at: ago(now, 4 * H), action: 'gmp_update', target: 'Aravalli Green Energy', detail: '61 → 64' },
    { at: ago(now, 5 * H), action: 'push', target: `ipo:${id('kave')}`, detail: 'sent: Kaveri Precision Tools closes today' },
    { at: ago(now, 5 * H + 12), action: 'sync', target: 'full · manual', detail: 'ok: fetched 18, added 2, updated 16, locked skips 1' },
    { at: ago(now, 7 * H), action: 'ipo_update', target: 'Indus Medtech', detail: 'Changed subs' },
    { at: ago(now, 1 * D + 2 * H), action: 'push', target: `ipo:${id('indu')}`, detail: 'sent: Indus Medtech allotment is out' },
    { at: ago(now, 1 * D + 5 * H), action: 'gmp_update', target: 'Nimbus Payments', detail: '91 → 95' },
    { at: ago(now, 2 * D + 1 * H), action: 'ipo_create', target: 'Vistara Chem Labs', detail: 'Mainboard · ₹276–290' },
    { at: ago(now, 2 * D + 4 * H), action: 'push', target: 'all', detail: 'sent: Nimbus Payments: dates announced' },
    { at: ago(now, 3 * D), action: 'ipo_update', target: 'Sahyadri Agro', detail: 'Changed listingPrice' },
    { at: ago(now, 4 * D), action: 'ipo_create', target: 'Ujjwal EV Components', detail: 'SME · ₹61–64' },
  ].map((a) => ({ ts: a.at, actor: DEMO_ACTOR, action: a.action, target: a.target, detail: a.detail }));

  const devices = [
    { key: 'device-1', watch: ['arav', 'nimb', 'indu'], seen: ago(now, 12) },
    { key: 'device-2', watch: ['kave', 'decc'], seen: ago(now, 2 * H) },
    { key: 'device-3', watch: ['saff'], seen: ago(now, 1 * D + 3 * H) },
    { key: 'device-4', watch: [], seen: ago(now, 3 * D) },
  ].map((d) => ({ id: demoUuid(d.key), lastSeen: d.seen, watchlist: d.watch.map(id) }));

  return { push, sync, audit, devices, lastSync: { at: sync.find((s) => s.status === 'ok').ts.toISOString(), mode: 'light', source: 'demo' } };
}

/** Seeding is for dev/UAT only (plan §2: "never runs in production"); there is no override. Pure. */
export function seedAllowed(env = process.env) {
  if (env.NODE_ENV !== 'production') return { ok: true };
  return { ok: false, reason: 'Refusing to seed demo data when NODE_ENV=production (dev/UAT only).' };
}
