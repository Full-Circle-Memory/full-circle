// The daemon and everything it started must be gone soon after the app is, however the app went.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const MAIN = fileURLToPath(new URL("../src/main.mjs", import.meta.url));
// Runs inside the daemon: a helper that ignores SIGTERM, like a sync that won't stop.
const HELPER = `data:text/javascript,import{spawn}from"node:child_process";import{isMainThread}from"node:worker_threads";if(isMainThread){const c=spawn("/bin/sh",["-c","trap '' TERM; while :; do sleep 1; done"],{stdio:"ignore"});console.log("helper "+c.pid)}`;

const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(f, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await f()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return false;
}

/** Start the daemon the way the Mac app does: own process group, stdin held by the parent. */
async function daemon(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-life-"));
  const port = await freePort();
  const env = { ...process.env, OC_DATA_DIR: dir, OC_KEYCHAIN_DIR: dir, OC_PORT: String(port), OC_PUBLIC_PORT: String(await freePort()), OC_NO_SYNC: "1", OC_PARENT_PIPE: "1", ...extra };
  const p = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", HELPER, MAIN], { env, detached: true, stdio: ["pipe", "pipe", "ignore"] });
  t.after(() => { try { process.kill(-p.pid, "SIGKILL"); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  assert.ok(await until(() => fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false), 10_000), "daemon came up");
  const helper = Number(/helper (\d+)/.exec(out)?.[1]);
  assert.ok(alive(helper), "helper is running");
  return { p, port, helper };
}

async function allGone({ p, port, helper }, exited) {
  const late = new Promise((r) => setTimeout(r, 2000, "late").unref());
  assert.notEqual(await Promise.race([exited, late]), "late", "daemon left within 2s");
  assert.ok(await until(() => !alive(helper), 1000), "no helper left behind");
  const s = net.createServer().listen(port, "127.0.0.1");
  await once(s, "listening"); // the next launch can have the port
  s.close();
  assert.ok(!alive(p.pid));
}

test("SIGTERM ends the daemon and its helpers", async (t) => {
  const d = await daemon(t);
  const exited = once(d.p, "exit");
  d.p.kill("SIGTERM");
  await allGone(d, exited);
});

test("a force-quit app takes the daemon and its helpers with it", async (t) => {
  const d = await daemon(t);
  const exited = once(d.p, "exit");
  d.p.stdin.destroy(); // what macOS does to the pipe when the app is killed
  await allGone(d, exited);
});

test("without the app's pipe, a closed stdin means nothing", async (t) => {
  const d = await daemon(t, { OC_PARENT_PIPE: "" });
  d.p.stdin.destroy();
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(alive(d.p.pid));
});
