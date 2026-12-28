// In-memory NSE eIPO Web API (login, ipomaster, transactions/add and /fetch), following v1.20.7.
import { nseSession } from '../../lib/nse.js';

export function mockNse({ master = [] } = {}) {
  const apps = new Map();
  let seq = 2026122800000001;
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  const m = {
    adds: 0, urls: [], refuse: null, loseNextReply: false, apps,
    live(appNo) { const b = apps.get(appNo)?.bids.at(-1); return b && b.activityType !== 'cancel' ? b : null; },
    async fetch(url, { method = 'GET', headers = {}, body } = {}) {
      m.urls.push(String(url));
      const path = new URL(url).pathname.replace(/^.*\/v1/, '');
      const b = body ? JSON.parse(body) : {};
      if (path === '/login') return json({ status: 'success', token: 'T0KEN', currentTime: '28-12-2026 12:00:00' });
      if (headers['access-token'] !== 'T0KEN') return json({ status: 'failed', reason: 'Invalid token' }, 401);
      if (path === '/logout') return json({ status: 'success' });
      if (path === '/ipomaster') return json({ status: 'success', data: master });
      if (path === '/transactions/fetch') {
        const a = apps.get(b.applicationNumber);
        return json(a ? { status: 'success', transactions: [a] } : { status: 'failed', reason: 'No Records Found' });
      }
      if (path !== '/transactions/add' || method !== 'POST') return json({ status: 'failed' }, 404);
      m.adds++;
      const line = b.bids[0];
      const fail = (reasonCode, reason) => json({ ...b, status: 'failed', reasonCode: 501, reason: 'Bid level error', bids: [{ ...line, status: 'failed', reasonCode, reason }] });
      if (m.refuse) return fail(m.refuse.reasonCode, m.refuse.reason);
      const cur = apps.get(b.applicationNumber);
      if (line.activityType !== 'new') {
        if (!cur || !m.live(b.applicationNumber)) return fail(209, 'Record not exist.');
        if (line.bidReferenceNumber !== m.live(b.applicationNumber).bidReferenceNumber) return fail(208, 'Missing Bid reference number');
        if (b.timestamp !== cur.timestamp) return fail(1, 'Order status changed');
      }
      const saved = {
        ...b, timestamp: `28-12-2026 12:00:${String(m.adds).padStart(2, '0')}`, dpVerStatusFlag: 'P', upiAmtBlocked: 0, status: 'success',
        bids: [{ price: 100, ...line, bidReferenceNumber: line.bidReferenceNumber || seq++, status: 'success' }],
      };
      apps.set(b.applicationNumber, saved);
      if (m.loseNextReply) { m.loseNextReply = false; throw new Error('socket hang up'); }
      return json(saved);
    },
    // logged-in session without the login round trip
    session() {
      const s = nseSession({ baseUrl: 'https://nse.test/eipo', member: 'M', loginId: 'L', password: 'P' }, { fetchImpl: m.fetch });
      let ready;
      const wrap = (k) => async (...a) => { ready ||= s.login(); await ready; return s[k](...a); };
      return { addTransaction: wrap('addTransaction'), fetchTransaction: wrap('fetchTransaction') };
    },
  };
  return m;
}
