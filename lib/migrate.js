// Runs db/migrations/*.sql in name order and records each in schema_migrations.
// Idempotent: applied files are skipped. Each file runs in its own transaction unless its
// first line contains "-- no-transaction" (needed for CREATE INDEX CONCURRENTLY).
// Usage: npm run migrate   (reads DATABASE_URL)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadEnv } from './env.js';
import { log } from './log.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
const LOCK_ID = 1200;

export function listMigrations(dir = DIR) {
  return fs.readdirSync(dir).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/i.test(f)).sort()
    .map((f) => ({ id: f.replace(/\.sql$/, ''), file: path.join(dir, f) }));
}

/** pool: a lib/db.js Pool. Returns the list of migration ids applied in this run. */
export async function migrate(pool, { dir = DIR } = {}) {
  const c = await pool.connect();
  const applied = [];
  try {
    await c.query('SET statement_timeout = 0');
    await c.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    try {
      await c.simple('CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      const done = new Set((await c.query('SELECT id FROM schema_migrations')).rows.map((r) => r.id));
      for (const m of listMigrations(dir)) {
        if (done.has(m.id)) continue;
        const sql = fs.readFileSync(m.file, 'utf8');
        const noTx = /^--\s*no-transaction/i.test(sql.split('\n')[0] || '');
        if (noTx) {
          await c.simple(sql);
          await c.query('INSERT INTO schema_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING', [m.id]);
        } else {
          await c.simple('BEGIN');
          try {
            await c.simple(sql);
            await c.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
            await c.simple('COMMIT');
          } catch (err) {
            try { await c.simple('ROLLBACK'); } catch { /* ignore */ }
            err.message = `Migration ${m.id} failed: ${err.message}`;
            throw err;
          }
        }
        applied.push(m.id);
        log.info('migration applied', { id: m.id });
      }
    } finally {
      try { await c.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]); await c.query('RESET statement_timeout'); } catch { /* ignore */ }
    }
  } finally {
    pool.release(c);
  }
  return applied;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  loadEnv();
  const db = await import('./db.js');
  try {
    const applied = await migrate(db.getPool());
    log.info('migrations complete', { applied: applied.length });
    await db.closePool();
    process.exit(0);
  } catch (err) {
    log.error('migrate failed', { err });
    await db.closePool().catch(() => {});
    process.exit(1);
  }
}
