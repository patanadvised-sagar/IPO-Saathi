// Allotment lookup connector. Phase 1 = the prototype's deterministic mock (backend/server.py
// mock_allotment): h = sha256(`${pan}:${ipoId}`) as a big integer; allotted = h % 100 < 45;
// lots = allotted ? h % 2 + 1 : 0. A real registrar lookup replaces checkAllotment() later.
import crypto from 'node:crypto';

export const name = 'mock';

export function mockAllotment(pan, ipoId) {
  const h = BigInt('0x' + crypto.createHash('sha256').update(`${pan}:${ipoId}`, 'utf8').digest('hex'));
  const allotted = h % 100n < 45n;
  const lots = allotted ? Number(h % 2n) + 1 : 0;
  return { allotted, lots };
}

/** pan: full PAN (decrypted only in memory, never logged). → Promise<{ allotted, lots }> */
export async function checkAllotment(pan, ipoId) {
  return mockAllotment(pan, ipoId);
}
