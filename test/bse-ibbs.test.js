import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { ibbsConfig, ibbsStatus, isPrivateIPv4, maskId, missingSettings, tcpProbe, checkConnectivity } from '../lib/bse-ibbs.js';

const ENV = {
  BSE_IBBS_ENABLED: '1', BSE_IBBS_MEMBER_ID: '325', BSE_IBBS_ID: 'ABCDEFGHIJ', BSE_IBBS_API_LOGIN_ID: '1234567API1',
  BSE_IBBS_API_PASSWORD: 'secret-pw', BSE_IBBS_REMOTE_HOST: '10.1.2.3', BSE_IBBS_REMOTE_PORT: '1000',
};

test('config parses ports and never keeps the password', () => {
  const c = ibbsConfig(ENV);
  assert.equal(c.remotePort, 1000);
  assert.equal(c.apiPasswordSet, true);
  assert.ok(!JSON.stringify(c).includes('secret-pw'));
  assert.equal(ibbsConfig({ BSE_IBBS_REMOTE_PORT: 'x' }).remotePort, null);
});

test('status masks ids, hides password, flags private address', () => {
  const s = ibbsStatus(ENV);
  assert.equal(s.configured, true);
  assert.equal(s.remoteIsPrivate, true);
  assert.equal(s.ibbsId, 'ABC•••••IJ');
  assert.ok(!JSON.stringify(s).includes('secret-pw'));
  assert.ok(!JSON.stringify(s).includes('1234567API1'));
});

test('missing settings listed', () => {
  assert.deepEqual(missingSettings(ibbsConfig({})).length, 6);
  assert.deepEqual(missingSettings(ibbsConfig(ENV)), []);
});

test('private IPv4 detection and masking', () => {
  for (const ip of ['10.1.101.254', '192.168.1.1', '172.16.0.1', '127.0.0.1']) assert.equal(isPrivateIPv4(ip), true, ip);
  for (const ip of ['13.232.152.220', '172.32.0.1', 'ibbs.bseindia.com']) assert.equal(isPrivateIPv4(ip), false, ip);
  assert.equal(maskId(''), '');
  assert.equal(maskId('325'), '•••');
});

test('tcpProbe succeeds against a local listener and fails on a closed port', async () => {
  const srv = net.createServer((s) => s.end());
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  assert.equal((await tcpProbe('127.0.0.1', port)).ok, true);
  srv.close();
  await new Promise((r) => srv.once('close', r));
  assert.equal((await tcpProbe('127.0.0.1', port, 1000)).ok, false);
  assert.equal((await tcpProbe('', 0)).ok, false);
});

test('checkConnectivity verdicts', async () => {
  const down = { tcpProbe: async () => ({ ok: false, error: 'ETIMEDOUT', ms: 1 }), httpProbe: async () => ({ ok: true, status: 200, ms: 1 }) };
  const up = { ...down, tcpProbe: async () => ({ ok: true, ms: 1 }) };
  assert.match((await checkConnectivity(ENV, down)).verdict, /leased line or VPN/);
  assert.match((await checkConnectivity({ ...ENV, BSE_IBBS_REMOTE_HOST: '1.2.3.4' }, down)).verdict, /whitelist/);
  assert.match((await checkConnectivity(ENV, up)).verdict, /can reach/);
  assert.match((await checkConnectivity({}, down)).verdict, /not set/);
});
