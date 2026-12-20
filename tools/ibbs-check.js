// Checks whether this server can reach BSE iBBS, using the BSE_IBBS_* settings in .env.
// Usage (on the server, in the app folder):  node tools/ibbs-check.js
// Sends no login id or password; it only opens a TCP connection and loads the public login page.
import { loadEnv } from '../lib/env.js';
import { checkConnectivity } from '../lib/bse-ibbs.js';

loadEnv();
const r = await checkConnectivity(process.env);
const line = (label, p) => console.log(`${label.padEnd(22)} ${p ? (p.ok ? 'OK' : 'FAIL') + (p.status ? ` HTTP ${p.status}` : '') + (p.error ? ` (${p.error})` : '') + ` ${p.ms}ms` : 'not set'}`);
console.log(`BSE iBBS server        ${r.status.remote || 'not set'}${r.status.remoteIsPrivate ? '  [private BSE network address]' : ''}`);
line('  TCP connect', r.exchange);
line(`IML gateway ${r.status.iml || ''}`.trim(), r.iml);
line(`Web ${r.status.webUrl}`, r.web);
if (r.status.missing.length) console.log(`Missing settings: ${r.status.missing.join(', ')}`);
console.log(`\n${r.verdict}`);
process.exitCode = r.exchange.ok ? 0 : 1;
