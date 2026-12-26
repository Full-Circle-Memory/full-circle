// App screenshots with made-up sample data, for docs and design work. The built UI
// (app/dist) runs in Chromium and every /api call is answered from scripts/sample-data.mjs, so no
// real data can ever end up in a shot. Usage: node scripts/sample-shots.mjs [outDir]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ZONE, now, state, ais, routes, EVERY, CONNECTED, CONNECTED_FROM } from "./sample-data.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] || path.join(root, "shots/app"));
const PORT = 4792;
const base = `http://localhost:${PORT}/`;

const srv = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], { cwd: path.join(root, "app"), stdio: "ignore" });
for (let i = 0; i < 80; i++) {
  try {
    await fetch(base);
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 250));
  }
}
const granted = { fda: "granted", contacts: "granted", calendar: "granted", reminders: "granted", photos: "granted", notifications: "granted", loginItem: "granted", automation: { notes: "granted", messages: "granted", reminders: "granted", systemEvents: "granted" } };
const b = await chromium.launch();
const shot = async (hash, name, after, viewport = { width: 1400, height: 920 }, layout = null, over = {}) => {
  const page = await b.newPage({ viewport, deviceScaleFactor: 2, isMobile: viewport.width < 600, hasTouch: viewport.width < 600, timezoneId: ZONE });
  await page.clock.setFixedTime(now);
  await page.addInitScript((g) => {
    localStorage.setItem("oc.onboarded", "1");
    window.ocNative = { perms: async () => g, request: async () => g, openPane: async () => {}, setLoginItem: async () => g };
  }, granted);
  await page.route("**/api/**", (r) => {
    const u = new URL(r.request().url());
    if (u.pathname === "/api/events") return r.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: ": hi\n\n" });
    if (layout && u.pathname === "/api/layout") return r.fulfill({ json: { widgets: layout, connected: {} } });
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(over[u.pathname] ?? (CONNECTED.some((w) => u.pathname === `/api/widgets/${w.id}`) ? over.widgets : null) ?? routes(u)) });
  });
  await page.goto(base + (layout ? "?full" : "") + "#" + hash);
  await page.waitForTimeout(1200);
  if (after) await after(page);
  await page.screenshot({ path: path.join(out, name + ".png"), clip: viewport.clip });
  await page.close();
};
try {
  await shot("overview", "overview");
  // One chart in each of its views, with a point read.
  for (const [card, views] of [["finance", ["months", "categories", "worth"]], ["body", ["all", "sleep", "activity", "weight"]]])
    for (const v of views)
      await shot(`overview?${card === "body" ? "health" : card}=${v}`, `${card}-${v}`, async (page) => {
        const it = page.locator(`#widget-${card}`);
        await it.scrollIntoViewIfNeeded();
        await it.screenshot({ path: path.join(out, `card-${card}-${v}.png`) });
      });
  await shot("overview", "widgets", (page) => page.getByRole("button", { name: "Widgets" }).click().then(() => page.waitForTimeout(400)));
  await shot("overview", "day", async (page) => {
    await page.getByRole("button", { name: "Day before" }).click();
    await page.getByRole("button", { name: "Day before" }).evaluate((e) => e.closest("section").scrollIntoView({ block: "center" }));
    await page.waitForTimeout(600);
  });
  await shot("overview", "map", async (page) => {
    await page.locator("#widget-places").evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.getByRole("button", { name: "Denver, 3 days" }).hover();
    await page.waitForTimeout(200);
  });
  await shot("overview", "widgets-all", null, { width: 1280, height: 3600 }, EVERY);
  await shot("overview", "phone-widgets-connected", null, { width: 390, height: 1300 }, CONNECTED);
  // The money and health widgets: connected, then not.
  await shot("overview", "widgets-connected", null, { width: 1280, height: 1100 }, CONNECTED);
  await shot("overview", "widgets-to-connect", null, { width: 1280, height: 500 }, CONNECTED, { "/api/state": { ...state, sources: state.sources.map((s) => (CONNECTED_FROM.has(s.id) ? { ...s, enabled: false, count: 0, state: "needs_setup", config: {} } : s)) }, widgets: { data: null } });
  await shot("source/notes", "source");
  for (const id of ["files", "slack", "health", "spark", "lunchmoney"]) await shot(`source/${id}`, `source-${id}`);
  await shot("chat/c0ffee01", "chat", null, { width: 1240, height: 815 });
  await shot("overview?sheet=connect", "connect");
  await shot("overview?sheet=settings", "settings");
  // The same two sheets on a Mac with a public address, one web AI connected.
  const web = { ...state, remote: { url: "https://mac.example.ts.net/one-context/mcp", on: true }, ais: [...ais.slice(0, 1), { id: "claude-web-1", name: "Claude on the web", client: "claude", remote: true, sources: ["calendar", "notes", "mail"], createdAt: now, lastCallAt: now - 4 * 60e3, clientInfo: null }] };
  const over = { "/api/state": web, "/api/remote/code": { code: "4821 0937", expiresAt: now + 600e3 } };
  const getCode = (page) => page.getByRole("button", { name: "Get a code" }).click().then(() => page.waitForTimeout(300));
  await shot("overview?sheet=settings", "settings-web", getCode, undefined, null, over);
  await shot("overview?sheet=settings", "phone-settings-web", getCode, { width: 390, height: 844 }, null, over);
  await shot("overview?sheet=connect", "connect-web", null, undefined, null, over);
  await shot("overview?sheet=connect", "connect-web-chatgpt", (page) => page.getByRole("button", { name: "ChatGPT On the web" }).click().then(() => page.waitForTimeout(300)), undefined, null, over);
  await shot("", "phone", null, { width: 390, height: 844, clip: { x: 0, y: 0, width: 390, height: 620 } });
  await shot("overview", "phone-overview", null, { width: 390, height: 844 });
  console.log("shots in", out);
} finally {
  await b.close();
  srv.kill();
}
