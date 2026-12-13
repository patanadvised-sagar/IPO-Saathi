/* IPO Saathi service worker (plan §5 PWA).
   - Registered by app.js as /sw.js?r=<RELEASE> (from GET /api/health), so every deploy installs a
     new worker and gets fresh cache names. Old caches are deleted on activate.
   - Shell (HTML/CSS/JS/manifest): network-first, cached copy when offline.
   - Fonts and icons: cache-first (they never change for a file name).
   - Public IPO data (GET /api/ipos*, /api/calendar, /api/alerts, /api/config): network-first with
     the cached copy as the offline fallback. Cached answers carry X-SW-Cached-At (ms) so the app
     can show "Showing IPO data saved at hh:mm" (P5).
   - Never cached: /api/me/*, /api/auth/*, /api/allotment/*, /api/health, /logo/*, and anything that
     is not an app route or a public asset (this covers the back office at /<CRM_PATH>/). */
const RELEASE = new URL(self.location.href).searchParams.get("r") || "dev";
const SHELL = `ipo-shell-${RELEASE}`;
const DATA = `ipo-data-${RELEASE}`;
const ASSETS = `ipo-assets-v1`;

const PRECACHE = [
  "/", "/styles.css", "/theme-boot.js", "/app.js", "/manifest.webmanifest",
  "/js/kit.js", "/js/api.js", "/js/store.js", "/js/ui.js", "/js/screens.js", "/js/sheets.js", "/js/push.js",
  "/fonts/plus-jakarta-sans-400.ttf", "/fonts/plus-jakarta-sans-500.ttf", "/fonts/plus-jakarta-sans-600.ttf",
  "/fonts/plus-jakarta-sans-700.ttf", "/fonts/plus-jakarta-sans-800.ttf",
  "/icons/icon-192.png", "/icons/favicon-32.png",
];
const APP_ROUTE = /^\/($|ipos\/?$|ipo\/[^/]+\/?$|search\/?$|calendar\/?$|alerts\/?$|watchlist\/?$|allotment\/?$|profile\/?$|login\/?$|privacy\/?$|terms\/?$|rewards\/?$|payout-details\/?$|broker\/?$)/;
const SHELL_FILE = /^\/(styles\.css|theme-boot\.js|app\.js|manifest\.webmanifest|js\/[\w-]+\.js)$/;
const ASSET_FILE = /^\/(fonts\/[\w.-]+\.(ttf|woff2?)|icons\/[\w.-]+\.(png|ico|svg))$/;
const PUBLIC_DATA = /^\/api\/(ipos(\/[^/]+)?|calendar|alerts|config)$/;

self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(PRECACHE)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("ipo-") && ![SHELL, DATA, ASSETS].includes(k)).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function networkFirst(req, cacheName, cacheKey, stamp){
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok){
      if (stamp){
        const h = new Headers(res.headers); h.set("X-SW-Cached-At", String(Date.now()));
        const body = await res.clone().blob();
        await cache.put(cacheKey || req, new Response(body, { status: res.status, statusText: res.statusText, headers: h }));
        /* the live answer has no X-SW-Cached-At, so the app uses "now" */
      } else {
        await cache.put(cacheKey || req, res.clone());
      }
    }
    return res;
  } catch (err) {
    const hit = await cache.match(cacheKey || req);
    if (hit) return hit;
    throw err;
  }
}
async function cacheFirst(req){
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(req) || await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;

  if (req.mode === "navigate"){
    if (!APP_ROUTE.test(p)) return;                    /* back office, /admin, files: browser default */
    /* every app route is the same shell; keep one copy under "/" */
    e.respondWith(networkFirst(req, SHELL, "/").catch(() => caches.match("/")));
    return;
  }
  if (PUBLIC_DATA.test(p)){ e.respondWith(networkFirst(req, DATA, null, true)); return; }
  if (SHELL_FILE.test(p)){ e.respondWith(networkFirst(req, SHELL)); return; }
  if (ASSET_FILE.test(p)){ e.respondWith(cacheFirst(req)); return; }
  /* everything else (incl. /api/me, /api/auth, /api/health, /logo, the CRM): not handled */
});

/* Web Push (phase 2, P2). Payload: {title, body, url?, tag?} */
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "IPO Saathi", {
    body: d.body || "", tag: d.tag, icon: "/icons/icon-192.png", badge: "/icons/favicon-32.png", data: { url: d.url || "/alerts" },
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const target = new URL((e.notification.data && e.notification.data.url) || "/", self.location.origin);
  if (target.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const c of list){ if (new URL(c.url).origin === target.origin && "focus" in c){ c.navigate(target.href); return c.focus(); } }
    return self.clients.openWindow(target.href);
  }));
});
