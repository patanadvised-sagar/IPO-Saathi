/* Back office — Integrations: NSE eIPO connection (member code, login id, passwords, sync options),
   connection test and NSE password change. Additive module: crm.js asks iScreen() for #/integrations
   and merges IACT / IFORMS. Passwords are write-only: the server only says whether one is saved. */
import { esc, ic, fmtTs, spinner, toast, OFFLINE_MSG } from "/js/kit.js";
import { aapi, cache, ashell, aLoading, aError, st, rerender, invalidate } from "./core.js";

const I = { err: {}, busy: false, testing: false, bidTesting: false, pwBusy: false, pwErr: {}, draft: null };
const errMsg = e => e && e.offline ? OFFLINE_MSG : (e && e.message) || "Something went wrong. Try again.";
const focusSoon = sel => setTimeout(() => { const el = document.querySelector(sel); if (el) el.focus(); }, 0);
const load = () => cache.need("i:nse", () => aapi("/integrations/nse"));

const CHECKS = ["enabled", "querySameLogin", "importIpos", "updateSubs", "includeSme", "excludeAnchor", "sendBids", "clearPassword", "clearQueryPassword", "clearUatPassword"];
const TEXTS = ["environment", "baseUrl", "queryBaseUrl", "member", "loginId", "queryMember", "queryLoginId", "issueSizeUnit", "userAgent", "password", "queryPassword", "uatMember", "uatLoginId", "uatPassword"];
function readForm(f){
  const d = {};
  CHECKS.forEach(k => { if (f.elements[k]) d[k] = f.elements[k].checked; });
  TEXTS.forEach(k => { if (f.elements[k]) d[k] = f.elements[k].value; });
  return d;
}

function field(name, label, value, { type = "text", help = "", extra = "", flex = 1 } = {}){
  const e = I.err[name];
  return `<div style="flex:${flex};min-width:200px"><label class="alabel" for="i-${name}">${label}</label><input id="i-${name}" name="${name}" type="${type}" class="ainp" value="${esc(value ?? "")}" ${e ? `aria-invalid="true" aria-describedby="ie-${name}"` : help ? `aria-describedby="ih-${name}"` : ""} ${extra}>${e ? `<p class="aerr" id="ie-${name}">${esc(e)}</p>` : help ? `<p class="w5 muted" id="ih-${name}" style="font-size:11.5px;margin-top:4px">${help}</p>` : ""}</div>`;
}
const check = (name, label, on, help = "") => `<label class="row" style="gap:10px;margin:10px 0;cursor:pointer;align-items:flex-start"><input type="checkbox" name="${name}" class="acheck" ${on ? "checked" : ""} data-input="iToggle"><span><span class="w7" style="font-size:13.5px">${label}</span>${help ? `<span class="w5 muted" style="display:block;font-size:12px;margin-top:2px">${help}</span>` : ""}</span></label>`;
const pill = (ok, yes, no) => `<span class="apill" style="text-transform:none;padding:4px 10px;background:var(${ok ? "--upSoft" : "--warnSoft"});color:var(${ok ? "--up" : "--warn"})">${ok ? yes : no}</span>`;


const loadR = () => cache.need("i:routing", () => aapi("/integrations/routing"));
const R = { busy: false };
function routingCard(){
  const e = loadR();
  if (st(e) !== "ok") return "";
  const v = e.d.exchange || "";
  const opt = (k, l) => `<option value="${k}" ${v === k ? "selected" : ""}>${l}</option>`;
  return `<form class="acard" style="padding:16px 20px;margin-bottom:16px" data-form="rSave"><div class="row" style="gap:14px;flex-wrap:wrap;align-items:flex-end">
    <div style="flex:1;min-width:240px"><label class="alabel" for="r-ex">Partners' new IPO applications go to</label><select id="r-ex" name="exchange" class="ainp">${opt("", "No exchange (kept in IPO Saathi only)")}${opt("BSE", "BSE iBBS")}${opt("NSE", "NSE eIPO")}</select></div>
    <button class="pbtn2" ${R.busy ? "disabled" : ""}>${R.busy ? spinner() : "Save"}</button></div>
    <p class="w5 muted" style="font-size:12px;margin-top:8px;line-height:18px">Each application is sent to one exchange only, fixed when it is placed. NSE SME IPOs always go to NSE and BSE SME IPOs to BSE. If that exchange's bidding is off, the application is kept here and not sent. Changing this does not move applications already placed.</p></form>`;
}
const tabs = (cur) => routingCard() + `<nav class="afilter" aria-label="Exchanges" style="margin-bottom:16px">${[["/integrations", "NSE eIPO"], ["/integrations/bse", "BSE iBBS"]].map(([h, l]) => `<a href="#${h}" class="achip" style="text-decoration:none;${h === cur ? "background:var(--brand);color:#fff" : ""}" ${h === cur ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`;

function nseScreen(){
  const e = load(), s = st(e);
  if (s !== "ok") return ashell("/integrations", "Integrations", s === "loading" ? aLoading("form") : aError("integration settings"));
  const v = e.d, c = { ...v.config, ...(I.draft || {}) };
  const pwHelp = v.passwordSet ? "A password is saved. Leave empty to keep it." : "Not saved yet.";
  const qpwHelp = v.queryPasswordSet ? "A password is saved. Leave empty to keep it." : "Not saved yet.";
  const envOpt = (k, l) => `<option value="${k}" ${c.environment === k ? "selected" : ""}>${l}</option>`;
  const errCount = Object.keys(I.err).filter(k => k !== "_form").length;
  const banner = errCount ? `Fix ${errCount} field${errCount > 1 ? "s" : ""} below before saving.` : I.err._form || "";

  const statusCard = `<section class="acard" style="padding:20px;margin-bottom:16px" aria-labelledby="i-st"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><div><h2 id="i-st" class="w8" style="font-size:15px">NSE eIPO</h2>
      <p class="w5 muted" style="font-size:12.5px;margin-top:4px;line-height:18px">Official IPO list, price band, lot size, dates and live category-wise subscription from NSE. GMP still comes from Apify or your manual updates.</p></div>
      <div class="row" style="gap:8px;flex-wrap:wrap">${pill(v.active, "On", v.config.enabled ? "On, but incomplete" : "Off")}${pill(v.ready, "Credentials saved", "Missing: " + esc(v.missing.join(", ")))}</div></div>
    ${v.encryption !== "ok" && v.encryption !== "test-key" ? `<p role="alert" class="w6" style="font-size:12.5px;color:var(--down);margin-top:10px">PAN_ENC_KEY is ${esc(v.encryption)} on the server, so passwords cannot be saved.</p>` : ""}
    ${v.loginBlocked ? `<div role="alert" class="w6" style="font-size:12.5px;line-height:18px;color:var(--down);background:var(--downSoft);padding:10px 12px;border-radius:10px;margin-top:12px">NSE rejected the login (${esc(fmtTs(v.loginBlocked.at))}): ${esc(v.loginBlocked.reason)}<br>Syncs have stopped calling NSE so the user id isn't locked (NSE locks it after 5 wrong attempts). Fix the details and save, then test once. If the id is already locked, ask NSE to unlock it: msm@nse.co.in · 1800-266-00-50.</div>` : ""}
    ${v.passwordDaysLeft !== null ? `<p class="w6" style="font-size:12.5px;margin-top:10px;color:var(${v.passwordDaysLeft < 15 ? "--down" : "--muted"})">NSE password changed ${esc(fmtTs(v.passwordChangedAt))} · ${v.passwordDaysLeft >= 0 ? `expires in ${v.passwordDaysLeft} days` : "expired"}</p>` : ""}
    <div class="row" style="gap:12px;margin-top:14px;flex-wrap:wrap"><button class="abtn" style="height:42px;font-size:13.5px" data-act="iTest" data-testid="nse-test" ${I.testing || !v.ready ? "disabled" : ""}>${I.testing ? spinner(true) : ic("refresh", 16, "#fff", 2.4)}<span>${I.testing ? "Testing…" : "Test connection"}</span></button>
      <a class="pbtn2" href="#/sync" style="height:42px">Open data sync</a></div>
    ${v.lastTest ? `<div style="margin-top:14px" role="status"><p class="w7" style="font-size:13px">Last test ${esc(fmtTs(v.lastTest.at))}: ${v.lastTest.ok ? `<span style="color:var(--up)">passed</span>` : `<span style="color:var(--down)">failed</span>`}</p>
      <ul style="margin:6px 0 0;padding:0;list-style:none">${v.lastTest.steps.map(x => `<li class="row w5" style="gap:8px;font-size:12.5px;margin:4px 0;align-items:flex-start">${x.ok === false ? ic("x", 15, "var(--down)", 2.6) : x.ok ? ic("check", 15, "var(--up)", 2.6) : ic("clock", 15, "var(--muted)")}<span><b class="w7">${esc(x.label)}</b> · ${esc(x.detail)}</span></li>`).join("")}</ul></div>` : ""}
  </section>`;

  const form = `<form data-form="iNse" novalidate>
    ${banner ? `<div role="alert" class="w6" style="font-size:13px;color:var(--down);background:var(--downSoft);padding:12px;border-radius:10px;margin-bottom:16px">${esc(banner)}</div>` : ""}
    <section class="acard" style="padding:20px;margin-bottom:16px"><h2 class="w8" style="font-size:15px">Web API login</h2>
      <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">The member code, login id and password NSE issued for the eIPO Web API. NSE must also whitelist this server's IP address.</p>
      ${check("enabled", "Use NSE for IPO data", c.enabled, "When on, every data sync reads NSE as well. Turn it on once the connection test passes.")}
      <div class="arow"><div style="flex:1;min-width:200px"><label class="alabel" for="i-environment">Environment</label><select id="i-environment" name="environment" class="ainp" data-input="iToggle">${envOpt("production", "Production · eipo.nseindia.com")}${envOpt("uat", "UAT (test) · uat-ipo.nseindia.com")}${envOpt("custom", "Custom URL")}</select></div>
        ${c.environment === "custom" ? field("baseUrl", "Web API base URL", c.baseUrl, { type: "url", help: "Without /v1, e.g. https://eipo.nseindia.com/eipo", flex: 2 }) : `<div style="flex:2;min-width:200px"><p class="alabel">Web API address</p><p class="w6" style="font-size:13px;padding-top:12px">${esc(v.config.environment === c.environment ? v.webBaseUrl : (v.defaults.urls[c.environment] || ""))}/v1</p></div>`}</div>
      <div class="arow">${field("member", "Member / bank code", c.member, { extra: 'maxlength="10" autocomplete="off" spellcheck="false"' })}${field("loginId", "Login id", c.loginId, { extra: 'maxlength="30" autocomplete="off" spellcheck="false"' })}
        ${field("password", "Password", c.password || "", { type: "password", help: pwHelp, extra: 'autocomplete="new-password" maxlength="64"' })}</div>
      ${v.passwordSet ? check("clearPassword", "Remove the saved password", c.clearPassword) : ""}
    </section>
    <section class="acard" style="padding:20px;margin-bottom:16px"><h2 class="w8" style="font-size:15px">Query Server (live subscription)</h2>
      <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">Category-wise demand for open IPOs (/mktdata/v1/catwise). NSE may give the same login or a separate one.</p>
      ${check("querySameLogin", "Same member code, login id and password as the Web API", c.querySameLogin !== false)}
      ${c.querySameLogin === false ? `<div class="arow">${field("queryMember", "Member code", c.queryMember, { extra: 'maxlength="10" autocomplete="off"' })}${field("queryLoginId", "Login id", c.queryLoginId, { extra: 'maxlength="30" autocomplete="off"' })}${field("queryPassword", "Password", c.queryPassword || "", { type: "password", help: qpwHelp, extra: 'autocomplete="new-password" maxlength="64"' })}</div>${v.queryPasswordSet ? check("clearQueryPassword", "Remove the saved Query Server password", c.clearQueryPassword) : ""}` : ""}
      <div class="arow">${field("queryBaseUrl", "Query Server base URL (optional)", c.queryBaseUrl, { type: "url", help: `Leave empty to use ${esc(v.queryBaseUrl)}`, flex: 2 })}</div>
    </section>
    <section class="acard" style="padding:20px;margin-bottom:16px"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><h2 class="w8" style="font-size:15px">Bidding through NSE</h2>${pill(v.biddingActive, "Sending applications", "Not sending")}</div>
      <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">Partners' UPI applications that are routed to NSE are placed, changed and cancelled there, and NSE's reply shows on each application. Applications saved before this was switched on are never sent.</p>
      ${check("sendBids", "Send partner applications to NSE", c.sendBids, "These are real bids with real UPI mandates. Switch on only after NSE has confirmed bidding for this login and the test bid has passed.")}
      ${I.err.sendBids ? `<p class="aerr" role="alert">${esc(I.err.sendBids)}</p>` : ""}
      <p class="w7" style="font-size:13.5px;margin-top:14px">NSE test system (UAT) login</p>
      <p class="w5 muted" style="font-size:12px;margin-top:2px;line-height:18px">Used only by the test bid. NSE issues it separately from the live login.</p>
      <div class="arow">${field("uatMember", "UAT member code", c.uatMember, { extra: 'maxlength="10" autocomplete="off" spellcheck="false"' })}${field("uatLoginId", "UAT login id", c.uatLoginId, { extra: 'maxlength="30" autocomplete="off" spellcheck="false"' })}${field("uatPassword", "UAT password", c.uatPassword || "", { type: "password", help: v.uatPasswordSet ? "A password is saved. Leave empty to keep it." : "Not saved yet.", extra: 'autocomplete="new-password" maxlength="64"' })}</div>
      ${v.uatPasswordSet ? check("clearUatPassword", "Remove the saved UAT password", c.clearUatPassword) : ""}
      <button type="button" class="pbtn2" style="margin-top:12px" data-act="iBidTest" data-testid="nse-bid-test" ${I.bidTesting || !v.uatReady ? "disabled" : ""}>${I.bidTesting ? spinner() : "Run a test bid on UAT"}</button>
      ${v.lastBidTest ? `<div style="margin-top:12px" role="status"><p class="w7" style="font-size:13px">Last test bid ${esc(fmtTs(v.lastBidTest.at))}: ${v.lastBidTest.ok ? `<span style="color:var(--up)">passed</span>` : `<span style="color:var(--down)">failed</span>`}</p>${stepsList(v.lastBidTest)}</div>` : ""}
    </section>
    <section class="acard" style="padding:20px;margin-bottom:16px"><h2 class="w8" style="font-size:15px">What to sync</h2>
      ${check("importIpos", "Add and update IPOs from the NSE IPO master", c.importIpos !== false, "Name, price band, lot, issue size, open and close dates. Allotment (T+1) and listing (T+3) dates are worked out from the close date and NSE holidays. Locked fields are never overwritten.")}
      ${check("updateSubs", "Update live subscription from NSE", c.updateSubs !== false, "Every 30 minutes during market hours, for IPOs that are open.")}
      ${check("includeSme", "Include SME IPOs", c.includeSme !== false)}
      ${check("excludeAnchor", "Leave out the anchor portion of QIB (mainboard)", c.excludeAnchor !== false, "60% of the QIB quota goes to anchor investors before the issue opens and is not bid on NSE.")}
      <div class="arow"><div style="flex:1;min-width:200px"><label class="alabel" for="i-unit">NSE “issueSize” is in</label><select id="i-unit" name="issueSizeUnit" class="ainp"><option value="shares" ${c.issueSizeUnit !== "rupees" ? "selected" : ""}>Shares</option><option value="rupees" ${c.issueSizeUnit === "rupees" ? "selected" : ""}>Rupees</option></select></div>
        ${field("userAgent", "User-Agent sent to NSE", c.userAgent, { help: `Default ${esc(v.defaults.userAgent)}`, extra: 'maxlength="80"' })}</div>
      <p class="w5 muted" style="font-size:12px;margin-top:8px;line-height:18px">Subscription uses each IPO's reservation split from Issue details when it is filled in, and 50% QIB / 15% NII / 35% retail otherwise.</p>
    </section>
    <div class="row" style="gap:12px;margin-bottom:24px"><button class="abtn" data-testid="nse-save" ${I.busy ? "disabled" : ""}>${I.busy ? spinner(true) : "Save settings"}</button>${v.updatedAt ? `<span class="w5 muted" style="font-size:12px">Last saved ${esc(fmtTs(v.updatedAt))}${v.updatedBy ? ` by ${esc(v.updatedBy)}` : ""}</span>` : ""}</div>
  </form>`;

  const pe = I.pwErr;
  const pwCard = `<form class="acard" style="padding:20px;margin-bottom:16px" data-form="iPw" novalidate><h2 class="w8" style="font-size:15px">Change NSE password</h2>
    <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">NSE asks for a new password on the first login and every 365 days. This changes it at NSE and saves it here only if NSE accepts it. 12–15 characters with a letter, a number and a special character; not one of your last 5.</p>
    <div class="arow"><div style="flex:1;min-width:200px"><label class="alabel" for="i-np">New password</label><input id="i-np" name="newPassword" type="password" class="ainp" autocomplete="new-password" maxlength="15" ${pe.newPassword ? 'aria-invalid="true" aria-describedby="ie-np"' : ""}>${pe.newPassword ? `<p class="aerr" id="ie-np">${esc(pe.newPassword)}</p>` : ""}</div>
      <div style="flex:1;min-width:200px"><label class="alabel" for="i-np2">Type it again</label><input id="i-np2" name="confirm" type="password" class="ainp" autocomplete="new-password" maxlength="15" ${pe.confirm ? 'aria-invalid="true" aria-describedby="ie-np2"' : ""}>${pe.confirm ? `<p class="aerr" id="ie-np2">${esc(pe.confirm)}</p>` : ""}</div></div>
    ${pe._form ? `<p role="alert" class="aerr">${esc(pe._form)}</p>` : ""}
    <button class="pbtn2" style="margin-top:12px" ${I.pwBusy || !v.passwordSet ? "disabled" : ""}>${I.pwBusy ? spinner() : "Change password at NSE"}</button></form>`;

  return ashell("/integrations", "Integrations", tabs("/integrations") + statusCard + form + pwCard);
}

export function iScreen(sub){
  if (sub === "/integrations/bse") return bseScreen();
  if (sub !== "/integrations") return null;
  return nseScreen();
}

export const IACT = {
  async iTest(){
    if (I.testing) return;
    I.testing = true; rerender();
    try {
      const r = await aapi("/integrations/nse/test", { method: "POST", body: {} });
      toast(r && r.ok ? "NSE connection works." : "NSE connection test failed. See the steps below.", 96);
    } catch (e){ toast(errMsg(e), 96); }
    I.testing = false; cache.refresh("i:nse"); invalidate("audit"); rerender(); focusSoon("[data-act=iTest]");
  },
};

IACT.iBidTest = async () => {
  if (I.bidTesting) return;
  I.bidTesting = true; rerender();
  try {
    const r = await aapi("/integrations/nse/test-bid", { method: "POST", body: {} });
    toast(r && r.ok ? "The UAT test bid worked." : "The UAT test bid failed. See the steps.", 96);
  } catch (e){ toast(errMsg(e), 96); }
  I.bidTesting = false; cache.refresh("i:nse"); invalidate("audit"); rerender(); focusSoon("[data-act=iBidTest]");
};

export const IFORMS = {
  async iNse(f){
    if (I.busy) return;
    const body = readForm(f);
    I.draft = body; I.busy = true; I.err = {}; rerender();
    try {
      const v = await aapi("/integrations/nse", { method: "PUT", body });
      cache.set("i:nse", v);
      I.draft = null; I.busy = false; invalidate("sync", "audit"); rerender();
      toast("NSE settings saved.", 96);
    } catch (e){
      I.busy = false;
      I.err = e && e.fields ? Object.fromEntries(Object.entries(e.fields).map(([k, m]) => [k, String(m)])) : { _form: errMsg(e) };
      if (I.draft){ I.draft.password = ""; I.draft.queryPassword = ""; I.draft.uatPassword = ""; }
      rerender(); focusSoon("[aria-invalid=true]"); toast(errMsg(e), 96);
    }
  },
  async iPw(f){
    if (I.pwBusy) return;
    const np = f.elements.newPassword.value, c2 = f.elements.confirm.value;
    I.pwErr = {};
    if (!np) I.pwErr.newPassword = "Enter the new password.";
    else if (np !== c2) I.pwErr.confirm = "The two passwords don't match.";
    if (Object.keys(I.pwErr).length){ rerender(); focusSoon("[aria-invalid=true]"); return; }
    I.pwBusy = true; rerender();
    try {
      await aapi("/integrations/nse/password", { method: "POST", body: { newPassword: np } });
      I.pwBusy = false; cache.refresh("i:nse"); invalidate("audit"); rerender(); toast("Password changed at NSE and saved.", 96);
    } catch (e){
      I.pwBusy = false;
      I.pwErr = e && e.fields && e.fields.newPassword ? { newPassword: String(e.fields.newPassword) } : { _form: errMsg(e) };
      rerender(); toast(errMsg(e), 96);
    }
  },
};

/* Re-render on switches that show / hide fields, keeping what was typed. → true when handled. */
export function iChange(e){
  if (e.target.dataset.input === "bToggle"){
    const bf = e.target.closest("form[data-form=bSave]");
    if (!bf) return false;
    B.draft = readB(bf); rerender(); focusSoon(`[name=${e.target.name}]`); return true;
  }
  if (e.target.dataset.input !== "iToggle") return false;
  const f = e.target.closest("form[data-form=iNse]");
  if (!f) return false;
  const name = e.target.name;
  I.draft = readForm(f);
  if (name === "querySameLogin" || name === "environment"){ rerender(); focusSoon(`[name=${name}]`); }
  return true;
}

/* ---------------------------------------------------------------- BSE iBBS ------------------------------------------- */
const B = { err: {}, busy: false, run: "", file: false, fileErr: {}, pwBusy: false, pwErr: {}, draft: null };
const loadB = () => cache.need("i:bse", () => aapi("/integrations/bse"));
const B_CHECKS = ["enabled", "sendBids", "fetchStatus", "fetchAllotment", "clearPassword", "clearChecksumKey", "clearChecksumIv"];
const B_TEXTS = ["environment", "orderBaseUrl", "messageBaseUrl", "member", "loginId", "ibbsId", "password", "checksumKey", "checksumIv", "hniCode", "testSymbol"];
function readB(f){
  const d = {};
  B_CHECKS.forEach(k => { if (f.elements[k]) d[k] = f.elements[k].checked; });
  B_TEXTS.forEach(k => { if (f.elements[k]) d[k] = f.elements[k].value; });
  return d;
}
const bfield = (name, label, value, o = {}) => { const keep = I.err; I.err = B.err; const h = field(name, label, value, o); I.err = keep; return h; };
const stepsList = (t) => `<ul style="margin:6px 0 0;padding:0;list-style:none">${t.steps.map(x => `<li class="row w5" style="gap:8px;font-size:12.5px;margin:4px 0;align-items:flex-start">${x.ok === false ? ic("x", 15, "var(--down)", 2.6) : x.ok ? ic("check", 15, "var(--up)", 2.6) : ic("clock", 15, "var(--muted)")}<span><b class="w7">${esc(x.label)}</b> · ${esc(x.detail)}</span></li>`).join("")}</ul>`;
const runBtn = (act, label, busyLabel, dis) => `<button class="pbtn2" style="height:42px" data-act="${act}" ${B.run || dis ? "disabled" : ""}>${B.run === act ? spinner() : ""}<span>${B.run === act ? busyLabel : label}</span></button>`;
const secretHelp = (set) => set ? "Saved. Leave empty to keep it." : "Not saved yet.";

function bseScreen(){
  const e = loadB(), s = st(e);
  if (s !== "ok") return ashell("/integrations", "Integrations", tabs("/integrations/bse") + (s === "loading" ? aLoading("form") : aError("BSE settings")));
  const v = e.d, c = { ...v.config, ...(B.draft || {}) };
  const errCount = Object.keys(B.err).filter(k => k !== "_form").length;
  const banner = errCount ? `Fix ${errCount} field${errCount > 1 ? "s" : ""} below before saving.` : B.err._form || "";
  const la = v.lastAllotment, ls = v.lastSend, lst = v.lastStatus;
  const runs = [
    ls ? `<li class="w5" style="font-size:12.5px;margin:4px 0"><b class="w7">Bids sent</b> ${esc(fmtTs(ls.at))}: ${ls.sent} sent, ${ls.accepted} accepted, ${ls.rejected} rejected${ls.errors && ls.errors.length ? ` · <span style="color:var(--down)">${esc(ls.errors.slice(0, 3).join(" · "))}</span>` : ""}</li>` : "",
    lst ? `<li class="w5" style="font-size:12.5px;margin:4px 0"><b class="w7">Status</b> ${esc(fmtTs(lst.at))}: ${lst.checked} checked, ${lst.updated} updated${lst.errors && lst.errors.length ? ` · <span style="color:var(--down)">${esc(lst.errors.slice(0, 3).join(" · "))}</span>` : ""}</li>` : "",
    la ? `<li class="w5" style="font-size:12.5px;margin:4px 0"><b class="w7">Allotment</b> ${esc(fmtTs(la.at))}: ${la.results.map(r => `${esc(r.ipo)}${r.symbol ? ` (${esc(r.symbol)})` : ""} ${r.error ? `<span style="color:var(--down)">${esc(r.error)}</span>` : r.skipped ? esc(r.skipped) : `${r.updated} updated`}`).join(" · ")}</li>` : "",
  ].join("");

  const statusCard = `<section class="acard" style="padding:20px;margin-bottom:16px" aria-labelledby="b-st"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><div><h2 id="b-st" class="w8" style="font-size:15px">BSE iBBS</h2>
      <p class="w5 muted" style="font-size:12.5px;margin-top:4px;line-height:18px">Sends partners' UPI applications to BSE (new, modify, cancel), follows their DP and UPI mandate status, and fetches allotment. Uses BSE's iBBS API with basic security (v1).</p></div>
      <div class="row" style="gap:8px;flex-wrap:wrap">${pill(v.active, "On", v.config.enabled ? "On, but incomplete" : "Off")}${pill(v.active && v.config.sendBids, "Sending bids", "Not sending bids")}${pill(v.ready, "Credentials saved", "Missing: " + esc(v.missing.join(", ")))}</div></div>
    ${v.encryption !== "ok" && v.encryption !== "test-key" ? `<p role="alert" class="w6" style="font-size:12.5px;color:var(--down);margin-top:10px">PAN_ENC_KEY is ${esc(v.encryption)} on the server, so secrets cannot be saved.</p>` : ""}
    ${v.passwordDaysLeft !== null ? `<p class="w6" style="font-size:12.5px;margin-top:10px;color:var(${v.passwordDaysLeft < 4 ? "--down" : "--muted"})">BSE password changed ${esc(fmtTs(v.passwordChangedAt))} · ${v.passwordDaysLeft >= 0 ? `expires in ${v.passwordDaysLeft} day${v.passwordDaysLeft === 1 ? "" : "s"}` : "expired"} (BSE passwords last 15 days)</p>` : v.passwordSet ? `<p class="w6" style="font-size:12.5px;margin-top:10px;color:var(--muted)">BSE passwords expire every 15 days. Change it below so the app knows when.</p>` : ""}
    <div class="row" style="gap:10px;margin-top:14px;flex-wrap:wrap"><button class="abtn" style="height:42px;font-size:13.5px" data-act="bTest" data-testid="bse-test" ${B.run || !v.ready ? "disabled" : ""}>${B.run === "bTest" ? spinner(true) : ic("refresh", 16, "#fff", 2.4)}<span>${B.run === "bTest" ? "Testing…" : "Test connection"}</span></button>
      ${runBtn("bSend", "Send pending bids now", "Sending…", !v.active || !v.config.sendBids)}${runBtn("bStatus", "Refresh bid status", "Checking…", !v.active)}${runBtn("bAllot", "Fetch allotment now", "Fetching…", !v.ready)}</div>
    ${v.lastTest ? `<div style="margin-top:14px" role="status"><p class="w7" style="font-size:13px">Last test ${esc(fmtTs(v.lastTest.at))}: ${v.lastTest.ok ? `<span style="color:var(--up)">passed</span>` : `<span style="color:var(--down)">failed</span>`}</p>${stepsList(v.lastTest)}</div>` : ""}
    ${runs ? `<ul style="margin:12px 0 0;padding:0;list-style:none">${runs}</ul>` : ""}
  </section>`;

  const envOpt = (k, l) => `<option value="${k}" ${c.environment === k ? "selected" : ""}>${l}</option>`;
  const urlInfo = c.environment === "custom"
    ? `<div class="arow">${bfield("orderBaseUrl", "Bidding API address", c.orderBaseUrl, { type: "url", flex: 1, extra: 'spellcheck="false"' })}${bfield("messageBaseUrl", "Message API address", c.messageBaseUrl, { type: "url", flex: 1, extra: 'spellcheck="false"' })}</div>`
    : `<p class="w5 muted" style="font-size:12px;margin-top:6px;line-height:18px">Bidding: ${esc((v.defaults.urls[c.environment] || {}).order || "")}/v1<br>Message: ${esc((v.defaults.urls[c.environment] || {}).message || "")}/v1</p>`;
  const form = `<form data-form="bSave" novalidate>
    ${banner ? `<div role="alert" class="w6" style="font-size:13px;color:var(--down);background:var(--downSoft);padding:12px;border-radius:10px;margin-bottom:16px">${esc(banner)}</div>` : ""}
    <section class="acard" style="padding:20px;margin-bottom:16px"><h2 class="w8" style="font-size:15px">API login</h2>
      <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">From BSE / your trading member: member code, API login id, iBBS id, password and the checksum key BSE issues for the API user. BSE must have whitelisted this server's IP.</p>
      ${check("enabled", "Use BSE", c.enabled, "Status and allotment updates run while this is on.")}
      <div class="arow"><div style="flex:1;min-width:200px"><label class="alabel" for="i-benv">Environment</label><select id="i-benv" name="environment" class="ainp" data-input="bToggle">${envOpt("production", "Production (live)")}${envOpt("uat", "UAT (test)")}${envOpt("custom", "Custom addresses")}</select>${urlInfo && c.environment !== "custom" ? urlInfo : ""}</div><div style="flex:2"></div></div>
      ${c.environment === "custom" ? urlInfo : ""}
      <div class="arow">${bfield("member", "Member code", c.member, { extra: 'maxlength="10" autocomplete="off" spellcheck="false"' })}${bfield("loginId", "API login id", c.loginId, { extra: 'maxlength="15" autocomplete="off" spellcheck="false"' })}${bfield("ibbsId", "iBBS id", c.ibbsId, { extra: 'maxlength="10" autocomplete="off" spellcheck="false"' })}</div>
      <div class="arow">${bfield("password", "API password", c.password || "", { type: "password", help: secretHelp(v.passwordSet), extra: 'autocomplete="new-password" maxlength="8"' })}
        ${bfield("checksumKey", "Checksum key", c.checksumKey || "", { type: "password", help: secretHelp(v.checksumKeySet) + " 32 bytes, from BSE.", extra: 'autocomplete="off" maxlength="100"' })}
        ${bfield("checksumIv", "Checksum IV (if BSE gave one)", c.checksumIv || "", { type: "password", help: secretHelp(v.checksumIvSet) + " 16 bytes. Empty = AES-ECB.", extra: 'autocomplete="off" maxlength="60"' })}</div>
      <div class="row" style="gap:18px;flex-wrap:wrap">${v.passwordSet ? check("clearPassword", "Remove the saved password", c.clearPassword) : ""}${v.checksumKeySet ? check("clearChecksumKey", "Remove the saved checksum key", c.clearChecksumKey) : ""}${v.checksumIvSet ? check("clearChecksumIv", "Remove the saved IV", c.clearChecksumIv) : ""}</div>
    </section>
    <section class="acard" style="padding:20px;margin-bottom:16px"><h2 class="w8" style="font-size:15px">What BSE does</h2>
      ${check("sendBids", "Send partners' bids to BSE", c.sendBids, "UPI applications routed to BSE are sent every minute from 10:00 to 17:00 IST on weekdays, with their modifications and cancellations. ASBA applications are not sent (BSE needs the bank's RBI and location codes).")}
      ${check("fetchStatus", "Update DP and UPI mandate status", c.fetchStatus !== false, "Every 5 minutes from 10:00 to 20:00 IST, for applications at BSE.")}
      ${check("fetchAllotment", "Update allotment", c.fetchAllotment !== false, "Hourly from 10:05 to 21:05 IST for IPOs whose allotment date has come. Uses each IPO's BSE symbol, or its NSE symbol.")}
      <div class="arow">${bfield("hniCode", "BSE category code for HNI", c.hniCode, { help: "Individual = IND, Employee = EMP. Confirm the HNI code with BSE.", extra: 'maxlength="5" style="text-transform:uppercase"' })}${bfield("testSymbol", "Test symbol (optional)", c.testSymbol, { help: "The connection test also reads this issue's allotment", extra: 'maxlength="12" style="text-transform:uppercase"' })}<div style="flex:1;min-width:200px"></div></div>
    </section>
    <div class="row" style="gap:12px;margin-bottom:24px"><button class="abtn" data-testid="bse-save" ${B.busy ? "disabled" : ""}>${B.busy ? spinner(true) : "Save settings"}</button>${v.updatedAt ? `<span class="w5 muted" style="font-size:12px">Last saved ${esc(fmtTs(v.updatedAt))}${v.updatedBy ? ` by ${esc(v.updatedBy)}` : ""}</span>` : ""}</div>
  </form>`;

  const pe = B.pwErr;
  const pwCard = `<form class="acard" style="padding:20px;margin-bottom:16px" data-form="bPw" novalidate><h2 class="w8" style="font-size:15px">Change BSE password</h2>
    <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">BSE API passwords expire every 15 days. This changes it at BSE and saves it here only if BSE accepts it. Exactly 8 characters, with upper and lower case letters, a number and a special character.</p>
    <div class="arow"><div style="flex:1;min-width:200px"><label class="alabel" for="b-np">New password</label><input id="b-np" name="newPassword" type="password" class="ainp" autocomplete="new-password" maxlength="8" ${pe.newPassword ? 'aria-invalid="true" aria-describedby="be-np"' : ""}>${pe.newPassword ? `<p class="aerr" id="be-np">${esc(pe.newPassword)}</p>` : ""}</div>
      <div style="flex:1;min-width:200px"><label class="alabel" for="b-np2">Type it again</label><input id="b-np2" name="confirm" type="password" class="ainp" autocomplete="new-password" maxlength="8" ${pe.confirm ? 'aria-invalid="true" aria-describedby="be-np2"' : ""}>${pe.confirm ? `<p class="aerr" id="be-np2">${esc(pe.confirm)}</p>` : ""}</div></div>
    ${pe._form ? `<p role="alert" class="aerr">${esc(pe._form)}</p>` : ""}
    <button class="pbtn2" style="margin-top:12px" ${B.pwBusy || !v.ready ? "disabled" : ""}>${B.pwBusy ? spinner() : "Change password at BSE"}</button></form>`;

  const fe = B.fileErr;
  const fileCard = `<form class="acard" style="padding:20px;margin-bottom:16px" data-form="bFile" novalidate><h2 class="w8" style="font-size:15px">Download allotment file</h2>
    <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">BSE's allotment file (.zip) for one issue, for your member code.</p>
    <div class="arow"><div style="flex:1;min-width:180px"><label class="alabel" for="b-fs">Issue symbol</label><input id="b-fs" name="symbol" class="ainp" maxlength="12" style="text-transform:uppercase" ${fe.symbol ? 'aria-invalid="true" aria-describedby="be-fs"' : ""}>${fe.symbol ? `<p class="aerr" id="be-fs">${esc(fe.symbol)}</p>` : ""}</div>
      <div style="flex:1;min-width:180px"><label class="alabel" for="b-ft">Issue type</label><select id="b-ft" name="issueType" class="ainp"><option value="BB">BB · Book building</option><option value="FP">FP · Fixed price</option><option value="DBT">DBT · Debt</option><option value="FXD">FXD · Rights</option><option value="SSE">SSE · Social stock exchange</option></select>${fe.issueType ? `<p class="aerr">${esc(fe.issueType)}</p>` : ""}</div></div>
    ${fe._form ? `<p role="alert" class="aerr">${esc(fe._form)}</p>` : ""}
    <button class="pbtn2" style="margin-top:12px" ${B.file || !v.ready ? "disabled" : ""}>${B.file ? spinner() : "Download .zip"}</button></form>`;

  return ashell("/integrations", "Integrations", tabs("/integrations/bse") + statusCard + form + pwCard + fileCard);
}

async function bRun(act, path, okText){
  if (B.run) return;
  B.run = act; rerender();
  try { const r = await aapi(path, { method: "POST", body: {} }); toast(okText(r), 96); } catch (e){ toast(errMsg(e), 96); }
  B.run = ""; cache.refresh("i:bse"); invalidate("audit"); rerender(); focusSoon(`[data-act=${act}]`);
}
Object.assign(IACT, {
  bTest: () => bRun("bTest", "/integrations/bse/test", r => r && r.ok ? "BSE connection works." : "BSE connection test failed. See the steps below."),
  bSend: () => bRun("bSend", "/integrations/bse/send", r => r.note || `${r.sent} sent to BSE: ${r.accepted} accepted, ${r.rejected} rejected.`),
  bStatus: () => bRun("bStatus", "/integrations/bse/status", r => r.note || `${r.checked} checked, ${r.updated} updated.`),
  bAllot: () => bRun("bAllot", "/integrations/bse/allotment", r => `Allotment fetched: ${(r.results || []).reduce((a, x) => a + (x.updated || 0), 0)} applications updated.`),
});

Object.assign(IFORMS, {
  async rSave(f){
    if (R.busy) return;
    R.busy = true; rerender();
    try { cache.set("i:routing", await aapi("/integrations/routing", { method: "PUT", body: { exchange: f.elements.exchange.value } })); toast("Saved.", 96); } catch (e){ toast(errMsg(e), 96); }
    R.busy = false; invalidate("audit"); rerender();
  },
  async bSave(f){
    if (B.busy) return;
    const body = readB(f);
    B.draft = body; B.busy = true; B.err = {}; rerender();
    try {
      const v = await aapi("/integrations/bse", { method: "PUT", body });
      cache.set("i:bse", v);
      B.draft = null; B.busy = false; invalidate("audit"); rerender();
      toast("BSE settings saved.", 96);
    } catch (e){
      B.busy = false;
      B.err = e && e.fields ? Object.fromEntries(Object.entries(e.fields).map(([k, m]) => [k, String(m)])) : { _form: errMsg(e) };
      if (B.draft){ B.draft.password = ""; B.draft.checksumKey = ""; B.draft.checksumIv = ""; }
      rerender(); focusSoon("[aria-invalid=true]"); toast(errMsg(e), 96);
    }
  },
  async bPw(f){
    if (B.pwBusy) return;
    const np = f.elements.newPassword.value, c2 = f.elements.confirm.value;
    B.pwErr = {};
    if (!np) B.pwErr.newPassword = "Enter the new password.";
    else if (np !== c2) B.pwErr.confirm = "The two passwords don't match.";
    if (Object.keys(B.pwErr).length){ rerender(); focusSoon("[aria-invalid=true]"); return; }
    B.pwBusy = true; rerender();
    try {
      await aapi("/integrations/bse/password", { method: "POST", body: { newPassword: np } });
      B.pwBusy = false; cache.refresh("i:bse"); invalidate("audit"); rerender(); toast("Password changed at BSE and saved.", 96);
    } catch (e){
      B.pwBusy = false;
      B.pwErr = e && e.fields && e.fields.newPassword ? { newPassword: String(e.fields.newPassword) } : { _form: errMsg(e) };
      rerender(); toast(errMsg(e), 96);
    }
  },
  async bFile(f){
    if (B.file) return;
    const symbol = f.elements.symbol.value.trim().toUpperCase(), issueType = f.elements.issueType.value;
    B.fileErr = {};
    if (!symbol){ B.fileErr.symbol = "Enter the issue symbol."; rerender(); focusSoon("[aria-invalid=true]"); return; }
    B.file = true; rerender();
    try {
      const r = await aapi("/integrations/bse/allotment-file", { method: "POST", body: { symbol, issueType } });
      const bin = atob(r.base64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
      const a = document.createElement("a"); a.href = url; a.download = r.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast("Allotment file downloaded.", 96);
    } catch (e){
      B.fileErr = e && e.fields ? Object.fromEntries(Object.entries(e.fields).map(([k, m]) => [k, String(m)])) : { _form: errMsg(e) };
      toast(errMsg(e), 96);
    }
    B.file = false; invalidate("audit"); rerender();
  },
});
