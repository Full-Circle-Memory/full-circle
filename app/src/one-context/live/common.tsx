import { useEffect, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { RiCheckLine, RiFileCopyLine, RiLockLine, RiCodeSSlashLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { SpinnerGlyph } from "@/components/base/spinner/spinner";
import { cx } from "@/utils/cx";
import { CATALOG, type CatalogItem } from "../data";
import { BrandIcon, CatalogIcon } from "../parts";
import { api, useEvents, useLive, type DevicesInfo, type LiveAi, type LiveDevice, type LiveSource, type LiveState } from "./api";

const byId = new Map(CATALOG.map((c) => [c.id, c]));
const catalogItem = (id: string): CatalogItem | undefined => byId.get(id);

/** The real app icon for a live source, by its catalog id. */
export function SourceIcon({ source, size = 28, dim, className }: { source: Pick<LiveSource, "catalog" | "name"> | string; size?: number; dim?: boolean; className?: string }) {
  const id = typeof source === "string" ? source : source.catalog;
  const item = catalogItem(id);
  const cls = cx(dim && "opacity-45 grayscale", className);
  if (item) return <CatalogIcon item={item} size={size} className={cls} />;
  return <span className={cx("shrink-0 rounded-lg bg-background-tertiary-default", cls)} style={{ width: size, height: size }} />;
}

export function AiIcon({ ai, size = 28 }: { ai: Pick<LiveAi, "client"> | string; size?: number }) {
  const client = typeof ai === "string" ? ai : ai.client;
  if (client === "claude" || client === "claudedesktop") return <BrandIcon id="claude" size={size} />;
  if (client === "chatgpt") return <BrandIcon id="chatgpt" size={size} />;
  const app = CATALOG.find((c) => c.id === client && c.src);
  if (app) return <img src={app.src} alt="" width={size} height={size} className="shrink-0 ring-1 ring-black/5" style={{ width: size, height: size, borderRadius: size * 0.235 }} />;
  return (
    <span className="flex shrink-0 items-center justify-center bg-background-tertiary-default" style={{ width: size, height: size, borderRadius: size * 0.235 }}>
      <RiCodeSSlashLine className="text-foreground-icon-secondary" style={{ width: size * 0.55, height: size * 0.55 }} />
    </span>
  );
}

/** Page section: muted label, optional trailing action, content below. */
export function Section({ label, action, children, className }: { label?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("flex flex-col gap-3", className)}>
      {(label || action) && (
        <div className="flex min-h-6 items-center justify-between gap-4">
          <p className="text-body-2-semibold text-text-primary">{label}</p>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx("rounded-2xl bg-background-secondary-default", className)}>{children}</div>;
}

export function Stat({ label, value, sub, className }: { label: string; value: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cx("flex min-w-0 flex-col gap-1 rounded-2xl bg-background-secondary-default px-4 py-3.5", className)}>
      <span className="truncate text-caption-1-medium text-text-tertiary">{label}</span>
      <span className="truncate text-title-3-semibold text-text-primary tabular-nums">{value}</span>
      {sub && <span className="truncate text-caption-1-regular text-text-tertiary">{sub}</span>}
    </div>
  );
}

/** Sources an AI can actually read right now: on, and either detected or already holding items. */
export function readable(st: Pick<LiveState, "sources">) {
  return st.sources.filter((s) => s.enabled && (s.state === "available" || (s.count > 0 && s.state !== "not_found")));
}

/** An AI counts as connected once its first call has landed. */
export function isConnected(a: LiveAi) {
  return !!(a.connected || a.firstCallAt || a.lastCallAt);
}

/** True while a check or sync for this source is actually running or queued. */
export function isChecking(st: Pick<LiveState, "sync">, s: Pick<LiveSource, "id" | "syncing">) {
  return !!s.syncing || st.sync?.running === s.id || !!st.sync?.queued?.includes(s.id);
}

/** Plain words for a source state. Never shows the raw "unknown". */
export function stateLabel(s: Pick<LiveSource, "state">, checking = false) {
  switch (s.state) {
    case "available":
      return "Connected";
    case "needs_permission":
      return "Needs access";
    case "needs_setup":
      return "Needs setup";
    case "not_found":
      return "Not on this Mac";
    case "error":
      return "Sync failed";
    default:
      return checking ? "Checking…" : "Not checked yet";
  }
}

/** Quiet state line for sources: syncing, needs access, not on this Mac. */
export function StateLine({ s }: { s: LiveSource }) {
  if (s.syncing)
    return (
      <span className="flex items-center gap-1.5 text-body-2-regular text-text-secondary">
        <SpinnerGlyph size="xs" /> Syncing
      </span>
    );
  if (s.state === "needs_permission")
    return (
      <span className="flex items-center gap-1.5 text-body-2-regular text-status-orange-text">
        <RiLockLine className="size-3.5" /> Needs access
      </span>
    );
  if (s.state === "needs_setup") return <span className="text-body-2-regular text-status-orange-text">Set up</span>;
  if (s.state === "not_found") return <span className="text-body-2-regular text-text-secondary">Not on this Mac</span>;
  if (s.lastError) return <span className="text-body-2-regular text-text-error-primary">Sync failed</span>;
  return null;
}

/** One line of copyable text: a command, a URL, a config path. */
export function CopyField({ value, mono = true, multiline = false, label, showLabel = false }: { value: string; mono?: boolean; multiline?: boolean; label?: string; showLabel?: boolean }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value).catch(() => {
      const t = document.createElement("textarea");
      t.value = value;
      document.body.append(t);
      t.select();
      document.execCommand("copy");
      t.remove();
    });
    setDone(true);
    setTimeout(() => setDone(false), 1600);
  };
  return (
    <div className={cx("flex gap-2 rounded-2lg bg-background-secondary-default ps-3 pe-1", multiline ? "items-start py-1" : "h-10 items-center")}>
      {multiline ? (
        <pre dir="ltr" className="max-h-40 min-w-0 flex-1 overflow-auto py-2 font-mono text-caption-1-regular whitespace-pre text-text-secondary">
          {value}
        </pre>
      ) : (
        <span dir="ltr" className={cx("min-w-0 flex-1 truncate text-body-2-regular text-text-secondary", mono && "font-mono")}>
          {value}
        </span>
      )}
      {showLabel ? (
        <Button size="xs" variant="secondary" leadingIcon={done ? RiCheckLine : RiFileCopyLine} onClick={copy} className={cx("shrink-0", multiline && "mt-1")}>
          {done ? "Copied" : label || "Copy"}
        </Button>
      ) : (
        <Button size="xs" variant="secondary" iconOnly leadingIcon={done ? RiCheckLine : RiFileCopyLine} aria-label={label || "Copy"} onClick={copy} className={multiline ? "mt-1" : ""} />
      )}
    </div>
  );
}

/** Empty, loading and error states share one calm block. */
export function Empty({ icon: Icon, title, children, action }: { icon?: ComponentType<{ className?: string }>; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border-button-default px-6 py-10 text-center">
      {Icon && <Icon className="mb-1 size-6 text-foreground-icon-tertiary" />}
      <p className="text-body-medium text-text-primary">{title}</p>
      {children && <p className="max-w-md text-body-2-regular text-text-tertiary">{children}</p>}
      {action && <div className="pt-2">{action}</div>}
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-10 text-body-2-regular text-text-secondary">
      <SpinnerGlyph size="sm" /> {label}
    </div>
  );
}

/** "Grant access" opens the exact System Settings pane; the daemon re-checks on its own. */
export function GrantAccess({ count, compact }: { count?: number; compact?: boolean }) {
  const [opened, setOpened] = useState(false);
  const open = async () => {
    await api("/api/open-settings", { body: { pane: "fda" } });
    setOpened(true);
    const t = setInterval(() => api("/api/detect", { body: {} }).catch(() => {}), 4000);
    setTimeout(() => clearInterval(t), 120_000);
  };
  return (
    <div className={cx("flex items-center gap-4 rounded-2xl bg-status-orange-background/35 ring-1 ring-status-orange-background ring-inset", compact ? "px-4 py-3" : "px-5 py-4")}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-status-orange-background/70">
        <RiLockLine className="size-4 text-status-orange-text" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="text-body-medium text-text-primary">{count ? `${count} ${count === 1 ? "source needs" : "sources need"} Full Disk Access` : "Needs Full Disk Access"}</p>
        <p className="text-body-2-regular text-text-secondary">
          {opened
            ? "In Full Disk Access, click +, pick Full Circle from Applications, and switch it on. This page updates on its own."
            : "macOS keeps Messages, Mail, Safari and Screen Time locked until you allow it. Read-only, stays on this Mac."}
        </p>
      </div>
      <a href="#settings" className="shrink-0 rounded-md px-1 text-body-2-medium text-text-secondary outline-none transition-colors hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring">
        All permissions
      </a>
      <Button size="small" onClick={open}>
        {opened ? "Open again" : "Grant access"}
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ devices */

/* One shared list of Macs for the whole app. LiveWindow primes it from /api/state; a "devices"
   event refetches. Every chip reads the same snapshot, so a rename lands everywhere at once. */
let deviceList: LiveDevice[] = [];
const deviceSubs = new Set<() => void>();
let deviceLoading = false;
function setDeviceList(list: LiveDevice[]) {
  if (JSON.stringify(list) === JSON.stringify(deviceList)) return;
  deviceList = list;
  deviceSubs.forEach((f) => f());
}
async function loadDevices() {
  if (deviceLoading) return;
  deviceLoading = true;
  try {
    const st = await api<LiveState>("/api/state");
    if (st.devices) setDeviceList(st.devices);
  } catch {
  } finally {
    deviceLoading = false;
  }
}
/** Called by the shell with every /api/state it gets. */
export function primeDevices(list: LiveDevice[] | undefined) {
  if (list) setDeviceList(list);
}

export function useDevices() {
  const list = useSyncExternalStore(
    (f) => {
      deviceSubs.add(f);
      return () => void deviceSubs.delete(f);
    },
    () => deviceList,
  );
  useEvents((e) => e.type === "devices" && loadDevices());
  useEffect(() => {
    if (!deviceList.length) loadDevices();
  }, []);
  const byId = new Map(list.map((d) => [d.id, d]));
  const self = list.find((d) => d.self) || null;
  return { byId, self, list, multi: list.length > 1 };
}

/** Items per source on each Mac, from /api/devices. Null until peer sync is up. */
export function useDeviceCounts() {
  const { data } = useLive<DevicesInfo>("/api/devices", ["devices", "items"], 60_000);
  if (!data) return null;
  const out: Record<string, Record<string, number>> = { [data.self.id]: data.selfCounts || {} };
  for (const p of data.peers || []) out[p.id] = p.counts || {};
  return out;
}

/** Tiny line drawings of each Mac. 16 unit grid, drawn in currentColor. */
export function MacGlyph({ icon, size = 16, className }: { icon?: string; size?: number; className?: string }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const shape =
    icon === "macbook" ? (
      <>
        <rect x="3" y="3.5" width="10" height="7" rx="1" {...p} />
        <path d="M1.5 12.5h13" {...p} />
      </>
    ) : icon === "macmini" ? (
      <>
        <rect x="1.75" y="6" width="12.5" height="4.5" rx="1.4" {...p} />
        <path d="M5 8.25h2.5" {...p} />
      </>
    ) : icon === "macstudio" ? (
      <>
        <rect x="3" y="4" width="10" height="7.5" rx="1.6" {...p} />
        <path d="M5.5 9.25h1.5" {...p} />
      </>
    ) : icon === "imac" ? (
      <>
        <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.2" {...p} />
        <path d="M1.75 9h12.5M6.5 11l-.5 2.5h4L9.5 11" {...p} />
      </>
    ) : (
      <>
        <rect x="2" y="2.75" width="12" height="8" rx="1" {...p} />
        <path d="M8 10.75v2.5M5.5 13.25h5" {...p} />
      </>
    );
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} className={cx("shrink-0", className)} aria-hidden>
      {shape}
    </svg>
  );
}

/** Which Mac an item came from. Hidden when there's only one Mac, since it would say nothing. */
export function DeviceChip({ id, always, className }: { id: string | undefined | null; always?: boolean; className?: string }) {
  const { byId, multi } = useDevices();
  const d = id ? byId.get(id) : undefined;
  if (!d || (!multi && !always)) return null;
  return (
    <span
      title={d.self ? `${d.name}, this Mac` : d.name}
      className={cx(
        "inline-flex h-5 max-w-36 shrink-0 items-center gap-1 rounded-full ps-1.5 pe-2 text-caption-1-medium",
        d.self ? "text-text-tertiary ring-1 ring-separator-border" : "bg-background-tertiary-default text-text-secondary",
        className,
      )}
    >
      <MacGlyph icon={d.icon} size={12} />
      <span className="truncate">{d.name}</span>
    </span>
  );
}

export function DeviceChips({ ids, className }: { ids: string[] | undefined; className?: string }) {
  const { multi } = useDevices();
  if (!multi || !ids?.length) return null;
  return (
    <span className={cx("inline-flex items-center gap-1", className)}>
      {[...new Set(ids)].map((id) => (
        <DeviceChip key={id} id={id} />
      ))}
    </span>
  );
}

/** All Macs or one. Renders nothing with a single Mac. `null` means all. */
export function DeviceFilter({ value, onChange, className }: { value: string | null; onChange: (id: string | null) => void; className?: string }) {
  const { list, multi } = useDevices();
  if (!multi) return null;
  const ordered = [...list].sort((a, b) => Number(b.self) - Number(a.self));
  return (
    <SegmentedControl aria-label="Which Mac" className={className} selectedKeys={[value || "all"]} onSelectionChange={(k) => {
      const v = [...k][0] as string | undefined;
      if (v) onChange(v === "all" ? null : v);
    }}>
      <SegmentedControlItem id="all">All Macs</SegmentedControlItem>
      {ordered.map((d) => (
        <SegmentedControlItem key={d.id} id={d.id}>
          <span className="flex items-center gap-1.5">
            <MacGlyph icon={d.icon} size={14} />
            {d.name}
          </span>
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

/* ------------------------------------------------------------------- motion */

