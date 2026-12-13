// Loads settings from a .env file into process.env WITHOUT overriding values that are
// already set (PM2 / the shell win). The deploy symlinks the shared .env into the release
// folder, so the default path is ./.env. Skipped when NODE_ENV=test so tests and
// tools/simulate.js only use the values they pass in themselves.
import fs from 'node:fs';
import path from 'node:path';

export function parseEnv(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
      const dq = v.startsWith('"');
      v = v.slice(1, -1);
      if (dq) v = v.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else {
      const hash = v.indexOf(' #');
      if (hash >= 0) v = v.slice(0, hash);
      v = v.trim();
    }
    out[m[1]] = v;
  }
  return out;
}

let loaded = false;
export function loadEnv() {
  if (loaded) return;
  loaded = true;
  if (process.env.NODE_ENV === 'test') return;
  const file = process.env.ENV_FILE || path.join(process.cwd(), '.env');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  const vars = parseEnv(text);
  for (const [k, v] of Object.entries(vars)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }
}

export const isProduction = () => process.env.NODE_ENV === 'production';
