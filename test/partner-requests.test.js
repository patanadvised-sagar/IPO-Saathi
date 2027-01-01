// Partner sign-up and approval. The database part runs only with TEST_DATABASE_URL set to an EMPTY throwaway database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRequest } from '../lib/partner-requests.js';
import { tenDigits } from '../public/js/kit.js';

const FORM = { bizType: 'Individual', firm: 'Demo Partner (test)', name: 'Demo Person', email: 'demo@example.com', regNo: 'DEMO-AP-1', pan: 'AAAPA1234A', gstin: '', addr: '1 Demo Road', city: 'Demo City', state: 'Gujarat', pincode: '380001', bankName: 'Demo Bank', bankAcc: '123456789012', ifsc: 'DEMO0000001', agree: true };

test('sign-up form: needed details, PAN and GSTIN must match, nothing else gets in', () => {
  assert.ok(validateRequest(FORM, '9000000001').ok);
  assert.deepEqual(Object.keys(validateRequest({}, '9000000001').fields).sort(), ['addr', 'agree', 'bizType', 'city', 'email', 'firm', 'name', 'pan', 'pincode', 'regNo', 'state']);
  assert.ok(validateRequest({ ...FORM, gstin: '24AAAPB1234A1Z5' }, '9000000001').fields.gstin);
  assert.ok(validateRequest({ ...FORM, gstin: '24AAAPA1234A1Z5' }, '9000000001').ok);
  assert.ok(validateRequest({ ...FORM, pan: '' }, '9000000001', { pan_enc: 'x' }).ok);
  const v = validateRequest({ ...FORM, status: 'suspended', code: 'FREE01', phone: '9000000009', logo: 'x.png', firm: 'A\u0000B' }, '9000000001').value;
  assert.equal(v.status, 'active'); assert.equal(v.code, null); assert.equal(v.phone, '9000000001'); assert.equal(v.firm, 'A B'); assert.ok(!('logo' in v.profile));
});

test('mobile fields keep ten digits', () => {
  for (const [a, b] of [['98765 43210', '9876543210'], ['+91 98765-43210', '9876543210'], ['09876543210', '9876543210'], ['98765432109', '9876543210'], ['9187654321', '9187654321'], ['abc12', '12'], ['', '']]) assert.equal(tenDigits(a), b);
});

const URL_ = process.env.TEST_DATABASE_URL;
test('sign up → correction → approval → sign in, on a real database', { skip: !URL_ && 'TEST_DATABASE_URL not set' }, async (t) => {
  process.env.DATABASE_URL = URL_; process.env.PAN_ENC_KEY ||= Buffer.alloc(32, 7).toString('base64'); process.env.SESSION_SECRET ||= 'x'.repeat(40);
  const db = await import('../lib/db.js'); const { migrate } = await import('../lib/migrate.js');
  const R = await import('../lib/partner-requests.js'); const P = await import('../lib/partners.js'); const auth = await import('../lib/auth.js');
  t.after(() => db.closePool()); await migrate(db.getPool());
  const env = { ...process.env, NODE_ENV: 'test' }; const phone = '9000000071'; const sub = `t:${phone}`;
  const signIn = async (signup) => { const o = await P.brokerRequestOtp({ phone, signup }, '1', env); return P.brokerVerifyOtp({ phone, code: o.devCode }, '1', env); };
  await assert.rejects(P.brokerRequestOtp({ phone }, '1', env), { status: 404 });
  const s = await signIn(true); assert.ok(s.applicant); assert.ok(!s.broker);
  assert.equal(await auth.getSession(s.session.token, ['broker']), null, 'an applicant session is never a partner session');
  assert.equal((await R.applicantView(sub)).status, 'new');
  assert.equal((await R.submitRequest(sub, FORM, '1')).status, 'pending');
  await assert.rejects(R.submitRequest(sub, FORM, '1'), { status: 409 });
  const { requests, pending } = await R.adminListRequests(); assert.equal(pending, 1);
  const id = requests[0].id; const full = (await R.adminGetRequest(id)).request;
  assert.equal(full.phoneVerified, false); assert.ok(!JSON.stringify(full).includes(FORM.pan)); assert.ok(!JSON.stringify(full).includes(FORM.bankAcc));
  await assert.rejects(R.adminDecide(id, { action: 'changes', rev: 1 }, 'admin'), { status: 400 });
  await R.adminDecide(id, { action: 'changes', rev: 1, note: 'Fix the city' }, 'admin');
  assert.equal((await R.applicantView(sub)).note, 'Fix the city');
  await R.submitRequest(sub, { ...FORM, city: 'Other City', pan: '', bankAcc: '' }, '1');
  await assert.rejects(R.adminDecide(id, { action: 'approve', rev: 1 }, 'admin'), { status: 409 });
  assert.equal(Number((await db.one('SELECT count(*) AS n FROM brokers WHERE phone = $1', [phone])).n), 0);
  const ok = (await R.adminDecide(id, { action: 'approve', rev: 2, code: 'demo71' }, 'admin')).request;
  assert.equal(ok.brokerCode, 'DEMO71');
  await assert.rejects(R.adminDecide(id, { action: 'reject', rev: 2, note: 'x' }, 'admin'), { status: 409 });
  const b = await db.one('SELECT * FROM brokers WHERE phone = $1', [phone]);
  const { decryptPan, decrypt } = await import('../lib/crypto-pan.js');
  assert.equal(decryptPan(b.pan_enc), FORM.pan); assert.equal(decrypt(b.bank_acc_enc, 'bank'), FORM.bankAcc);
  assert.equal(b.city, 'Other City'); assert.equal(b.profile.bizType, 'Individual');
  assert.equal((await db.one('SELECT pan_enc FROM partner_requests WHERE id = $1', [id])).pan_enc, null);
  assert.equal((await R.applicantView(sub)).code, 'DEMO71');
  assert.equal((await signIn(false)).broker.code, 'DEMO71');
});
