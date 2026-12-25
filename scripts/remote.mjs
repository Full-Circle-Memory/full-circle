#!/usr/bin/env node
// Give this Mac a public address so Claude and ChatGPT on the web can use Full Circle.
//   node scripts/remote.mjs on|off|status
// Uses Tailscale Funnel on port 443 (Claude reaches no other port). It adds four paths and leaves
// every other path on this Mac's address alone. docs/CONNECTORS.md explains the setup.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TS = process.env.OC_TAILSCALE || "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const PORT = Number(process.env.OC_PORT || 47615);
const PUBLIC_PORT = Number(process.env.OC_PUBLIC_PORT || 47617);
const DATA = process.env.OC_DATA_DIR || path.join(os.homedir(), "Library/Application Support/One Context");
const BASE = "/one-context";
const PATHS = [BASE, ...["oauth-protected-resource", "oauth-authorization-server", "openid-configuration"].map((n) => `/.well-known/${n}${BASE}`)];

const ts = (...args) => execFileSync(TS, args, { encoding: "utf8", timeout: 30_000 });
const target = (p) => `http://127.0.0.1:${PUBLIC_PORT}${p}`;
const host = () => JSON.parse(ts("status", "--json", "--peers=false")).Self.DNSName.replace(/\.$/, "");
const handlers = (h) => JSON.parse(ts("serve", "status", "--json") || "{}").Web?.[`${h}:443`]?.Handlers || {};
const others = (all) => JSON.stringify(Object.entries(all).filter(([p]) => !PATHS.includes(p)).sort());

async function app(body) {
  const token = fs.readFileSync(path.join(DATA, "ui.token"), "utf8").trim();
  const r = await fetch(`http://127.0.0.1:${PORT}/api/remote`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = await r.json();
  if (!r.ok) throw new Error(out.error || `Full Circle said ${r.status}`);
  return out;
}

const cmd = process.argv[2];
const h = host();
const before = handlers(h);
if (cmd === "on") {
  for (const p of PATHS) if (before[p] && before[p].Proxy !== target(p)) throw new Error(`${p} is already used by ${before[p].Proxy}`);
  const { url } = await app({ url: `https://${h}${BASE}`, on: true });
  for (const p of PATHS) ts("funnel", "--bg", "--https=443", `--set-path=${p}`, target(p));
  console.log(url);
} else if (cmd === "off") {
  for (const p of PATHS) if (before[p]?.Proxy === target(p)) ts("funnel", "--https=443", `--set-path=${p}`, "off");
  await app({ on: false }).catch((e) => console.error(e.message));
  console.log("off");
} else {
  for (const p of PATHS) console.log(before[p]?.Proxy === target(p) ? "on " : "off", `https://${h}${p}`);
}
if (others(handlers(h)) !== others(before)) throw new Error("Another path on this address changed. Check: tailscale serve status");
