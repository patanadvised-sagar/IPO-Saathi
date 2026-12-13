#!/usr/bin/env node
// tools/seed.js — loads the demo dataset (lib/demo-data.js) for dev/UAT screens.
// Usage:  npm run seed            (reads DATABASE_URL; run `npm run migrate` first)
// Never runs when NODE_ENV=production. Insert-only and idempotent: IPOs whose slug already
// exists are kept untouched (admin edits survive a re-run); other rows use stable ids.
// Never updates, deletes or truncates. Dates are relative to today in IST (TODAY_OVERRIDE is respected outside production).
import { loadEnv } from '../lib/env.js';

loadEnv();

const { seedAllowed } = await import('../lib/demo-data.js');
const args = process.argv.slice(2);
if (args.length) {
  process.stderr.write(`Unknown option: ${args.join(' ')}\nUsage: node tools/seed.js\n`);
  process.exit(2);
}
const allowed = seedAllowed(process.env);
if (!allowed.ok) {
  process.stderr.write(allowed.reason + '\n');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  process.stderr.write('DATABASE_URL is not set. Set it (name only in env.template) and run `npm run migrate` first.\n');
  process.exit(1);
}

const db = await import('../lib/db.js');
const core = await import('../lib/core.js');
try {
  const r = await core.seedDemo({ actor: 'seed-script' });
  process.stdout.write(
    `Demo data seeded for ${r.today}: IPOs added ${r.added}, kept ${r.kept} existing (unchanged); ` +
    `push +${r.push}, sync logs +${r.sync}, devices +${r.devices}, audit +${r.audit}.\n`,
  );
  await db.closePool();
  process.exit(0);
} catch (err) {
  process.stderr.write(`Seed failed: ${err && err.message ? err.message : err}\n`);
  await db.closePool().catch(() => {});
  process.exit(1);
}
