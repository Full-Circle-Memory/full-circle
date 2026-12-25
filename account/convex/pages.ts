// Plain HTML for the account web pages. The passkey RP ID is this deployment's .convex.site host.
import { SYMBOL, WORDMARK } from "./brand";
import { esc } from "./lib";

const CSS = `
:root{color-scheme:light dark;--bg:#f6f5f2;--card:#fff;--fg:#1c1b19;--mute:#6b6862;--line:#e4e1da;--btn:#1c1b19;--btnfg:#fff;--bad:#b42318}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1d1d1b;--fg:#f2f0ea;--mute:#9c988f;--line:#2e2d2a;--btn:#f2f0ea;--btnfg:#141413;--bad:#f97066}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Inter",system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px}
main{width:100%;max-width:400px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
h1{font-size:19px;margin:0 0 4px;font-weight:600}p{margin:0 0 16px;color:var(--mute)}.brand{display:flex;align-items:center;gap:7px;margin-bottom:22px}.brand svg{height:24px}.brand svg+svg{height:19px}
button{width:100%;height:40px;border-radius:9px;border:1px solid var(--btn);background:var(--btn);color:var(--btnfg);font:inherit;font-weight:500;cursor:pointer}
button.ghost{background:transparent;color:var(--fg);border-color:var(--line)}button.danger{background:transparent;color:var(--bad);border-color:var(--line)}
button:disabled{opacity:.5;cursor:default}input{width:100%;height:40px;border-radius:9px;border:1px solid var(--line);background:transparent;color:var(--fg);font:inherit;padding:0 12px;margin-bottom:10px}
.stack>*+*{margin-top:10px}hr{border:0;border-top:1px solid var(--line);margin:22px 0}.code{font:600 26px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;text-align:center;padding:16px;border:1px dashed var(--line);border-radius:10px;margin:8px 0 18px}
.row{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--line);font-size:14px}.row:last-child{border:0}.row span:first-child{color:var(--mute)}
.msg{min-height:20px;font-size:13px;color:var(--mute);margin-top:12px}.msg.bad{color:var(--bad)}label{font-size:13px;color:var(--mute);display:block;margin-bottom:6px}
`;

const BRAND = `<div class="brand" role="img" aria-label="Full Circle">${SYMBOL}${WORDMARK}</div>`;

export function page(title: string, body: string, data: Record<string, string> = {}) {
  const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Full Circle</title><meta name="robots" content="noindex"><style>${CSS}</style></head>
<body${attrs}><main>${BRAND}${body}<div class="msg" id="msg" role="status"></div></main><script src="/app.js"></script></body></html>`;
}

export function signInPanel(mail: boolean, intro: string) {
  return `<h1>Sign in</h1><p>${esc(intro)}</p>
<div class="stack"><button id="login">Sign in with a passkey</button></div>
<hr><label for="email">New here? Create an account</label><input id="email" type="email" autocomplete="email webauthn" placeholder="you@example.com">
<div class="stack"><button class="ghost" id="register">Create a passkey</button>${
    mail ? `<button class="ghost" id="magic">Email me a sign-in link</button>` : ""
  }</div>${mail ? "" : `<p style="margin:12px 0 0;font-size:13px">Email sign-in isn't available yet. Use a passkey.</p>`}`;
}

export function accountPanel(me: any) {
  const macs = me.macs.length
    ? me.macs.map((m: any) => `<div class="row"><span>${esc(m.name)}</span><span>${esc(m.model || "Mac")}</span></div>`).join("")
    : `<div class="row"><span>No Macs yet</span><span></span></div>`;
  return `<h1>Your account</h1><p>Your context data stays on your Macs. This account holds only your sign-in, Mac list and an encrypted settings backup.</p>
<div class="row"><span>Email</span><span>${esc(me.email)}${me.emailVerified ? "" : " (unverified)"}</span></div>
<div class="row"><span>Passkeys</span><span>${me.passkeys}</span></div>
<div class="row"><span>Settings backup</span><span>${me.backup ? new Date(me.backup.updatedAt).toISOString().slice(0, 10) : "None"}</span></div>
<hr><label>Macs</label>${macs}<hr>
<div class="stack"><button class="ghost" id="addkey">Add a passkey</button><button class="ghost" id="signout">Sign out</button><button class="danger" id="delete">Delete account</button></div>`;
}

export function devicePanel(code: string, deviceName: string) {
  return `<h1>Sign in on your Mac</h1><p>Check that this code matches the one in Full Circle on <b>${esc(deviceName)}</b>.</p>
<div class="code" id="code">${esc(code)}</div>
<div class="stack"><button id="approve">Approve</button><button class="ghost" id="deny">Deny</button></div>`;
}

export const donePanel = (title: string, text: string) => `<h1>${esc(title)}</h1><p>${esc(text)}</p>`;

export function magicPanel(email: string) {
  return `<h1>Sign in</h1><p>Continue as <b>${esc(email)}</b>.</p><div class="stack"><button id="usemagic">Sign in</button></div>`;
}

/** Client script. Plain navigator.credentials with JSON helpers; no bundle. */
export const APP_JS = `(() => {
const $ = (id) => document.getElementById(id);
const msg = (t, bad) => { const m = $("msg"); m.textContent = t || ""; m.className = bad ? "msg bad" : "msg"; };
const b64u = {
  enc: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, ""),
  dec: (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer; },
};
async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}), credentials: "same-origin" });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || "Something went wrong. Try again.");
  return out;
}
const busy = async (btn, fn) => { if (!btn) return; btn.disabled = true; msg(""); try { await fn(); } catch (e) { msg(e.name === "NotAllowedError" ? "Passkey request was cancelled." : e.message, true); } finally { btn.disabled = false; } };
function credJson(c) {
  const r = c.response, out = { id: c.id, rawId: b64u.enc(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults ? c.getClientExtensionResults() : {}, authenticatorAttachment: c.authenticatorAttachment || undefined, response: { clientDataJSON: b64u.enc(r.clientDataJSON) } };
  if (r.attestationObject) { out.response.attestationObject = b64u.enc(r.attestationObject); out.response.transports = r.getTransports ? r.getTransports() : []; }
  if (r.authenticatorData) { out.response.authenticatorData = b64u.enc(r.authenticatorData); out.response.signature = b64u.enc(r.signature); if (r.userHandle) out.response.userHandle = b64u.enc(r.userHandle); }
  return out;
}
async function register(email) {
  const { challengeId, options: o } = await post("/auth/passkey/register/options", { email });
  o.challenge = b64u.dec(o.challenge); o.user.id = b64u.dec(o.user.id);
  o.excludeCredentials = (o.excludeCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) }));
  const cred = await navigator.credentials.create({ publicKey: o });
  await post("/auth/passkey/register/verify", { challengeId, response: credJson(cred) });
}
async function login() {
  const { challengeId, options: o } = await post("/auth/passkey/login/options", {});
  o.challenge = b64u.dec(o.challenge);
  o.allowCredentials = (o.allowCredentials || []).map((c) => ({ ...c, id: b64u.dec(c.id) }));
  const cred = await navigator.credentials.get({ publicKey: o });
  await post("/auth/passkey/login/verify", { challengeId, response: credJson(cred) });
}
const reload = () => location.reload();
const on = (id, fn) => $(id) && $(id).addEventListener("click", () => busy($(id), fn));
on("login", async () => { await login(); reload(); });
on("register", async () => { const e = $("email").value.trim(); if (!e) throw new Error("Type your email first."); await register(e); reload(); });
on("addkey", async () => { await register(); msg("Passkey added."); setTimeout(reload, 600); });
on("magic", async () => { const e = $("email").value.trim(); if (!e) throw new Error("Type your email first."); const r = await post("/auth/magic/start", { email: e, next: location.pathname + location.search }); msg("Check your email for a sign-in link."); if (r.link) document.body.dataset.devLink = r.link; });
on("usemagic", async () => { const r = await post("/auth/magic/use", { token: document.body.dataset.token }); location.href = r.next || "/"; });
on("signout", async () => { await post("/auth/signout"); reload(); });
on("delete", async () => { if (!confirm("Delete your account? This removes your sign-in, Mac list and settings backup. Data on your Macs is not touched.")) return; await post("/auth/delete"); reload(); });
on("approve", async () => { await post("/auth/device/approve", { userCode: document.body.dataset.code, approve: true }); document.querySelector("main").innerHTML = document.querySelector(".brand").outerHTML + '<h1>Done</h1><p>Your Mac is signed in. You can close this tab and go back to Full Circle.</p>'; });
on("deny", async () => { await post("/auth/device/approve", { userCode: document.body.dataset.code, approve: false }); document.querySelector("main").innerHTML = document.querySelector(".brand").outerHTML + '<h1>Denied</h1><p>That Mac was not signed in.</p>'; });
})();`;
