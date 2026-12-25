// This Mac's identity: a stable random id (never derived from hardware), a friendly name
// (from the Computer Name, renamable in Settings) and an icon key. Kept in device.json.
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const sh = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: 4000 }).trim();
  } catch {
    return "";
  }
};

/** "Sam’s MacBook Pro" → "MacBook Pro". Keeps names that aren't possessive as they are. */
export function friendlyName(computerName) {
  const n = String(computerName || "").trim();
  return n.replace(/^.+?[’']s\s+/u, "") || n || "This Mac";
}

/** Icon key from the hardware model: macbook | macmini | imac | macstudio | macpro | mac. */
export function iconFor(modelName, modelId = "") {
  const s = `${modelName} ${modelId}`.toLowerCase();
  if (s.includes("macbook")) return "macbook";
  if (s.includes("mini")) return "macmini";
  if (s.includes("imac")) return "imac";
  if (s.includes("studio")) return "macstudio";
  if (s.includes("mac pro") || s.includes("macpro")) return "macpro";
  return "mac";
}

function hardware() {
  const modelId = sh("/usr/sbin/sysctl", ["-n", "hw.model"]);
  // "Model Name: MacBook Pro" is reliable on Apple silicon, where hw.model is just "Mac14,6".
  const sp = sh("/usr/sbin/system_profiler", ["SPHardwareDataType"]);
  const modelName = (sp.match(/Model Name:\s*(.+)/) || [])[1]?.trim() || modelId;
  return { modelId, modelName };
}

export function loadDevice(dir) {
  const file = path.join(dir, "device.json");
  let d = null;
  try {
    d = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  if (d?.id) return d;
  const { modelId, modelName } = process.env.OC_DEVICE_MODEL ? { modelId: "", modelName: process.env.OC_DEVICE_MODEL } : hardware();
  const computer = process.env.OC_DEVICE_NAME || sh("/usr/sbin/scutil", ["--get", "ComputerName"]);
  d = {
    id: `dev_${crypto.randomBytes(6).toString("hex")}`,
    name: friendlyName(computer),
    computerName: computer,
    model: modelName,
    icon: iconFor(modelName, modelId),
    createdAt: Date.now(),
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(d, null, 2), { mode: 0o600 });
  return d;
}

export function renameDevice(dir, name) {
  const d = loadDevice(dir);
  d.name = String(name).trim().slice(0, 40) || d.name;
  fs.writeFileSync(path.join(dir, "device.json"), JSON.stringify(d, null, 2), { mode: 0o600 });
  return d;
}
