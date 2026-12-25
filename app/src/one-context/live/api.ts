import { useCallback, useEffect, useRef, useState } from "react";

/* Types mirror server/src/api.mjs. */
export type Level = "full" | "sum" | "off";
export type SourceState = "available" | "needs_permission" | "not_found" | "needs_setup" | "error" | "unknown";

export interface LiveSource {
  id: string;
  name: string;
  catalog: string;
  kind: string;
  /** Which type of data it holds, one of live/dataTypes.ts. */
  type: string;
  unit: string;
  sensitive: boolean;
  permission: string | null;
  setup: "folders" | "file" | "token" | "slack" | "health" | null;
  /** Money and health: only an AI they connect can ask, background ones never read it. */
  private?: boolean;
  /** Where to get the token this source needs. */
  token?: { url: string; hint: string } | null;
  reads: string[];
  never: string[];
  enabled: boolean;
  state: SourceState;
  detail: string | null;
  syncing: boolean;
  lastSyncAt: number | null;
  lastSyncMs: number | null;
  lastAdded: number | null;
  lastError: string | null;
  count: number;
  bytes: number | null;
  indexedBytes: number;
  latest: number | null;
  earliest: number | null;
  config: { folders?: string[]; path?: string; account?: { name: string }; workspaces?: { team: string; name: string; domain: string }[]; [k: string]: unknown };
}

export interface LiveAi {
  id: string;
  name: string;
  client: "claudedesktop" | "claudecode" | "cursor" | "chatgpt" | "other" | "claude";
  createdAt: number;
  lastCallAt: number | null;
  /** Set by newer daemons once the AI's first call lands. Older ones only send lastCallAt. */
  firstCallAt?: number | null;
  connected?: boolean;
  clientInfo: { name?: string; version?: string } | null;
  /** Signed in over the web, with its own picked sources. Null sources means every one that is on. */
  remote?: boolean;
  sources?: string[] | null;
}

/** The address web AIs use, and the last one that signed in since the app started. */
export type Remote = { url: string; on: boolean; lastSignIn?: { ai: string; name: string; sources: number; at: number } | null };

export interface LiveState {
  machine: string;
  fullDiskAccess: boolean | null;
  port: number;
  sources: LiveSource[];
  ais: LiveAi[];
  clients: Record<string, { name: string; live: boolean; why?: string }>;
  totals: { items: number; bytes: number; dbBytes: number };
  sync: { running: string | null; queued: string[] };
  settings: { syncIntervalMin: number; dataDir: string };
  /** The address Claude and ChatGPT on the web use. Null until this Mac has one. */
  remote?: Remote | null;
  device?: SelfDevice;
  devices?: LiveDevice[];
  /** The time zone they are in now, which can be another one than this Mac's. */
  zone?: string;
}

/* ------------------------------------------------------------------ devices */
export type DeviceIcon = "macbook" | "macmini" | "imac" | "macstudio" | "mac" | string;
export interface SelfDevice {
  id: string;
  name: string;
  icon: DeviceIcon;
  model: string;
}
export interface LiveDevice extends SelfDevice {
  self: boolean;
  lastSeen: number | null;
  paired: boolean;
}
export interface PeerDevice extends SelfDevice {
  url: string;
  pairedAt: number | null;
  lastSeen: number | null;
  lastPullAt: number | null;
  lastError: string | null;
  online: boolean;
  pulled: number;
  counts: Record<string, number>;
}
export interface DiscoveredMac {
  name: string;
  ip: string;
  os: string;
  online: boolean;
  oneContext: boolean;
  deviceId: string | null;
  paired: boolean;
}
export interface DevicesInfo {
  self: SelfDevice;
  listening: { ip: string; port: number } | null;
  tailscale: boolean;
  peers: PeerDevice[];
  selfCounts: Record<string, number>;
  discovered: DiscoveredMac[];
}

/* -------------------------------------------------------------- permissions */
export type PermState = "granted" | "denied" | "notDetermined" | "restricted" | "unknown";
export interface Perms {
  fda: PermState;
  contacts: PermState;
  calendar: PermState;
  reminders: PermState;
  photos: PermState;
  notifications: PermState;
  automation: { messages?: PermState; notes?: PermState; reminders?: PermState; systemEvents?: PermState; [app: string]: PermState | undefined };
  loginItem: PermState;
}
export type PermKey = "fda" | "contacts" | "calendar" | "reminders" | "photos" | "notifications" | "loginItem" | `automation:${string}`;
export interface DaemonPerms {
  fullDiskAccess: boolean | null;
  blocked: string[];
  native: boolean;
}
export interface OcNative {
  perms(): Promise<Perms>;
  request(key: PermKey): Promise<Perms>;
  openPane(key: PermKey): void;
  setLoginItem(on: boolean): Promise<Perms>;
  notify?(title: string, body: string): void;
}
declare global {
  interface Window {
    ocNative?: OcNative;
  }
}

export interface ItemPreview {
  id: number;
  source: string;
  kind: string;
  title: string;
  ts: number;
  people: string;
  snippet: string;
  meta: Record<string, unknown>;
  device?: string;
  devices?: string[];
  /** The time zone they were in when it happened. */
  zone?: string;
}
export interface Item extends Omit<ItemPreview, "snippet"> {
  body: string;
  ext_id: string;
  updated_at: number;
}

export interface ActivityRow {
  id: number;
  ts: number;
  ai_id: string | null;
  tool: string;
  query: string | null;
  source: string | null;
  level: Level | null;
  result: string | null;
  count: number;
  blocked: 0 | 1;
}

export interface Setup {
  url: string;
  claudeCode: string;
  claudeDesktop: string;
  cursor: string;
  cursorLink: string;
  desktopConfigPath: string;
}

/* ------------------------------------------------------------------ client */

export async function api<T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(path, {
    method: init?.method || (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data as { error?: string }).error || `HTTP ${r.status}`);
  return data as T;
}

/* Live updates: one EventSource for the whole app; hooks refetch on matching events. */
type Listener = (e: { type: string; data: Record<string, unknown> }) => void;
const listeners = new Set<Listener>();
let es: EventSource | null = null;
function ensureStream() {
  if (es || typeof EventSource === "undefined") return;
  es = new EventSource("/api/events");
  es.onmessage = (m) => {
    try {
      const e = JSON.parse(m.data);
      listeners.forEach((l) => l(e));
    } catch {}
  };
  es.onerror = () => {
    es?.close();
    es = null;
    setTimeout(ensureStream, 3000);
  };
}
export function useEvents(fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    ensureStream();
    const l: Listener = (e) => ref.current(e);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
}

/** Fetch JSON and refetch when any of `on` events arrive (debounced), plus a slow poll as a fallback. */
export function useLive<T>(path: string | null, on: string[] = [], pollMs = 30_000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    setLoading(!!path);
    load();
    if (!pollMs) return;
    const t = setInterval(load, pollMs);
    return () => clearInterval(t);
  }, [load, pollMs]);
  useEvents((e) => {
    if (!on.includes(e.type) && !on.includes("*")) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(load, 400);
  });
  return { data, error, loading, reload: load, setData };
}

/* --------------------------------------------------------------- formatting */

export function ago(ms: number | null | undefined, now = Date.now()) {
  if (!ms) return "Never";
  const s = Math.round((now - ms) / 1000);
  if (s < 0) return inFuture(-s);
  if (s < 45) return "Just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} day${d > 1 ? "s" : ""} ago`;
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function inFuture(s: number) {
  const m = Math.round(s / 60);
  if (m < 60) return `in ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `in ${h} hr`;
  return `in ${Math.round(h / 24)} days`;
}
export function bytes(n: number | null | undefined) {
  if (!n) return "0 KB";
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}
export const num = (n: number) => n.toLocaleString("en-US");
/** A day like 2026-01-31, on the clock of a time zone. */
export const dayKey = (ms: number, zone?: string) => new Date(ms).toLocaleDateString("en-CA", { timeZone: zone });
export function time(ms: number, zone?: string) {
  return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone });
}
export function day(ms: number, opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) {
  return new Date(ms).toLocaleDateString("en-US", opts);
}
/** zone: where they were at the time. here: where they are now. */
export function when(ms: number, zone?: string, here = zone) {
  const day = dayKey(ms, zone);
  const today = dayKey(Date.now(), here);
  if (day === today) return time(ms, zone);
  if (day === dayKey(Date.now() - 864e5, here)) return `Yesterday ${time(ms, zone)}`;
  return new Date(ms).toLocaleDateString("en-US", { timeZone: zone, month: "short", day: "numeric", year: day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric" });
}
/** The same for something that belongs to a whole day, like a transaction. */
export function whenDay(day: string, here?: string) {
  const today = dayKey(Date.now(), here);
  if (day === today) return "Today";
  if (day === dayKey(Date.now() - 864e5, here)) return "Yesterday";
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric" });
}
export const usd = (n: number) => `$${n < 1 ? n.toFixed(2) : n.toFixed(2)}`;
export function unitLabel(s: LiveSource, n = s.count) {
  return `${num(n)} ${n === 1 ? s.unit.replace(/s$/, "") : s.unit}`;
}

/* --------------------------------------------------------------------- chat */
export type CliId = "claude" | "codex";
export interface Cli {
  id: CliId;
  name: string;
  found: boolean;
  install: string;
}
export interface Chat {
  id: string;
  title: string;
  cli: CliId;
  createdAt: number;
  updatedAt: number;
  running: boolean;
}
export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
  sources: string[];
  error: string | null;
  /** Which AI wrote this answer. Older answers have none. */
  cli?: CliId | null;
  ts: number;
}
/** What the daemon streams over /api/events while a chat turn runs. */
export interface ChatEvent {
  chat: string;
  type: "start" | "reset" | "delta" | "reading" | "done";
  text?: string;
  tool?: string;
  sources?: string[];
  error?: string | null;
}
