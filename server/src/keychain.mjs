// Secrets in the macOS login Keychain (service "One Context"), never in the data folder.
// Tests and non-Mac runs set OC_KEYCHAIN_DIR: secrets then live as 0600 files in that folder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const SERVICE = process.env.OC_KEYCHAIN_SERVICE || "One Context";
const fileDir = () => process.env.OC_KEYCHAIN_DIR || (process.platform === "darwin" ? null : path.join(process.env.HOME || ".", ".one-context-secrets"));
const cache = new Map();

function file(name) {
  const dir = fileDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, name.replace(/[^\w.-]/g, "_"));
}

/**
 * The secret, or null when there is none. Cached in memory after the first read. fresh skips the
 * cache: the sync worker runs apart from the API, so it can't see a token the API just saved.
 */
export function getSecret(name, { fresh = false } = {}) {
  if (!fresh && cache.has(name)) return cache.get(name);
  let v = null;
  try {
    if (fileDir()) v = fs.readFileSync(file(name), "utf8");
    else v = execFileSync("/usr/bin/security", ["find-generic-password", "-s", SERVICE, "-a", name, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).replace(/\n$/, "");
  } catch {
    v = null;
  }
  cache.set(name, v);
  return v;
}

export function setSecret(name, value) {
  if (fileDir()) fs.writeFileSync(file(name), value, { mode: 0o600 });
  // -U updates in place. The value goes in argv, which only this user can read (ps hides other users' args on macOS).
  else execFileSync("/usr/bin/security", ["add-generic-password", "-U", "-s", SERVICE, "-a", name, "-w", value], { stdio: "ignore" });
  cache.set(name, value);
}

export function deleteSecret(name) {
  try {
    if (fileDir()) fs.rmSync(file(name), { force: true });
    else execFileSync("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", name], { stdio: "ignore" });
  } catch {}
  cache.set(name, null);
}
