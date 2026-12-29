// One-off BSE iBBS connection check, run on the whitelisted server. Needs nothing else from the app:
// no database, no saved settings, no restart, and it stores nothing.
//
// Usage (from the app folder, or from a folder holding tools/ and lib/bse.js):
//   node tools/bse-check.js [production|uat]
// It asks for member code, API login id, iBBS id, password, checksum key and salt rounds.
// Secrets are typed without echo and are never written to disk or printed.
//
// What it does: logs in to BSE's bidding (order) service and logs out, then logs in to the message
// service, reads the list of open issues, and logs out. It places no bid and changes no password.
import readline from 'node:readline';
import { bseSession, BSE_URLS, BseError, CHECKSUM_ROUNDS } from '../lib/bse.js';

const env = (process.argv[2] || 'production').toLowerCase();
if (!BSE_URLS[env]) { console.error('Use: node tools/bse-check.js [production|uat]'); process.exit(2); }

function ask(q, { secret = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (secret) {
      rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(q); };
    }
    rl.question(q, (a) => { rl.close(); if (secret) process.stdout.write('\n'); resolve(a.trim()); });
  });
}

const cfg = {
  member: await ask('Member code: '),
  loginId: await ask('API login id: '),
  ibbsId: await ask('iBBS id: '),
  password: await ask('API password (hidden): ', { secret: true }),
  checksumKey: await ask('Checksum key (hidden): ', { secret: true }),
  checksumRounds: Number(await ask(`Checksum salt rounds (Enter = ${CHECKSUM_ROUNDS[env]}): `)) || CHECKSUM_ROUNDS[env],
};

let failed = false;
async function step(label, fn) {
  const t = Date.now();
  try {
    const r = await fn();
    console.log(`OK    ${label}${r ? ` · ${r}` : ''} (${Date.now() - t} ms)`);
    return true;
  } catch (e) {
    failed = true;
    console.log(`FAIL  ${label} · ${e instanceof BseError ? e.message : e.message || e}${e.code ? ` [${e.code}]` : ''}`);
    return false;
  }
}

console.log(`\nBSE ${env}`);
for (const [service, base] of [['Bidding (order)', BSE_URLS[env].order], ['Message', BSE_URLS[env].message]]) {
  console.log(`\n${service}: ${base}`);
  const s = bseSession({ ...cfg, baseUrl: base });
  const ok = await step('login', async () => { const r = await s.login(); return [r.branchCode && `branch ${r.branchCode}`, r.message].filter(Boolean).join(', '); });
  if (ok && service === 'Message') await step('open issues', async () => `${(await s.openIssues()).length} issue(s)`);
  if (ok) await step('logout', async () => { await s.logout(); return ''; });
}
console.log(failed ? '\nSome steps failed (see above).' : '\nAll steps passed.');
process.exitCode = failed ? 1 : 0;
