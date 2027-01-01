/* Rev 2 bottom sheets — copied from the prototype (openSheet, closeSheet, sheetHead, sheetBtns,
   offlineGuard, ensureNotif, bidSheet, installSheet). Changes: the notification prompt is the real
   browser prompt, the install sheet drives the real beforeinstallprompt, brokers come from /api/config. */
import { esc, ic, groupIndian, money, logoMark, toast, OFFLINE_MSG, setHTML } from "./kit.js";
import { UI, brokers, RETAIL_CAP, APK_URL, isAndroidPhone } from "./store.js";
import { avatar, lbl } from "./ui.js";
import { pushAvailable, notifPermission, syncSubscription } from "./push.js";

export function openSheet(html, focusSel){
  const d = document.getElementById("sheet"); setHTML(document.getElementById("sheet-c"), html);
  if (!d.open) d.showModal();
  (d.querySelector(focusSel||"[data-autofocus]") || d.querySelector("button,a,input"))?.focus();
}
export function closeSheet(){ const d = document.getElementById("sheet"); if (d.open) d.close(); }
export const sheetHead = (title, sub, tile) => `<div class="shc">${tile||""}<h2 id="sh-t">${title}</h2>${sub?`<p class="sub">${sub}</p>`:""}`;
export const sheetBtns = (sec, pri) => `<div class="dlgbtns" style="margin-top:20px">${sec}${pri}</div></div>`;
export const offlineGuard = () => { if (!UI.offline) return false; toast(OFFLINE_MSG, 96); return true; };

/* Notification permission: our explainer first, then the browser's own prompt. Without Web Push
   (browser or server), `then(false)` runs at once and the reminder stays an in-app alert. */
export function ensureNotif(why, then){
  if (!pushAvailable()) return then(false);
  const p = notifPermission();
  if (p === "granted"){ syncSubscription().catch(()=>{}); return then(true); }
  UI.afterNotif = then;
  if (p === "denied") return openSheet(sheetHead("Notifications are blocked",
    "Your browser is blocking notifications from IPO Saathi, so we can't alert you on this device. You'll still see this in Alerts inside the app. To turn them on, open your browser's site settings for IPO Saathi and allow notifications.",
    `<div class="etile" style="background:var(--warnSoft)">${ic("alert",26,"var(--warn)")}</div>`)
    + sheetBtns("", `<button class="btn-pri" data-act="notifNo" data-autofocus>OK</button>`));
  openSheet(sheetHead("Turn on notifications", `${esc(why)} We only notify you about IPOs you follow and the alert types you pick in Profile. You can turn this off anytime.`,
    `<div class="etile" style="background:var(--brandSoft)">${ic("bell",26,"var(--brandInk)")}</div>`)
    + sheetBtns(`<button class="btn-sec" data-act="notifNo">Not now</button>`, `<button class="btn-pri" data-act="notifYes" data-autofocus>Allow notifications</button>`));
}

/* P1 Apply via broker: choose lots, choose broker, then hand off. UI.bid = {ipo, lots, broker, step, err} */
export function bidSheet(){
  const B = UI.bid, i = B && B.ipo; if (!i) return closeSheet();
  const BROKERS = brokers();
  /* Individual-investor lot range from the server's limits (SME: fixed 2 lots) when the IPO page has them. */
  const RL = i.limits && i.limits.retail, per = i.priceHigh*i.lot;
  const min = RL && RL.minLots > 0 ? RL.minLots : 1, max = RL && RL.maxLots != null ? Math.max(min, RL.maxLots) : Math.max(min, Math.floor(RETAIL_CAP/per));
  B.lots = Math.min(max, Math.max(min, B.lots || min));
  const amt = per*B.lots;
  const rule = min === max ? `Individual investors bid ${min} lot${min>1?"s":""} (${money(per*min)}).` : `Retail investors can bid up to ${max} lot${max>1?"s":""} (${money(per*max)}).`;
  if (B.step === 1) return openSheet(sheetHead(`Apply for ${esc(i.name)}`, `Bid at the cut-off price (${money(i.priceHigh)}). ${rule}`)
    + `<div class="card" style="background:var(--bg);margin-top:16px;display:flex;align-items:center;justify-content:space-between;gap:12px">
        <div>${lbl("LOTS")}<div class="w6 muted" style="font-size:12px;margin-top:4px">${groupIndian(i.lot)} shares per lot</div></div>
        <div class="stepper" role="group" aria-label="Number of lots"><button data-act="bidLots" data-v="-1" aria-label="One lot fewer" ${B.lots<=min?"disabled":""}>−</button><span class="tn w8" style="font-size:20px;min-width:28px;text-align:center" aria-live="polite">${B.lots}</span><button data-act="bidLots" data-v="1" aria-label="One lot more" ${B.lots>=max?"disabled":""}>+</button></div></div>
      <div class="row" style="justify-content:space-between;margin-top:12px;padding:0 4px"><span class="w6 muted" style="font-size:13px">Amount blocked in your bank</span><span class="tn w8" style="font-size:17px">${money(amt)}</span></div>
      <div style="margin-top:18px">${lbl("CHOOSE YOUR BROKER")}</div>
      <div role="group" aria-label="Broker" style="display:flex;flex-direction:column;gap:8px;margin-top:10px">${BROKERS.map(([k,n,ini,t])=>`<button class="opt ps" data-act="bidBroker" data-v="${esc(k)}" aria-pressed="${B.broker===k}">${avatar(ini,t,36)}<span>${esc(n)}</span><span class="radio" aria-hidden="true"></span></button>`).join("")}</div>
      ${B.err?`<p class="err" role="alert" style="margin-top:8px">${esc(B.err)}</p>`:""}`
    + sheetBtns(`<button class="btn-sec" data-act="sheetClose">Cancel</button>`, `<button class="btn-pri" data-act="bidNext">Continue</button>`), "[data-act=bidLots]:not([disabled])");
  const br = BROKERS.find(b=>b[0]===B.broker) || [B.broker, B.broker];
  const bn = esc(br[1]);
  openSheet(sheetHead(`Finish in ${bn}`, `We'll open ${bn} with your bid filled in. IPO Saathi never places bids or touches your money.`,
    `<div class="etile" style="background:var(--brandSoft)">${ic("landmark",26,"var(--brandInk)")}</div>`)
    + `<ol class="steps"><li><span class="n">1</span><div><div class="w7" style="font-size:14px">Confirm the bid in ${bn}</div><div class="w5 muted" style="font-size:12.5px;margin-top:2px">${B.lots} lot${B.lots>1?"s":""} · ${groupIndian(B.lots*i.lot)} shares at cut-off ${money(i.priceHigh)} · ${money(amt)}</div></div></li>
      <li><span class="n">2</span><div><div class="w7" style="font-size:14px">Approve the UPI mandate</div><div class="w5 muted" style="font-size:12.5px;margin-top:2px">A request arrives in your UPI app. Approve it by 5 PM on ${esc(i.closeLabel)}, or the bid is cancelled.</div></div></li>
      <li><span class="n">3</span><div><div class="w7" style="font-size:14px">Check allotment on ${esc(i.allotLabel)}</div><div class="w5 muted" style="font-size:12.5px;margin-top:2px">We'll add ${esc(i.name)} to your watchlist so you get the allotment alert.</div></div></li></ol>`
    + sheetBtns(`<button class="btn-sec" data-act="bidBack">Back</button>`, `<button class="btn-pri" data-act="bidGo" data-autofocus>Open ${bn}</button>`));
}

/* P4 Install (PWA): Android/desktop uses the browser's install prompt; iOS Safari needs Add to Home Screen. */
export function installSheet(){
  if (isAndroidPhone()) return openSheet(sheetHead("Get the IPO Saathi app", "Download the app file and install it on this phone.", `<div style="margin-bottom:14px">${logoMark(52)}</div>`)
    + `<ol class="steps"><li><span class="n">1</span><span class="w7" style="font-size:14px;align-self:center">Tap Download and wait for the file to finish</span></li><li><span class="n">2</span><span class="w7" style="font-size:14px;align-self:center">Open ipo-saathi.apk from your downloads</span></li><li><span class="n">3</span><span class="w7" style="font-size:14px;align-self:center">If your phone asks, allow installs from this browser, then tap Install</span></li></ol>`
    + sheetBtns(`<button class="btn-sec" data-act="sheetClose">Not now</button>`, `<a class="btn-pri" href="${APK_URL}" download="ipo-saathi.apk" data-testid="apk-link" data-autofocus>Download</a>`));
  if (UI.ios && !UI.installPrompt) return openSheet(sheetHead("Add IPO Saathi to your Home Screen", "On iPhone and iPad, Safari installs web apps from the Share menu.", `<div style="margin-bottom:14px">${logoMark(52)}</div>`)
    + `<ol class="steps"><li><span class="n">1</span><span class="w7" style="font-size:14px;align-self:center">Tap the Share button in Safari's toolbar</span></li><li><span class="n">2</span><span class="w7" style="font-size:14px;align-self:center">Scroll down and tap “Add to Home Screen”</span></li><li><span class="n">3</span><span class="w7" style="font-size:14px;align-self:center">Tap “Add”, then open IPO Saathi from your Home Screen</span></li></ol>
      <p class="w5 muted" style="font-size:12px;line-height:17px">Notifications on iPhone need iOS 16.4 or later and work only once the app is on your Home Screen.</p>`
    + sheetBtns("", `<button class="btn-pri" data-act="sheetClose" data-autofocus>Got it</button>`));
  openSheet(sheetHead("Install IPO Saathi", "Add it to your home screen. It opens like an app, works offline with your last data, and sends alerts. No app store needed.", `<div style="margin-bottom:14px">${logoMark(52)}</div>`)
    + sheetBtns(`<button class="btn-sec" data-act="sheetClose">Not now</button>`, `<button class="btn-pri" data-act="installYes" data-autofocus>Install</button>`));
}
