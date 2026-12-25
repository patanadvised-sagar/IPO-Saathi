/* Back office — Integrations: NSE eIPO connection (member code, login id, passwords, sync options),
   connection test and NSE password change. Additive module: crm.js asks iScreen() for #/integrations
   and merges IACT / IFORMS. Passwords are write-only: the server only says whether one is saved. */
import { esc, ic, fmtTs, spinner, toast, OFFLINE_MSG } from "/js/kit.js";
import { aapi, cache, ashell, aLoading, aError, st, rerender, invalidate } from "./core.js";

const I = { err: {}, busy: false, testing: false, pwBusy: false, pwErr: {}, draft: null };
const errMsg = e => e && e.offline ? OFFLINE_MSG : (e && e.message) || "Something went wrong. Try again.";
const focusSoon = sel => setTimeout(() => { const el = document.querySelector(sel); if (el) el.focus(); }, 0);
const load = () => cache.need("i:nse", () => aapi("/integrations/nse"));

const CHECKS = ["enabled", "querySameLogin", "importIpos", "updateSubs", "includeSme", "excludeAnchor", "clearPassword", "clearQueryPassword"];
const TEXTS = ["environment", "baseUrl", "queryBaseUrl", "member", "loginId", "queryMember", "queryLoginId", "issueSizeUnit", "userAgent", "password", "queryPassword"];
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


const tabs = (cur) => `<nav class="afilter" aria-label="Exchanges" style="margin-bottom:16px">${[["/integrations", "NSE eIPO"], ["/integrations/bse", "BSE iBBS"]].map(([h, l]) => `<a href="#${h}" class="achip" style="text-decoration:none;${h === cur ? "background:var(--brand);color:#fff" : ""}" ${h === cur ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`;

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
      if (I.draft){ I.draft.password = ""; I.draft.queryPassword = ""; }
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
  if (e.target.dataset.input !== "iToggle") return false;
  const f = e.target.closest("form[data-form=iNse]");
  if (!f) return false;
  const name = e.target.name;
  I.draft = readForm(f);
  if (name === "querySameLogin" || name === "environment"){ rerender(); focusSoon(`[name=${name}]`); }
  return true;
}

/* ---------------------------------------------------------------- BSE iBBS ------------------------------------------- */
const B = { err: {}, busy: false, testing: false, allot: false, file: false, fileErr: {}, draft: null };
const loadB = () => cache.need("i:bse", () => aapi("/integrations/bse"));
const B_CHECKS = ["enabled", "fetchAllotment", "clearPassword"];
const B_TEXTS = ["environment", "baseUrl", "apiVersion", "member", "loginId", "ibbsId", "password", "testSymbol"];
function readB(f){
  const d = {};
  B_CHECKS.forEach(k => { if (f.elements[k]) d[k] = f.elements[k].checked; });
  B_TEXTS.forEach(k => { if (f.elements[k]) d[k] = f.elements[k].value; });
  return d;
}
const bfield = (name, label, value, o = {}) => { const keep = I.err; I.err = B.err; const h = field(name, label, value, o); I.err = keep; return h; };
const stepsList = (t) => `<ul style="margin:6px 0 0;padding:0;list-style:none">${t.steps.map(x => `<li class="row w5" style="gap:8px;font-size:12.5px;margin:4px 0;align-items:flex-start">${x.ok === false ? ic("x", 15, "var(--down)", 2.6) : x.ok ? ic("check", 15, "var(--up)", 2.6) : ic("clock", 15, "var(--muted)")}<span><b class="w7">${esc(x.label)}</b> · ${esc(x.detail)}</span></li>`).join("")}</ul>`;

function bseScreen(){
  const e = loadB(), s = st(e);
  if (s !== "ok") return ashell("/integrations", "Integrations", tabs("/integrations/bse") + (s === "loading" ? aLoading("form") : aError("BSE settings")));
  const v = e.d, c = { ...v.config, ...(B.draft || {}) };
  const errCount = Object.keys(B.err).filter(k => k !== "_form").length;
  const banner = errCount ? `Fix ${errCount} field${errCount > 1 ? "s" : ""} below before saving.` : B.err._form || "";
  const la = v.lastAllotment;

  const statusCard = `<section class="acard" style="padding:20px;margin-bottom:16px" aria-labelledby="b-st"><div class="row" style="justify-content:space-between;gap:12px;flex-wrap:wrap"><div><h2 id="b-st" class="w8" style="font-size:15px">BSE iBBS</h2>
      <p class="w5 muted" style="font-size:12.5px;margin-top:4px;line-height:18px">BSE's member API through your trading member. Today it fetches IPO allotment for your partners' applications and the allotment file. Placing bids on BSE comes once BSE's full API document arrives.</p></div>
      <div class="row" style="gap:8px;flex-wrap:wrap">${pill(v.active, "On", v.config.enabled ? "On, but incomplete" : "Off")}${pill(v.ready, "Credentials saved", "Missing: " + esc(v.missing.join(", ")))}</div></div>
    ${v.encryption !== "ok" && v.encryption !== "test-key" ? `<p role="alert" class="w6" style="font-size:12.5px;color:var(--down);margin-top:10px">PAN_ENC_KEY is ${esc(v.encryption)} on the server, so passwords cannot be saved.</p>` : ""}
    <div class="row" style="gap:12px;margin-top:14px;flex-wrap:wrap"><button class="abtn" style="height:42px;font-size:13.5px" data-act="bTest" data-testid="bse-test" ${B.testing || !v.ready ? "disabled" : ""}>${B.testing ? spinner(true) : ic("refresh", 16, "#fff", 2.4)}<span>${B.testing ? "Testing…" : "Test connection"}</span></button>
      <button class="pbtn2" style="height:42px" data-act="bAllot" data-testid="bse-allot" ${B.allot || !v.ready ? "disabled" : ""}>${B.allot ? spinner() : "Fetch allotment now"}</button></div>
    ${v.lastTest ? `<div style="margin-top:14px" role="status"><p class="w7" style="font-size:13px">Last test ${esc(fmtTs(v.lastTest.at))}: ${v.lastTest.ok ? `<span style="color:var(--up)">passed</span>` : `<span style="color:var(--down)">failed</span>`}</p>${stepsList(v.lastTest)}</div>` : ""}
    ${la ? `<div style="margin-top:14px"><p class="w7" style="font-size:13px">Last allotment fetch ${esc(fmtTs(la.at))} (${la.trigger === "manual" ? "by hand" : "scheduled"})</p><ul style="margin:6px 0 0;padding:0;list-style:none">${la.results.map(r => `<li class="w5" style="font-size:12.5px;margin:4px 0">${r.error ? ic("x", 14, "var(--down)", 2.6) : ic("check", 14, "var(--up)", 2.6)} <b class="w7">${esc(r.ipo)}</b>${r.symbol ? ` (${esc(r.symbol)})` : ""} · ${r.error ? esc(r.error) : r.skipped ? esc("Skipped: " + r.skipped) : `${r.rows} BSE rows, ${r.updated} application${r.updated === 1 ? "" : "s"} updated`}</li>`).join("")}</ul></div>` : ""}
  </section>`;

  const envOpt = (k, l) => `<option value="${k}" ${c.environment === k ? "selected" : ""}>${l}</option>`;
  const form = `<form data-form="bSave" novalidate>
    ${banner ? `<div role="alert" class="w6" style="font-size:13px;color:var(--down);background:var(--downSoft);padding:12px;border-radius:10px;margin-bottom:16px">${esc(banner)}</div>` : ""}
    <section class="acard" style="padding:20px;margin-bottom:16px"><h2 class="w8" style="font-size:15px">API login</h2>
      <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">From BSE / JM Financial: the API address, member code, API login id, password and BBS ID. BSE must have whitelisted this server's IP.</p>
      ${check("enabled", "Use BSE", c.enabled, "When on, allotment is fetched every hour (10:00 to 21:00) for IPOs whose allotment date has come.")}
      <div class="arow"><div style="flex:1;min-width:200px"><label class="alabel" for="i-benv">Environment</label><select id="i-benv" name="environment" class="ainp">${envOpt("production", "Production (live)")}${envOpt("uat", "UAT (test)")}</select></div>
        ${bfield("baseUrl", "API base URL", c.baseUrl, { type: "url", help: "Without the version, exactly as BSE gave it", flex: 2, extra: 'spellcheck="false"' })}
        ${bfield("apiVersion", "API version", c.apiVersion, { help: "Usually v1", extra: 'maxlength="20" spellcheck="false"' })}</div>
      <div class="arow">${bfield("member", "Member code", c.member, { extra: 'maxlength="10" autocomplete="off" spellcheck="false"' })}${bfield("loginId", "API login id", c.loginId, { extra: 'maxlength="30" autocomplete="off" spellcheck="false"' })}${bfield("ibbsId", "BBS ID", c.ibbsId, { extra: 'maxlength="20" autocomplete="off" spellcheck="false"' })}</div>
      <div class="arow">${bfield("password", "API password", c.password || "", { type: "password", help: v.passwordSet ? "A password is saved. Leave empty to keep it." : "Not saved yet.", extra: 'autocomplete="new-password" maxlength="64"' })}
        ${bfield("testSymbol", "Test symbol (optional)", c.testSymbol, { help: "An issue symbol; the connection test also reads its allotment", extra: 'maxlength="12" style="text-transform:uppercase"' })}<div style="flex:1;min-width:200px"></div></div>
      ${v.passwordSet ? check("clearPassword", "Remove the saved password", c.clearPassword) : ""}
      ${check("fetchAllotment", "Update partners' applications from BSE allotment", c.fetchAllotment !== false, "Matched by application number, then by demat account. Sets Allotted / Not allotted and the allotted quantity. Uses each IPO's BSE symbol, or its NSE symbol.")}
    </section>
    <div class="row" style="gap:12px;margin-bottom:24px"><button class="abtn" data-testid="bse-save" ${B.busy ? "disabled" : ""}>${B.busy ? spinner(true) : "Save settings"}</button>${v.updatedAt ? `<span class="w5 muted" style="font-size:12px">Last saved ${esc(fmtTs(v.updatedAt))}${v.updatedBy ? ` by ${esc(v.updatedBy)}` : ""}</span>` : ""}</div>
  </form>`;

  const fe = B.fileErr;
  const fileCard = `<form class="acard" style="padding:20px;margin-bottom:16px" data-form="bFile" novalidate><h2 class="w8" style="font-size:15px">Download allotment file</h2>
    <p class="w5 muted" style="font-size:12px;margin-top:4px;line-height:18px">BSE's allotment file (.zip) for one IPO or debt issue, for your member code.</p>
    <div class="arow"><div style="flex:1;min-width:180px"><label class="alabel" for="b-fs">Issue symbol</label><input id="b-fs" name="symbol" class="ainp" maxlength="12" style="text-transform:uppercase" ${fe.symbol ? 'aria-invalid="true" aria-describedby="be-fs"' : ""}>${fe.symbol ? `<p class="aerr" id="be-fs">${esc(fe.symbol)}</p>` : ""}</div>
      <div style="flex:1;min-width:180px"><label class="alabel" for="b-ft">Issue type</label><input id="b-ft" name="issueType" class="ainp" maxlength="15" placeholder="As in BSE Annexure-I" ${fe.issueType ? 'aria-invalid="true" aria-describedby="be-ft"' : ""}>${fe.issueType ? `<p class="aerr" id="be-ft">${esc(fe.issueType)}</p>` : ""}</div></div>
    ${fe._form ? `<p role="alert" class="aerr">${esc(fe._form)}</p>` : ""}
    <button class="pbtn2" style="margin-top:12px" ${B.file || !v.ready ? "disabled" : ""}>${B.file ? spinner() : "Download .zip"}</button></form>`;

  return ashell("/integrations", "Integrations", tabs("/integrations/bse") + statusCard + form + fileCard);
}

Object.assign(IACT, {
  async bTest(){
    if (B.testing) return;
    B.testing = true; rerender();
    try {
      const r = await aapi("/integrations/bse/test", { method: "POST", body: {} });
      toast(r && r.ok ? "BSE connection works." : "BSE connection test failed. See the steps below.", 96);
    } catch (e){ toast(errMsg(e), 96); }
    B.testing = false; cache.refresh("i:bse"); invalidate("audit"); rerender(); focusSoon("[data-act=bTest]");
  },
  async bAllot(){
    if (B.allot) return;
    B.allot = true; rerender();
    try {
      const r = await aapi("/integrations/bse/allotment", { method: "POST", body: {} });
      const n = (r.results || []).reduce((a, x) => a + (x.updated || 0), 0);
      toast(`Allotment fetched: ${n} application${n === 1 ? "" : "s"} updated.`, 96);
    } catch (e){ toast(errMsg(e), 96); }
    B.allot = false; cache.refresh("i:bse"); invalidate("audit"); rerender(); focusSoon("[data-act=bAllot]");
  },
});

Object.assign(IFORMS, {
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
      if (B.draft) B.draft.password = "";
      rerender(); focusSoon("[aria-invalid=true]"); toast(errMsg(e), 96);
    }
  },
  async bFile(f){
    if (B.file) return;
    const symbol = f.elements.symbol.value.trim().toUpperCase(), issueType = f.elements.issueType.value.trim();
    B.fileErr = {};
    if (!symbol) B.fileErr.symbol = "Enter the issue symbol.";
    if (!issueType) B.fileErr.issueType = "Enter the issue type.";
    if (Object.keys(B.fileErr).length){ rerender(); focusSoon("[aria-invalid=true]"); return; }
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
