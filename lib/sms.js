// MSG91 connector for OTP SMS (fetch, no packages).
// Only sends for real when NODE_ENV=production AND MSG91_AUTHKEY + MSG91_TEMPLATE_ID are set.
// Otherwise it only logs that a code was issued (never the code or the full phone number).
import { log } from './log.js';

export const isConfigured = (env = process.env) => Boolean(env.MSG91_AUTHKEY && env.MSG91_TEMPLATE_ID);
export const willSend = (env = process.env) => env.NODE_ENV === 'production' && isConfigured(env);
/**
 * Whether the login screen may show the OTP (devCode). Always outside production. In production only
 * while testing: OTP_SHOW_ON_SCREEN=1 AND real SMS is not configured. Setting the MSG91 keys turns it
 * off by itself. While on, anyone can sign in as any phone number: never leave it on for real users.
 */
export const showOtpOnScreen = (env = process.env) =>
  env.NODE_ENV !== 'production' || (env.OTP_SHOW_ON_SCREEN === '1' && !willSend(env));

const mask = (phone) => String(phone).slice(0, 2) + '•••••' + String(phone).slice(-3);

/** phone: normalized 10 digits. Returns { sent: boolean }. Never throws. */
export async function sendOtp(phone, code, env = process.env) {
  if (!willSend(env)) {
    log.info('otp issued (not sent: SMS disabled outside production or not configured)', { phone: mask(phone) });
    return { sent: false };
  }
  const url = new URL('https://control.msg91.com/api/v5/otp');
  url.searchParams.set('template_id', env.MSG91_TEMPLATE_ID);
  url.searchParams.set('mobile', '91' + phone);
  url.searchParams.set('otp', code);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { authkey: env.MSG91_AUTHKEY, accept: 'application/json', 'content-type': 'application/json' },
      body: '{}',
      signal: ctrl.signal,
    });
    if (!res.ok) {
      log.warn('msg91 send failed', { status: res.status, phone: mask(phone) });
      return { sent: false };
    }
    log.info('otp sent', { phone: mask(phone) });
    return { sent: true };
  } catch (err) {
    log.warn('msg91 send failed', { err: err.name === 'AbortError' ? 'timeout' : err.message, phone: mask(phone) });
    return { sent: false };
  } finally {
    clearTimeout(timer);
  }
}
