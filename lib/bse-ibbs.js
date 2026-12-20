// BSE iBBS (Internet Based Book Building System) connector: configuration + connectivity checks.
//
// iBBS is BSE's bidding platform for IPOs / OFS. Access is per trading member (here via JM Financial)
// and comes in two parts:
//   1. Web login  (BSE_IBBS_WEB_URL, BSE_IBBS_USER_LOGIN_ID) - the browser screen at ibbs.bseindia.com.
//   2. API / IML  (BSE_IBBS_REMOTE_HOST:PORT, BSE_IBBS_API_LOGIN_ID, BSE_IBBS_ID, BSE_IBBS_MEMBER_ID) -
//      BSE's "BBS IML" gateway connects to the exchange server, and our app talks to that gateway on
//      BSE_IBBS_IML_HOST:BSE_IBBS_IML_PORT.
//
// The exchange server address BSE gave (10.x.x.x) is a PRIVATE network address: it is reachable only over
// BSE's leased line / VPN, not over the public internet. checkConnectivity() tells the admin whether
// this server can actually reach it, without sending any credentials.
//
// The bid message format is in BSE's iBBS API / IML manual, which BSE gives to members on request; it is not
// public. Bid placement is deliberately NOT implemented until that manual is in hand.
//
// Secrets: passwords are read from the environment (server .env only) and are never logged, returned by
// the API, or written to the database.
import net from 'node:net';

const DEFAULT_WEB_URL = 'https://ibbs.bseindia.com/';

const str = (v) => String(v ?? '').trim();

function port(v) {
  const n = parseInt(str(v), 10);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

/** Reads BSE_IBBS_* settings. Pure. Passwords are kept only as "set / not set". */
export function ibbsConfig(env = process.env) {
  return {
    enabled: str(env.BSE_IBBS_ENABLED) === '1',
    memberId: str(env.BSE_IBBS_MEMBER_ID),
    ibbsId: str(env.BSE_IBBS_ID),
    apiLoginId: str(env.BSE_IBBS_API_LOGIN_ID),
    apiPasswordSet: str(env.BSE_IBBS_API_PASSWORD) !== '',
    userLoginId: str(env.BSE_IBBS_USER_LOGIN_ID),
    remoteHost: str(env.BSE_IBBS_REMOTE_HOST),
    remotePort: port(env.BSE_IBBS_REMOTE_PORT),
    imlHost: str(env.BSE_IBBS_IML_HOST),
    imlPort: port(env.BSE_IBBS_IML_PORT),
    webUrl: str(env.BSE_IBBS_WEB_URL) || DEFAULT_WEB_URL,
  };
}

/** Names of settings still missing for an API connection. Pure. */
export function missingSettings(cfg) {
  const need = [
    ['BSE_IBBS_MEMBER_ID', cfg.memberId],
    ['BSE_IBBS_ID', cfg.ibbsId],
    ['BSE_IBBS_API_LOGIN_ID', cfg.apiLoginId],
    ['BSE_IBBS_API_PASSWORD', cfg.apiPasswordSet],
    ['BSE_IBBS_REMOTE_HOST', cfg.remoteHost],
    ['BSE_IBBS_REMOTE_PORT', cfg.remotePort],
  ];
  return need.filter(([, v]) => !v).map(([k]) => k);
}

/** True for RFC 1918 / loopback / link-local IPv4 addresses (not routable on the internet). Pure. */
export function isPrivateIPv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(str(host));
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Masks an id for display: keeps the first 3 and last 2 characters. Pure. */
export function maskId(v) {
  const s = str(v);
  if (!s) return '';
  if (s.length <= 5) return '•'.repeat(s.length);
  return s.slice(0, 3) + '•'.repeat(s.length - 5) + s.slice(-2);
}

/** Safe view for the back office: no passwords, ids masked. Pure. */
export function ibbsStatus(env = process.env) {
  const cfg = ibbsConfig(env);
  const missing = missingSettings(cfg);
  return {
    enabled: cfg.enabled,
    configured: missing.length === 0,
    missing,
    memberId: cfg.memberId,
    ibbsId: maskId(cfg.ibbsId),
    apiLoginId: maskId(cfg.apiLoginId),
    apiPasswordSet: cfg.apiPasswordSet,
    remote: cfg.remoteHost && cfg.remotePort ? `${cfg.remoteHost}:${cfg.remotePort}` : null,
    remoteIsPrivate: isPrivateIPv4(cfg.remoteHost),
    iml: cfg.imlHost && cfg.imlPort ? `${cfg.imlHost}:${cfg.imlPort}` : null,
    webUrl: cfg.webUrl,
    bidding: 'not_implemented',
    note: isPrivateIPv4(cfg.remoteHost)
      ? 'The BSE server address is on a private network. This server can reach it only through a BSE leased line or VPN.'
      : null,
  };
}

/** Opens (and immediately closes) a TCP connection. Sends no data. */
export function tcpProbe(host, portNo, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const started = Date.now();
    if (!host || !portNo) { resolve({ ok: false, error: 'not configured' }); return; }
    const sock = net.connect({ host, port: portNo });
    const done = (res) => { sock.removeAllListeners(); sock.destroy(); resolve({ ...res, ms: Date.now() - started }); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done({ ok: true }));
    sock.once('timeout', () => done({ ok: false, error: `no answer within ${Math.round(timeoutMs / 1000)}s` }));
    sock.once('error', (e) => done({ ok: false, error: e.code || e.message }));
  });
}

/** GET of the iBBS web login page (no credentials). */
export async function httpProbe(url, timeoutMs = 10000) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: ctrl.signal });
    return { ok: res.status < 500, status: res.status, ms: Date.now() - started };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'timed out' : (e.cause?.code || e.message), ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

/** Runs the connectivity checks. Never sends a login id or password anywhere. */
export async function checkConnectivity(env = process.env, probes = { tcpProbe, httpProbe }) {
  const cfg = ibbsConfig(env);
  const [exchange, iml, web] = await Promise.all([
    probes.tcpProbe(cfg.remoteHost, cfg.remotePort),
    cfg.imlHost && cfg.imlPort ? probes.tcpProbe(cfg.imlHost, cfg.imlPort, 3000) : Promise.resolve(null),
    probes.httpProbe(cfg.webUrl),
  ]);
  let verdict;
  if (!cfg.remoteHost || !cfg.remotePort) verdict = 'BSE server address is not set (BSE_IBBS_REMOTE_HOST / BSE_IBBS_REMOTE_PORT).';
  else if (exchange.ok) verdict = 'This server can reach the BSE iBBS server.';
  else if (isPrivateIPv4(cfg.remoteHost)) verdict = 'Cannot reach the BSE iBBS server. Its address is on BSE\'s private network, so this server needs a BSE leased line or VPN (ask JM Financial / BSE).';
  else verdict = 'Cannot reach the BSE iBBS server. Ask BSE / JM Financial to whitelist this server\'s IP.';
  return { at: new Date().toISOString(), exchange, iml, web, verdict, status: ibbsStatus(env) };
}
