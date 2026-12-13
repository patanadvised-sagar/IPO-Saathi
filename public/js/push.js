/* P2: real Notification API + service-worker Web Push subscription.
   Push is offered only when the browser supports it AND the server reports features.webpush with a
   vapidPublicKey (GET /api/config). Otherwise reminders stay in-app alerts and no prompt is shown. */
import { api } from "./api.js";
import { config } from "./store.js";

export const pushSupported = () => "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
export const pushAvailable = () => { const c = config(); return pushSupported() && !!(c.features && c.features.webpush) && !!c.vapidPublicKey; };
export const notifPermission = () => ("Notification" in window) ? Notification.permission : "denied";

const b64u = s => { const p = "=".repeat((4 - s.length % 4) % 4); const b = atob((s + p).replace(/-/g,"+").replace(/_/g,"/")); return Uint8Array.from(b, c => c.charCodeAt(0)); };

let synced = false;
/* Make sure this device has a push subscription and the server knows it (POST /api/me/push-subscription). */
export async function syncSubscription(force){
  if (!pushAvailable() || notifPermission() !== "granted") return false;
  if (synced && !force) return true;
  const reg = await navigator.serviceWorker.ready;
  const key = b64u(config().vapidPublicKey);
  let sub = await reg.pushManager.getSubscription();
  if (!sub){
    try { sub = await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:key }); }
    catch (e){ /* key rotated: drop the old subscription and try once more */
      const old = await reg.pushManager.getSubscription(); if (old) await old.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:key }); }
  }
  const j = sub.toJSON();
  await api("/api/me/push-subscription", { method:"POST", body:{ endpoint:j.endpoint, keys:{ p256dh:j.keys.p256dh, auth:j.keys.auth } } });
  synced = true; return true;
}
/* The browser's own prompt. Must run inside the click handler of our explainer sheet. */
export async function requestPermission(){
  let r;
  try { r = await Notification.requestPermission(); } catch { r = notifPermission(); }
  if (r === "granted"){ try { await syncSubscription(true); } catch {} }
  return r;
}
export async function unsubscribe(){
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub){ await api("/api/me/push-subscription", { method:"DELETE", body:{ endpoint:sub.endpoint } }).catch(() => {}); await sub.unsubscribe(); }
  } catch {}
  synced = false;
}
