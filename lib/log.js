// JSON-lines logger. Never pass PAN, full phone numbers, OTP codes or secrets in here.
// Use maskPhone() from lib/core.js for phones.

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel = () => LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? 20;

// Extra safety net: anything that looks like a PAN or a 10-digit Indian mobile is redacted.
const PAN_RE = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g;
const PHONE_RE = /(?<!\d)(?:\+?91)?[6-9]\d{9}(?!\d)/g;
export function redact(s) {
  return String(s).replace(PAN_RE, '[pan]').replace(PHONE_RE, '[phone]');
}

function write(level, msg, fields) {
  if (LEVELS[level] < minLevel()) return;
  const rec = { t: new Date().toISOString(), level, msg: redact(msg) };
  if (fields) {
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) continue;
      if (v instanceof Error) {
        rec[k] = redact(v.message);
        if (v.code) rec[k + 'Code'] = v.code;
        if (level === 'error' && v.stack) rec.stack = redact(v.stack.split('\n').slice(0, 6).join(' | '));
      } else if (typeof v === 'string') rec[k] = redact(v);
      else rec[k] = v;
    }
  }
  const line = JSON.stringify(rec) + '\n';
  if (LEVELS[level] >= LEVELS.warn) process.stderr.write(line);
  else process.stdout.write(line);
}

export const log = {
  debug: (msg, f) => write('debug', msg, f),
  info: (msg, f) => write('info', msg, f),
  warn: (msg, f) => write('warn', msg, f),
  error: (msg, f) => write('error', msg, f),
};
