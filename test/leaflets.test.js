// Partner profile and IPO leaflets. The database part runs only with TEST_DATABASE_URL set to an EMPTY throwaway database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { leafletOf, missingOf, validateLeaflet } from '../lib/leaflets.js';
import { validateProfile, brandOf } from '../lib/partner-profile.js';

const IPO = { id: 'demo', name: 'Demo Limited', type: 'Mainboard', exch: 'NSE · BSE', priceLow: 90, priceHigh: 100, lot: 150, sizeCr: 100, open: '2027-01-04', close: '2027-01-06', allot: '2027-01-07', list: '2027-01-11', leadManagers: '', registrar: 'Demo Registrar', logo: null, details: {} };

test('leaflet: size comes from the share counts, and missing details are named', () => {
  const l = leafletOf(IPO, { fresh_shares: '5000000', ofs_shares: '5000000' }, '2027-01-05');
  assert.equal(l.sizeLow, 90); assert.equal(l.sizeHigh, 100); assert.equal(l.exch, 'NSE & BSE');
  assert.deepEqual(l.missing, ['logo', 'lead managers']);
  assert.deepEqual(l.categories[0], { key: 'retail', shares: 150, amount: 15000 });
  assert.equal(l.reservation, null);
  assert.deepEqual(missingOf({ logoUrl: '/x', leadManagers: 'A', sizeLow: 1 }), []);
});

test('leaflet form: checks shares and the offer ratio, leaves absent keys alone', () => {
  assert.deepEqual(validateLeaflet({}).value, {});
  assert.equal(validateLeaflet({ freshShares: '1,00,000' }).value.freshShares, 100000);
  assert.ok(validateLeaflet({ freshShares: '1.5' }).fields.freshShares);
  assert.ok(validateLeaflet({ qib: 50, nii: 40, retail: 35 }).fields.retail);
  assert.ok(validateLeaflet({ qib: 50 }).fields.nii);
  assert.ok(validateLeaflet({ logo: '../../etc/passwd' }).fields.logo);
});

test('profile: bad values are refused, login and bank details are never accepted', () => {
  assert.ok(Object.keys(validateProfile({ brandPhone: '123' }).fields).length);
  assert.ok(Object.keys(validateProfile({ logo: '../x.png' }).fields).length);
  const v = validateProfile({ city: 'Demo City', pan: 'AAAPA1234A', bankAcc: '1', phone: '9000000009', status: 'active' });
  assert.ok(v.ok); assert.ok(!/AAAPA1234A|9000000009/.test(JSON.stringify(v)));
});

const URL_ = process.env.TEST_DATABASE_URL;
test('publish → partner → share, on a real database', { skip: !URL_ && 'TEST_DATABASE_URL not set' }, async (t) => {
  process.env.DATABASE_URL = URL_; process.env.PAN_ENC_KEY ||= Buffer.alloc(32, 7).toString('base64');
  const db = await import('../lib/db.js'); const { migrate } = await import('../lib/migrate.js');
  const L = await import('../lib/leaflets.js'); const P = await import('../lib/partner-profile.js'); const { todayIST, addDays } = await import('../lib/dates.js');
  t.after(() => db.closePool()); await migrate(db.getPool());
  const a = '00000000-0000-4000-8000-0000000000a1'; const z = '00000000-0000-4000-8000-0000000000a2'; const d = todayIST();
  await db.query("INSERT INTO brokers (id, code, name, firm, phone, status) VALUES ($1,'LEAF01','Demo','Demo Broking (test)','9000000011','active'), ($2,'LEAF02','Demo','Demo Two (test)','9000000012','suspended')", [a, z]);
  await db.query(`INSERT INTO ipos (id, slug, name, type, exch, price_low, price_high, lot, open_date, close_date, allot_date, list_date, details)
    VALUES ('leaf','leaf','Leaf Limited','Mainboard','NSE · BSE',90,100,150,$1,$2,$3,$4,'{"reservation":{"employee":2}}')`, [d, addDays(d, 2), addDays(d, 3), addDays(d, 5)]);
  await assert.rejects(L.adminPublish('leaf', { published: true }, 'x'), /logo/);
  const logo = `${'a'.repeat(32)}.png`; const saved = (b) => L.adminSave('leaf', b, 'x');
  const first = await saved({ logo, leadManagers: 'Demo Capital', freshShares: 5000000, ofsShares: 5000000, faceValue: 10, qib: 50, nii: 15, retail: 35 }).catch((e) => { assert.fail(JSON.stringify(e.fields || e.message)); });
  assert.deepEqual(first.leaflet.missing, []); assert.equal(first.leaflet.sizeHigh, 100);
  assert.equal((await db.one("SELECT details FROM ipos WHERE id='leaf'")).details.reservation.employee, 2, 'other reservation kept');
  await assert.rejects(L.adminPublish('leaf', { published: true }, 'x'), /legal line/);
  await L.putSettings({ legal: 'Demo legal line' }, 'x');
  assert.equal((await L.partnerList(a)).leaflets.length, 0);
  await L.adminPublish('leaf', { published: true }, 'x');
  const seen = await L.partnerList(a); assert.equal(seen.leaflets.length, 1); assert.equal(seen.leaflets[0].partners, undefined);
  await assert.rejects(L.partnerList(z), 'a suspended partner sees nothing');
  await assert.rejects(saved({ logo: '' }), /Take it down/); assert.equal((await L.adminGet('leaf')).leaflet.logo, logo, 'rolled back');
  await L.partnerShared(a, 'leaf', { kind: 'jpg' }); await L.partnerShared(a, 'leaf', { kind: 'jpg' });
  await assert.rejects(L.partnerShared(a, 'leaf', { kind: 'jpg = 9' }), /Unknown/);
  assert.equal((await db.one('SELECT jpg FROM leaflet_shares')).jpg, 2); assert.equal((await L.adminGet('leaf')).leaflet.partners, 1);
  await L.adminPublish('leaf', { published: false }, 'x'); assert.equal((await L.partnerList(a)).leaflets.length, 0);
  await L.putSettings({ autoPublish: true }, 'x'); assert.equal(await L.autoPublish(), 0, 'taken down by hand stays down');
  await P.partnerSaveProfile(a, { brandName: 'Demo Brand', brandPhone: '9000000099', pan: 'AAAPA1234A' });
  const p = (await P.adminProfile(a)).profile; assert.equal(p.brand.name, 'Demo Brand'); assert.equal(p.savedBy, 'partner');
  assert.equal((await db.one('SELECT pan_enc FROM brokers WHERE id=$1', [a]).catch(() => ({ pan_enc: null }))).pan_enc, null);
});
