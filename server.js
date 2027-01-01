// IPO Saathi — HTTP server: routing, sessions, CSRF, static files (PWA + back office under the
// secret CRM_PATH), security headers, /api/health, the sync/push scheduler and graceful shutdown.
// Node built-ins only. Business logic lives in lib/core.js.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib/env.js';

loadEnv();

const { log } = await import('./lib/log.js');
const db = await import('./lib/db.js');
const auth = await import('./lib/auth.js');
const core = await import('./lib/core.js');
const partners = await import('./lib/partners.js');
const brokerIpo = await import('./lib/broker-ipo.js');
const profiles = await import('./lib/partner-profile.js');
const requests = await import('./lib/partner-requests.js');
const leaflets = await import('./lib/leaflets.js');
const integrations = await import('./lib/integrations.js');
const nseBids = await import('./lib/nse-bids.js');
const ibbs = await import('./lib/bse-ibbs.js');
const bse = await import('./lib/bse-integration.js');
const routing = await import('./lib/bid-routing.js');
const { migrate } = await import('./lib/migrate.js');
const H = await import('./lib/http.js');
const { isUuid, LOGO_FILE_RE, LOGO_MAX_BYTES } = await import('./lib/validate.js');

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const CRM_DIR = path.join(ROOT, 'crm');
const env = process.env;
const PROD = env.NODE_ENV === 'production';
const SECURE_COOKIES = PROD || env.COOKIE_SECURE === '1';
const CRM = core.crmPathFrom(env);

// ---------------------------------------------------------------------------------------------
// Fail closed on missing / invalid secrets
// ---------------------------------------------------------------------------------------------
const problems = core.startupProblems(env);
if (problems.length) {
  for (const p of problems) log.error('startup check failed', { problem: p });
  process.exit(1);
}
if (env.NODE_ENV !== 'test' && !env.PAN_ENC_KEY) log.warn('PAN_ENC_KEY is not set: saving and checking PANs is disabled');
if (!CRM) log.warn('CRM_PATH is not set (or invalid): the back office is disabled');
if (!db.isConfigured()) log.warn('DATABASE_URL is not set: data routes answer 503, /api/health reports db "down"');

// ---------------------------------------------------------------------------------------------
// Cookies & sessions
// ---------------------------------------------------------------------------------------------
const MEMBER_COOKIE = 'sid';
const ADMIN_COOKIE = 'asid';
const PARTNER_COOKIE = 'bsid';
const memberCookie = (token, maxAgeMs) => H.serializeCookie(MEMBER_COOKIE, token, { path: '/', maxAge: maxAgeMs / 1000, secure: SECURE_COOKIES, sameSite: 'Lax' });
const adminCookie = (token, maxAgeMs) => H.serializeCookie(ADMIN_COOKIE, token, { path: `/${CRM}`, maxAge: maxAgeMs / 1000, secure: SECURE_COOKIES, sameSite: 'Strict' });
const clearMember = (res) => H.appendCookie(res, H.serializeCookie(MEMBER_COOKIE, '', { path: '/', maxAge: 0, secure: SECURE_COOKIES }));
const partnerCookie = (token, maxAgeMs) => H.serializeCookie(PARTNER_COOKIE, token, { path: '/', maxAge: maxAgeMs / 1000, secure: SECURE_COOKIES, sameSite: 'Strict' });
const clearPartner = (res) => H.appendCookie(res, H.serializeCookie(PARTNER_COOKIE, '', { path: '/', maxAge: 0, secure: SECURE_COOKIES, sameSite: 'Strict' }));
const clearAdmin = (res) => H.appendCookie(res, H.serializeCookie(ADMIN_COOKIE, '', { path: `/${CRM}`, maxAge: 0, secure: SECURE_COOKIES, sameSite: 'Strict' }));

/** Loads the session for a cookie (null when absent / invalid / DB down for GETs of public data). */
async function loadSession(token, kinds) {
  if (!token) return null;
  return auth.getSession(token, kinds);
}

function requireCsrf(ctx, session) {
  if (ctx.method === 'GET' || ctx.method === 'HEAD' || !session) return;
  const got = ctx.req.headers['x-csrf-token'];
  if (!auth.csrfMatches(session.csrf, typeof got === 'string' ? got : '')) throw new H.HttpError(403, 'Your session token is out of date. Reload the page and try again.');
}

const needMember = (ctx) => { if (!ctx.member) throw new H.HttpError(401, core.SIGN_IN_REQUIRED); return ctx.member.subject; };
function ownerOf(ctx) {
  if (ctx.member) return `u:${ctx.member.subject}`;
  if (ctx.deviceId) return `d:${ctx.deviceId}`;
  throw new H.HttpError(400, 'Missing X-Device-Id header');
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------
const api = new H.Router();

api.get('/api/health', async () => {
  const ok = db.isConfigured() ? await db.ping(500) : false;
  return { status: 'ok', ok: true, release: env.RELEASE ?? null, db: ok ? 'ok' : 'down' };
}, { public: true });
api.get('/api/config', async () => core.publicConfig(env), { public: true });
api.get('/api/ipos', async (ctx) => {
  const q = ctx.url.searchParams;
  return core.publicIpoList({ status: q.get('status'), type: q.get('type'), sort: q.get('sort'), q: q.get('q') });
});
api.get('/api/ipos/:id', async (ctx) => core.publicIpoDetail(ctx.params.id));
api.get('/api/calendar', async (ctx) => {
  const m = ctx.url.searchParams.get('month') || core.today().slice(0, 7);
  return core.publicCalendar(m);
});
api.get('/api/alerts', async () => core.publicAlerts());

// Member auth
api.post('/api/auth/request-otp', async (ctx) => core.requestOtp(ctx.body, ctx.ip, env));
api.post('/api/auth/verify-otp', async (ctx) => {
  const r = await core.verifyOtp(ctx.body, { ip: ctx.ip, deviceId: ctx.deviceId }, env);
  await brokerIpo.linkUserFromClients(r.user.id); // a broker's IPO client signing in becomes that broker's customer
  if (ctx.memberToken) await auth.deleteSession(ctx.memberToken).catch(() => {});
  H.appendCookie(ctx.res, memberCookie(r.session.token, auth.SESSION_TTL.member));
  return { user: r.user, merged: r.merged, csrf: r.session.csrf };
});
api.get('/api/auth/me', async (ctx) => {
  if (!ctx.member) return { user: null, csrf: null };
  const user = await core.memberView(ctx.member.subject);
  return { user, csrf: user ? ctx.member.csrf : null };
});
api.post('/api/auth/logout', async (ctx) => {
  if (ctx.memberToken) await auth.deleteSession(ctx.memberToken);
  clearMember(ctx.res);
  return { ok: true };
});
api.delete('/api/auth/me', async (ctx) => {
  const id = needMember(ctx);
  await core.deleteMyData(id);
  clearMember(ctx.res);
  return undefined; // 204
});

// Device / member data
api.get('/api/me/watchlist', async (ctx) => core.getWatchlist(ownerOf(ctx)));
api.put('/api/me/watchlist/:ipoId', async (ctx) => core.addToWatchlist(ownerOf(ctx), ctx.params.ipoId));
api.delete('/api/me/watchlist/:ipoId', async (ctx) => core.removeFromWatchlist(ownerOf(ctx), ctx.params.ipoId));
api.get('/api/me/settings', async (ctx) => core.getSettings(ownerOf(ctx)));
api.put('/api/me/settings', async (ctx) => core.putSettings(ownerOf(ctx), ctx.body));
api.get('/api/me/reminders', async (ctx) => core.getReminders(ownerOf(ctx)));
api.put('/api/me/reminders/:ipoId', async (ctx) => core.addReminder(ownerOf(ctx), ctx.params.ipoId));
api.delete('/api/me/reminders/:ipoId', async (ctx) => core.removeReminder(ownerOf(ctx), ctx.params.ipoId));
api.post('/api/me/push-subscription', async (ctx) => core.savePushSubscription(ownerOf(ctx), ctx.body));
api.delete('/api/me/push-subscription', async (ctx) => core.deletePushSubscription(ownerOf(ctx), ctx.body));
api.get('/api/me/pans', async (ctx) => core.listPans(needMember(ctx)));
api.post('/api/me/pans', async (ctx) => H.reply(201, await core.addPan(needMember(ctx), ctx.body)));
api.delete('/api/me/pans/:id', async (ctx) => core.removePan(needMember(ctx), ctx.params.id));
api.post('/api/allotment/check', async (ctx) => core.checkAllotment(needMember(ctx), ctx.body));

// Work item 15 (additive): offers, the customer's broker, rewards and payout details.
api.get('/api/offers', async (ctx) => partners.publicOffers(ctx.member ? ctx.member.subject : null));
api.get('/api/brokers/:code', async (ctx) => partners.publicBroker(ctx.params.code), { public: true });
api.get('/api/me/broker', async (ctx) => partners.myBroker(needMember(ctx)));
api.put('/api/me/broker', async (ctx) => partners.setMyBroker(needMember(ctx), ctx.body));
api.get('/api/me/rewards', async (ctx) => partners.myRewards(needMember(ctx)));
api.get('/api/me/payout-account', async (ctx) => partners.getPayoutAccount(needMember(ctx)));
api.put('/api/me/payout-account', async (ctx) => partners.putPayoutAccount(needMember(ctx), ctx.body));

// ---------------------------------------------------------------------------------------------
// Partner (broker) portal API (/api/partner/*, cookie bsid). auth: 'broker' unless stated.
// ---------------------------------------------------------------------------------------------
const partnerApi = new H.Router();
const brokerOf = (ctx) => ctx.broker.subject;
partnerApi.post('/api/partner/request-otp', async (ctx) => partners.brokerRequestOtp(ctx.body, ctx.ip, env), { auth: 'none', csrf: false });
partnerApi.post('/api/partner/verify-otp', async (ctx) => {
  const r = await partners.brokerVerifyOtp(ctx.body, ctx.ip, env);
  if (ctx.brokerToken) await auth.deleteSession(ctx.brokerToken).catch(() => {});
  H.appendCookie(ctx.res, partnerCookie(r.session.token, auth.SESSION_TTL.broker));
  return { broker: r.broker ?? null, applicant: Boolean(r.applicant), csrf: r.session.csrf };
}, { auth: 'none', csrf: false });
partnerApi.get('/api/partner/me', async (ctx) => {
  if (ctx.applicant) return { applicant: await requests.applicantView(ctx.applicant.subject), csrf: ctx.applicant.csrf };
  if (!ctx.broker) throw new H.HttpError(401, 'Please sign in.');
  return { ...(await partners.brokerMe(brokerOf(ctx))), csrf: ctx.broker.csrf };
}, { auth: 'none' });
// Partner sign-up: the only write open to someone who is not approved yet.
partnerApi.post('/api/partner/application', async (ctx) => {
  if (!ctx.applicant) throw new H.HttpError(401, 'Please confirm your mobile number again.');
  return { applicant: await requests.submitRequest(ctx.applicant.subject, ctx.body, ctx.ip) };
}, { auth: 'none' });
partnerApi.post('/api/partner/logout', async (ctx) => {
  if (ctx.brokerToken) await auth.deleteSession(ctx.brokerToken);
  clearPartner(ctx.res);
  return { ok: true };
}, { auth: 'none' });
partnerApi.get('/api/partner/dashboard', async (ctx) => partners.brokerDashboard(brokerOf(ctx)));
partnerApi.get('/api/partner/customers', async (ctx) => partners.brokerCustomers(brokerOf(ctx)));
partnerApi.get('/api/partner/customers/:id', async (ctx) => partners.brokerCustomer(brokerOf(ctx), ctx.params.id));
partnerApi.get('/api/partner/leads', async (ctx) => partners.brokerLeads(brokerOf(ctx)));
partnerApi.get('/api/partner/offers', async (ctx) => partners.brokerOffers(brokerOf(ctx)));
partnerApi.post('/api/partner/offers', async (ctx) => H.reply(201, await partners.brokerCreateOffer(brokerOf(ctx), ctx.body)));
partnerApi.post('/api/partner/offers/:id/end', async (ctx) => partners.brokerEndOffer(brokerOf(ctx), ctx.params.id));
partnerApi.get('/api/partner/earnings', async (ctx) => partners.brokerEarnings(brokerOf(ctx)));
partnerApi.get('/api/partner/ipos', async () => core.publicIpoList({}), { auth: 'none' });
// IPO section: the broker's own clients and the applications they place for them (lib/broker-ipo.js).
partnerApi.get('/api/partner/ipo/dashboard', async (ctx) => brokerIpo.ipoDashboard(brokerOf(ctx)));
partnerApi.get('/api/partner/ipo/:id', async (ctx) => brokerIpo.ipoForBroker(brokerOf(ctx), ctx.params.id));
partnerApi.get('/api/partner/clients', async (ctx) => brokerIpo.listClients(brokerOf(ctx)));
partnerApi.post('/api/partner/clients', async (ctx) => H.reply(201, await brokerIpo.createClient(brokerOf(ctx), ctx.body)));
partnerApi.get('/api/partner/clients/template', async () => brokerIpo.templateXlsx());
partnerApi.get('/api/partner/clients/export', async (ctx) => brokerIpo.exportClients(brokerOf(ctx)));
partnerApi.post('/api/partner/clients/upload', async (ctx) => brokerIpo.uploadClients(brokerOf(ctx), ctx.body), { jsonLimit: 8 * 1024 * 1024 });
partnerApi.get('/api/partner/clients/uploads', async (ctx) => brokerIpo.uploadHistory(brokerOf(ctx), Object.fromEntries(ctx.url.searchParams)));
partnerApi.get('/api/partner/clients/uploads/export', async (ctx) => brokerIpo.uploadHistoryXlsx(brokerOf(ctx), Object.fromEntries(ctx.url.searchParams)));
partnerApi.get('/api/partner/clients/:id', async (ctx) => brokerIpo.getClient(brokerOf(ctx), ctx.params.id));
partnerApi.put('/api/partner/clients/:id', async (ctx) => brokerIpo.updateClient(brokerOf(ctx), ctx.params.id, ctx.body));
partnerApi.post('/api/partner/clients/:id/active', async (ctx) => brokerIpo.setClientActive(brokerOf(ctx), ctx.params.id, ctx.body));
partnerApi.delete('/api/partner/clients/:id', async (ctx) => brokerIpo.archiveClient(brokerOf(ctx), ctx.params.id));
partnerApi.get('/api/partner/bids', async (ctx) => brokerIpo.listBids(brokerOf(ctx), Object.fromEntries(ctx.url.searchParams)));
partnerApi.post('/api/partner/bids', async (ctx) => H.reply(201, await brokerIpo.placeBids(brokerOf(ctx), ctx.body)), { jsonLimit: 512 * 1024 });
partnerApi.put('/api/partner/bids/:id', async (ctx) => brokerIpo.modifyBid(brokerOf(ctx), ctx.params.id, ctx.body));
partnerApi.post('/api/partner/bids/:id/cancel', async (ctx) => brokerIpo.cancelBid(brokerOf(ctx), ctx.params.id));
partnerApi.get('/api/partner/allotment', async (ctx) => brokerIpo.allotmentReport(brokerOf(ctx), Object.fromEntries(ctx.url.searchParams)));
partnerApi.get('/api/partner/allotment/export', async (ctx) => brokerIpo.allotmentReportXlsx(brokerOf(ctx), Object.fromEntries(ctx.url.searchParams)));
partnerApi.get('/api/partner/bidding-link', async (ctx) => brokerIpo.biddingLink(brokerOf(ctx), siteOrigin(ctx)));
// Public: a broker's client applies through the shared link /bid/<CODE> (no partner sign-in).
partnerApi.get('/api/partner/public/:code', async (ctx) => brokerIpo.publicLinkInfo(ctx.params.code), { auth: 'none', csrf: false });
partnerApi.post('/api/partner/public/:code/apply', async (ctx) => H.reply(201, await brokerIpo.publicLinkApply(ctx.params.code, ctx.body, ctx.ip)), { auth: 'none', csrf: false });
// Profile (branding, address, nominee) and the IPO leaflets with the partner's branding
partnerApi.get('/api/partner/profile', async (ctx) => profiles.partnerProfile(brokerOf(ctx)));
partnerApi.put('/api/partner/profile', async (ctx) => profiles.partnerSaveProfile(brokerOf(ctx), ctx.body));
partnerApi.post('/api/partner/profile/logo', async (ctx) => profiles.partnerUploadLogo(brokerOf(ctx), ctx.req.headers['content-type'], ctx.body, env), { body: 'raw' });
partnerApi.get('/api/partner/leaflets', async (ctx) => leaflets.partnerList(brokerOf(ctx)));
partnerApi.post('/api/partner/leaflets/:id/shared', async (ctx) => leaflets.partnerShared(brokerOf(ctx), ctx.params.id, ctx.body));
partnerApi.get('/api/partner/forms', async (ctx) => brokerIpo.formData(brokerOf(ctx), Object.fromEntries(ctx.url.searchParams)));

// ---------------------------------------------------------------------------------------------
// Back-office API (mounted at /<CRM_PATH>/api). auth: 'admin' unless stated.
// ---------------------------------------------------------------------------------------------
const crm = new H.Router();
const actorOf = (ctx) => ctx.admin.subject;

crm.post('/login', async (ctx) => {
  const { email } = await core.adminPassword(ctx.body, env);
  if (ctx.adminToken) await auth.deleteSession(ctx.adminToken).catch(() => {});
  const s = await auth.createSession('admin_pending', email);
  H.appendCookie(ctx.res, adminCookie(s.token, auth.SESSION_TTL.admin_pending));
  return { ok: true, step: 'totp', csrf: s.csrf };
}, { auth: 'none', csrf: false });
crm.post('/login/totp', async (ctx) => {
  if (!ctx.admin || ctx.admin.kind !== 'admin_pending') throw new H.HttpError(401, 'Your sign-in timed out. Enter your email and password again.');
  const { email } = await core.adminTotp(ctx.admin.subject, ctx.body, env);
  await auth.deleteSession(ctx.adminToken);
  const s = await auth.createSession('admin', email);
  H.appendCookie(ctx.res, adminCookie(s.token, auth.SESSION_TTL.admin));
  return { ok: true, email, csrf: s.csrf };
}, { auth: 'none' });
crm.post('/logout', async (ctx) => {
  if (ctx.adminToken) await auth.deleteSession(ctx.adminToken);
  clearAdmin(ctx.res);
  return { ok: true };
}, { auth: 'none' });
crm.get('/me', async (ctx) => ({ email: ctx.admin.subject, csrf: ctx.admin.csrf }));
crm.get('/dashboard', async () => core.dashboard());
crm.get('/ipos', async () => core.adminIpos());
crm.get('/ipos/:id', async (ctx) => core.adminIpo(ctx.params.id));
crm.post('/ipos', async (ctx) => H.reply(201, await core.adminCreateIpo(ctx.body, actorOf(ctx))));
crm.put('/ipos/:id', async (ctx) => core.adminUpdateIpo(ctx.params.id, ctx.body, actorOf(ctx)));
crm.delete('/ipos/:id', async (ctx) => core.adminDeleteIpo(ctx.params.id, actorOf(ctx)));
crm.post('/ipos/:id/gmp', async (ctx) => core.adminSetGmp(ctx.params.id, ctx.body, actorOf(ctx)));
crm.post('/logo', async (ctx) => core.adminUploadLogo(ctx.req.headers['content-type'], ctx.body, actorOf(ctx), env), { body: 'raw' });
crm.get('/sync', async () => core.syncInfo(env));
crm.post('/sync/run', async (ctx) => core.runSync({ trigger: 'manual', mode: 'full', actor: actorOf(ctx) }, env));
// Integrations: NSE eIPO connection settings (passwords stored encrypted, never sent back)
crm.get('/integrations/nse', async () => integrations.getNse(env));
crm.put('/integrations/nse', async (ctx) => integrations.saveNse(ctx.body, actorOf(ctx), env));
crm.post('/integrations/nse/test', async (ctx) => integrations.testNse(actorOf(ctx), env));
crm.post('/integrations/nse/test-bid', async (ctx) => integrations.testNseBid(actorOf(ctx), env));
crm.post('/integrations/nse/password', async (ctx) => integrations.changeNsePassword(ctx.body, actorOf(ctx), env));
crm.get('/integrations/routing', async () => routing.getRouting());
crm.put('/integrations/routing', async (ctx) => routing.setRouting(ctx.body, actorOf(ctx)));
crm.get('/integrations/bse', async () => bse.getBse(env));
crm.put('/integrations/bse', async (ctx) => bse.saveBse(ctx.body, actorOf(ctx), env));
crm.post('/integrations/bse/test', async (ctx) => bse.testBse(ctx.body, actorOf(ctx), env));
crm.post('/integrations/bse/allotment', async (ctx) => bse.fetchAllotmentNow(ctx.body, actorOf(ctx), env));
crm.post('/integrations/bse/send', async (ctx) => bse.sendBidsNow(actorOf(ctx), env));
crm.post('/integrations/bse/status', async (ctx) => bse.syncStatusNow(actorOf(ctx), env));
crm.post('/integrations/bse/password', async (ctx) => bse.changeBsePassword(ctx.body, actorOf(ctx), env));
crm.post('/integrations/bse/allotment-file', async (ctx) => {
  const f = await bse.allotmentFile(ctx.body?.symbol, ctx.body?.issueType, actorOf(ctx), env);
  return { name: f.name, base64: f.buffer.toString('base64') };
});
crm.get('/ibbs', async () => ibbs.ibbsStatus(env));
crm.post('/ibbs/check', async (ctx) => {
  const r = await ibbs.checkConnectivity(env);
  await core.audit(actorOf(ctx), 'ibbs.check', r.status.remote || '', r.exchange.ok ? 'reachable' : `unreachable: ${r.exchange.error || ''}`);
  return r;
});
crm.get('/push', async () => core.listPush(env));
crm.post('/push', async (ctx) => H.reply(201, await core.adminCreatePush(ctx.body, actorOf(ctx), env)));
crm.get('/users', async () => core.adminUsers());
crm.get('/audit', async (ctx) => core.listAudit(ctx.url.searchParams.get('action')));
// Work item 15: partners, offers, applications, rewards, payouts, reports
crm.get('/brokers', async () => partners.adminListBrokers());
crm.post('/brokers', async (ctx) => H.reply(201, await partners.adminCreateBroker(ctx.body, actorOf(ctx))));
crm.get('/brokers/:id', async (ctx) => partners.adminGetBroker(ctx.params.id));
crm.put('/brokers/:id', async (ctx) => partners.adminUpdateBroker(ctx.params.id, ctx.body, actorOf(ctx)));
crm.get('/brokers/:id/profile', async (ctx) => profiles.adminProfile(ctx.params.id));
crm.put('/brokers/:id/profile', async (ctx) => profiles.adminSaveProfile(ctx.params.id, ctx.body, actorOf(ctx)));
crm.get('/partner-requests', async () => requests.adminListRequests());
crm.get('/partner-requests/:id', async (ctx) => requests.adminGetRequest(ctx.params.id));
crm.post('/partner-requests/:id/decision', async (ctx) => requests.adminDecide(ctx.params.id, ctx.body, actorOf(ctx)));
crm.get('/leaflets', async () => leaflets.adminList());
crm.get('/leaflets/:id', async (ctx) => leaflets.adminGet(ctx.params.id));
crm.put('/leaflets/:id', async (ctx) => leaflets.adminSave(ctx.params.id, ctx.body, actorOf(ctx)));
crm.post('/leaflets/:id/publish', async (ctx) => leaflets.adminPublish(ctx.params.id, ctx.body, actorOf(ctx)));
crm.put('/leaflet-settings', async (ctx) => leaflets.putSettings(ctx.body, actorOf(ctx)));
crm.get('/customers/find', async (ctx) => partners.adminFindCustomer(ctx.url.searchParams.get('phone')));
crm.put('/customers/:id/broker', async (ctx) => partners.adminMoveCustomer(ctx.params.id, ctx.body, actorOf(ctx)));
crm.get('/offers', async () => partners.adminListOffers());
crm.post('/offers', async (ctx) => H.reply(201, await partners.adminCreateOffer(ctx.body, actorOf(ctx))));
crm.get('/offers/:id', async (ctx) => partners.adminGetOffer(ctx.params.id));
crm.put('/offers/:id', async (ctx) => partners.adminUpdateOffer(ctx.params.id, ctx.body, actorOf(ctx)));
crm.post('/offers/:id/status', async (ctx) => partners.adminOfferStatus(ctx.params.id, ctx.body, actorOf(ctx)));
crm.get('/applications', async () => partners.adminListApplications());
crm.post('/applications', async (ctx) => H.reply(201, await partners.recordApplication({ ...ctx.body, source: 'admin_test' }, actorOf(ctx), env)));
crm.post('/applications/:id/status', async (ctx) => partners.setApplicationStatus(ctx.params.id, ctx.body, actorOf(ctx), env));
crm.get('/rewards', async (ctx) => partners.adminListRewards(Object.fromEntries(ctx.url.searchParams)));
crm.post('/rewards/:id/action', async (ctx) => partners.adminRewardAction(ctx.params.id, ctx.body, actorOf(ctx)));
crm.get('/payouts', async () => partners.adminListPayouts());
crm.post('/payouts', async (ctx) => H.reply(201, await partners.adminCreatePayout(ctx.body, actorOf(ctx))));
crm.get('/payouts/:id', async (ctx) => partners.adminGetPayout(ctx.params.id));
crm.get('/payouts/:id/sheet', async (ctx) => partners.adminPayoutCsv(ctx.params.id, actorOf(ctx)));
crm.post('/payouts/:id/items/:itemId/paid', async (ctx) => partners.adminMarkItemPaid(ctx.params.id, ctx.params.itemId, ctx.body, actorOf(ctx)));
crm.post('/payouts/:id/utr', async (ctx) => partners.adminUploadUtrs(ctx.params.id, ctx.body, actorOf(ctx)));
crm.post('/payouts/:id/cancel', async (ctx) => partners.adminCancelPayout(ctx.params.id, actorOf(ctx)));
crm.get('/partner-settings', async () => partners.getPartnerSettings());
crm.put('/partner-settings', async (ctx) => partners.putPartnerSettings(ctx.body, actorOf(ctx)));
crm.get('/reports', async (ctx) => partners.adminReports(Object.fromEntries(ctx.url.searchParams)));

// ---------------------------------------------------------------------------------------------
// Request handling
// ---------------------------------------------------------------------------------------------
const APP_ROUTE = /^\/(?:|ipos|search|calendar|alerts|watchlist|allotment|profile|login|privacy|terms|rewards|payout-details|broker|ipo\/[^/]+)\/?$/;
const NO_CACHE_EXT = new Set(['.html', '.js', '.css', '.webmanifest', '.json', '.apk']);

function staticCache(file) {
  return NO_CACHE_EXT.has(path.extname(file).toLowerCase()) ? 'no-cache' : 86400;
}

function notFoundText(res) { H.sendText(res, 404, 'Not found'); }

async function runRoute(ctx, match, kind) {
  const { route, params } = match;
  ctx.params = params;
  const cookies = H.parseCookies(ctx.req.headers.cookie);
  if (kind === 'api') {
    if (!route.opts.public) {
      const hdr = ctx.req.headers['x-device-id'];
      ctx.deviceId = typeof hdr === 'string' && isUuid(hdr) ? hdr.toLowerCase() : null;
      ctx.memberToken = cookies[MEMBER_COOKIE] || null;
      ctx.member = await loadSession(ctx.memberToken, ['member']);
      requireCsrf(ctx, ctx.member);
      if (ctx.deviceId && /^\/api\/(me|auth|allotment)\//.test(ctx.path)) {
        await core.touchDevice(ctx.deviceId, ctx.member ? ctx.member.subject : null);
      }
    }
  } else if (kind === 'partner') {
    ctx.brokerToken = cookies[PARTNER_COOKIE] || null;
    const s = await loadSession(ctx.brokerToken, ['broker', 'broker_applicant']);
    ctx.broker = s && s.kind === 'broker' ? s : null; // an applicant never counts as a partner
    ctx.applicant = s && s.kind === 'broker_applicant' ? s : null;
    if (route.opts.csrf !== false) requireCsrf(ctx, s);
    if (route.opts.auth !== 'none' && !ctx.broker) throw new H.HttpError(401, 'Please sign in.');
  } else {
    ctx.adminToken = cookies[ADMIN_COOKIE] || null;
    ctx.admin = await loadSession(ctx.adminToken, ['admin', 'admin_pending']);
    // /login starts a fresh session, so a stale (e.g. timed-out pending) cookie must not block it.
    if (route.opts.csrf !== false) requireCsrf(ctx, ctx.admin);
    if (route.opts.auth !== 'none' && (!ctx.admin || ctx.admin.kind !== 'admin')) throw new H.HttpError(401, 'Please sign in.');
  }
  if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
    ctx.body = route.opts.body === 'raw' ? await H.readBody(ctx.req, LOGO_MAX_BYTES) : await H.readJson(ctx.req, route.opts.jsonLimit);
  }
  const out = await route.handler(ctx);
  H.sendResult(ctx.res, out);
}

function sendFailure(res, err, ctx) {
  if (res.headersSent) { res.destroy(); return; }
  if (err instanceof H.HttpError) return H.sendError(res, err.status, err.message, err.fields, err.extra);
  if (db.isUnavailable(err)) return H.sendError(res, 503, 'The service is temporarily unavailable. Please try again shortly.');
  if (err && (err.code === 'PAN_KEY_MISSING' || err.code === 'PAN_KEY_INVALID')) return H.sendError(res, 503, 'Saving PANs is not available right now.');
  log.error('request failed', { method: ctx.method, path: ctx.path, err });
  return H.sendError(res, 500, 'Something went wrong. Please try again.');
}

function dispatch(router, ctx, sub, kind) {
  const m = router.match(ctx.method, sub);
  if (!m) return H.sendError(ctx.res, 404, 'Not found');
  if (m.allowed) { ctx.res.setHeader('Allow', [...new Set(m.allowed)].join(', ')); return H.sendError(ctx.res, 405, 'Method not allowed'); }
  return runRoute(ctx, m, kind);
}

function serveCrm(ctx) {
  const { res } = ctx;
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  const rest = ctx.path.slice(CRM.length + 1);
  if (rest === '') { res.statusCode = 301; res.setHeader('Location', `/${CRM}/`); res.end(); return; }
  if (rest === '/api' || rest.startsWith('/api/')) return dispatch(crm, ctx, rest.slice(4) || '/', 'crm');
  if (ctx.method !== 'GET' && ctx.method !== 'HEAD') return notFoundText(res);
  const file = rest === '/' ? path.join(CRM_DIR, 'index.html') : H.safeJoin(CRM_DIR, rest);
  if (!file || !H.sendFile(ctx.req, res, file)) notFoundText(res);
}

function serveLogo(ctx) {
  const name = ctx.path.slice('/logo/'.length);
  if (!LOGO_FILE_RE.test(name)) return notFoundText(ctx.res);
  const file = path.join(core.uploadDir(env), name);
  if (!H.sendFile(ctx.req, ctx.res, file, { cache: 604800 })) notFoundText(ctx.res);
}

async function serveSitemap(ctx) {
  const { req, res } = ctx;
  if (ctx.method !== 'GET' && ctx.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); return H.sendText(res, 405, 'Method not allowed'); }
  const xml = await core.publicSitemap(env, { host: req.headers.host, forwardedProto: req.headers['x-forwarded-proto'] });
  if (!xml) return H.sendText(res, 400, 'Bad request');
  H.sendText(res, 200, xml, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
}

function servePublic(ctx) {
  const { req, res } = ctx;
  if (ctx.method !== 'GET' && ctx.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); return H.sendText(res, 405, 'Method not allowed'); }
  if (ctx.path !== '/' && !ctx.path.endsWith('/')) {
    const file = H.safeJoin(PUBLIC_DIR, ctx.path);
    if (file && H.statFile(file)) {
      const headers = ctx.path === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {};
      H.sendFile(req, res, file, { cache: staticCache(file), headers });
      return;
    }
  }
  // App shell: known app routes → 200; anything else that looks like a page → shell with 404
  // (the client router shows "Page not found"); missing assets → plain 404.
  const isApp = APP_ROUTE.test(ctx.path);
  if (!isApp && path.extname(ctx.path)) return notFoundText(res);
  const shell = path.join(PUBLIC_DIR, 'index.html');
  if (!H.sendFile(req, res, shell, { status: isApp ? 200 : 404, cache: 'no-cache' })) notFoundText(res);
}

// Work item 15: broker portal page and referral links (/b/<CODE> → app home with ?ref=CODE)
function servePartnerPage(ctx) {
  const { req, res } = ctx;
  if (ctx.path === '/partner') { res.statusCode = 301; res.setHeader('Location', '/partner/'); res.end(); return; }
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (!H.sendFile(req, res, path.join(PUBLIC_DIR, 'partner', 'index.html'), { cache: 'no-cache' })) notFoundText(res);
}
// Shared IPO bidding link of a broker: /bid/<CODE> → the client-facing apply page.
function serveBidLink(ctx) {
  ctx.res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (!H.sendFile(ctx.req, ctx.res, path.join(PUBLIC_DIR, 'partner', 'bid.html'), { cache: 'no-cache' })) notFoundText(ctx.res);
}
function siteOrigin(ctx) {
  const pub = String(env.PUBLIC_SITE_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^\s/]+$/.test(pub)) return pub;
  const host = String(ctx.req.headers.host || '');
  if (!/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host)) return '';
  const proto = String(ctx.req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' || SECURE_COOKIES ? 'https' : 'http';
  return `${proto}://${host}`;
}
function serveReferral(ctx) {
  const code = ctx.path.slice(3).replace(/\/+$/, '').toUpperCase();
  const ok = /^[A-Z0-9]{4,10}$/.test(code);
  ctx.res.statusCode = 302;
  ctx.res.setHeader('Location', ok ? `/?ref=${code}` : '/');
  ctx.res.setHeader('Cache-Control', 'no-store');
  ctx.res.end();
}

async function handle(req, res) {
  H.setSecurityHeaders(res);
  let url;
  try { url = new URL(req.url || '/', 'http://localhost'); } catch { return H.sendText(res, 400, 'Bad request'); }
  const ctx = { req, res, url, path: url.pathname, method: req.method || 'GET', ip: H.clientIp(req), params: {}, body: {} };
  try {
    if (ctx.path.includes('\0') || ctx.path.length > 2048) return notFoundText(res);
    if (ctx.path.startsWith('/api/partner/')) return await dispatch(partnerApi, ctx, ctx.path, 'partner');
    if (ctx.path === '/api' || ctx.path.startsWith('/api/')) return await dispatch(api, ctx, ctx.path, 'api');
    if (ctx.path === '/partner' || ctx.path === '/partner/') return servePartnerPage(ctx);
    if (ctx.path.startsWith('/b/')) return serveReferral(ctx);
    if (/^\/bid\/[A-Za-z0-9]{4,10}\/?$/.test(ctx.path)) return serveBidLink(ctx);
    if (CRM && (ctx.path === `/${CRM}` || ctx.path.startsWith(`/${CRM}/`))) return await serveCrm(ctx);
    if (/^\/admin(?:\/|$)/i.test(ctx.path)) return notFoundText(res); // AC 16: no guessable back office
    if (ctx.path.startsWith('/logo/')) return serveLogo(ctx);
    if (ctx.path === '/sitemap.xml') return await serveSitemap(ctx);
    return servePublic(ctx);
  } catch (err) {
    sendFailure(res, err, ctx);
  }
}

// ---------------------------------------------------------------------------------------------
// Scheduler (one PM2 instance only): sync 09:00/16:00 full + every 30 min light (Mon–Fri IST),
// due scheduled push messages, limiter cleanup.
// ---------------------------------------------------------------------------------------------
let lastSlot = null;
async function tick() {
  core.pruneLimiters();
  partners.prunePartnerLimiters();
  if (!db.isConfigured()) return;
  try {
    const mode = core.scheduledSyncMode(new Date());
    const now = new Date();
    const slot = `${now.toISOString().slice(0, 16)}`;
    if (mode && slot !== lastSlot) {
      lastSlot = slot;
      await core.scheduledSync(mode, env);
    }
    await core.sendDuePush(env);
    await bse.bseTick(env).catch((err) => { if (!db.isUnavailable(err)) log.warn('BSE job failed', { err: err && err.message }); });
    await nseBids.nseBidTick(env).catch((err) => { if (!db.isUnavailable(err)) log.warn('NSE bidding failed', { err: err && err.message }); });
    await leaflets.autoPublish().catch((err) => { if (!db.isUnavailable(err)) log.warn('leaflet auto publish failed', { err: err && err.message }); });
    await partners.confirmDueRewards().catch((err) => { if (!db.isUnavailable(err) && !/relation .* does not exist/.test(String(err && err.message))) log.warn('confirm rewards failed', { err: err && err.message }); });
  } catch (err) {
    if (!db.isUnavailable(err)) log.error('scheduler tick failed', { err });
  }
}
const schedulerOn = (env.NODE_APP_INSTANCE === undefined || env.NODE_APP_INSTANCE === '0') && env.SCHEDULER !== 'off';
const timer = schedulerOn ? setInterval(() => { tick(); }, 60 * 1000) : null;

// ---------------------------------------------------------------------------------------------
// Start + graceful shutdown (PM2 sends SIGINT on reload)
// ---------------------------------------------------------------------------------------------
// Optional (work item 15): run pending DB migrations at start so a restart from HQ is enough.
// Idempotent and advisory-locked, so several PM2 workers starting together are safe.
if (env.MIGRATE_ON_START === '1' && db.isConfigured()) {
  try {
    const applied = await migrate(db.getPool());
    if (applied.length) log.info('migrations applied at start', { applied });
  } catch (err) {
    log.error('migrations at start failed', { err: err && err.message });
  }
}

const server = http.createServer((req, res) => { handle(req, res); });
server.keepAliveTimeout = 65 * 1000;
server.headersTimeout = 66 * 1000;
server.requestTimeout = 60 * 1000;

const PORT = Number(env.PORT ?? 3000);
const HOST = env.HOST || '127.0.0.1';
server.listen(PORT, HOST, () => {
  const a = server.address();
  log.info('server listening', { host: HOST, port: a && typeof a === 'object' ? a.port : PORT, release: env.RELEASE || null, env: env.NODE_ENV || 'development', crm: Boolean(CRM), scheduler: schedulerOn });
  if (typeof process.send === 'function') process.send('ready');
  // Optional demo data for dev/UAT: only when SEED_DEMO=1, never in production, only if ipos is empty.
  if (env.SEED_DEMO === '1' && !PROD && db.isConfigured()) {
    core.seedDemo({ actor: 'seed-auto', onlyIfEmpty: true }, env)
      .then((r) => { if (r.seeded) log.info('demo data seeded (SEED_DEMO=1)', { added: r.added, today: r.today }); })
      .catch((err) => log.warn('demo auto-seed failed', { err: err && err.message ? err.message : String(err) }));
  }
});

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log.info('shutting down', { signal });
  if (timer) clearInterval(timer);
  const force = setTimeout(() => process.exit(0), 10000);
  force.unref();
  server.close(async () => {
    try { await db.closePool(); } catch { /* ignore */ }
    process.exit(0);
  });
  server.closeIdleConnections?.();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('message', (m) => { if (m === 'shutdown') shutdown('message'); });
process.on('unhandledRejection', (err) => log.error('unhandled rejection', { err }));

export { server, handle };
