import { useEffect, useRef, useState } from "react";
import { RiCheckLine, RiLockLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";
import { api, useEvents, type DaemonPerms, type LiveState, type PermKey, type Perms, type PermState } from "./api";
import { Card, Section, SourceIcon } from "./common";

type Row = { key: PermKey; title: string; why: string; sources?: string[] };

const AUTOMATION: Record<string, { name: string; why: string; sources: string[] }> = {
  notes: { name: "Notes", why: "Reads locked-format notes the database can't give.", sources: ["notes"] },
  messages: { name: "Messages", why: "Fills in chat names Messages keeps to itself.", sources: ["imessage"] },
  reminders: { name: "Reminders", why: "Reads lists shared with you.", sources: ["reminders"] },
  systemEvents: { name: "System Events", why: "Knows which app is in front, for Screen Time.", sources: ["screentime"] },
};

function rows(st: LiveState): Row[] {
  const fda = st.sources.filter((s) => s.permission === "fda" && s.state !== "not_found").map((s) => s.id);
  return [
    { key: "fda", title: "Full Disk Access", why: "macOS locks these apps' data until you allow it. Full Circle only reads it, never writes.", sources: fda },
    { key: "contacts", title: "Contacts", why: "Puts names on messages and calls instead of numbers.", sources: ["contacts"] },
    { key: "calendar", title: "Calendars", why: "Every calendar on this Mac, iCloud and Google too.", sources: ["calendar"] },
    { key: "reminders", title: "Reminders", why: "Your lists and what's due.", sources: ["reminders"] },
    { key: "photos", title: "Photos", why: "When and where photos were taken. Never the photos themselves.", sources: ["photos"] },
    { key: "automation:all", title: "Automation", why: "Lets Full Circle ask a few apps for what their files don't hold." },
    { key: "notifications", title: "Notifications", why: "A quiet note when a Mac pairs or a sync needs you." },
    { key: "loginItem", title: "Open at login", why: "Keeps your context fresh after a restart." },
  ];
}

const isOk = (s: PermState | undefined) => s === "granted";
function autoStates(p: Perms | null) {
  return Object.entries(p?.automation || {}).filter(([, v]) => v !== undefined) as [string, PermState][];
}
function rowState(r: Row, p: Perms | null, d: DaemonPerms | null): PermState {
  if (r.key === "fda") return p ? p.fda : d?.fullDiskAccess == null ? "unknown" : d.fullDiskAccess ? "granted" : "denied";
  if (!p) return "unknown";
  if (r.key === "automation:all") {
    const a = autoStates(p);
    return a.length && a.every(([, v]) => isOk(v)) ? "granted" : a.some(([, v]) => v === "denied") ? "denied" : "notDetermined";
  }
  return (p as unknown as Record<string, PermState>)[r.key] || "unknown";
}

/** Native perms (in the app) or the daemon's view (plain browser). Polls, and listens for "oc-perms". */
export function usePerms(pollMs = 2000) {
  const [native, setNative] = useState<Perms | null>(null);
  const [daemon, setDaemon] = useState<DaemonPerms | null>(null);
  // One check at a time: a sync sends "sources" in bursts, and the next poll covers what we skip.
  const busy = useRef(false);
  const load = async () => {
    if (busy.current) return;
    busy.current = true;
    await Promise.allSettled([window.ocNative?.perms().then(setNative), api<DaemonPerms>("/api/permissions").then(setDaemon)]);
    busy.current = false;
  };
  useEffect(() => {
    load();
    const t = setInterval(load, pollMs);
    const onPerms = (e: Event) => {
      const d = (e as CustomEvent<Perms>).detail;
      if (d) setNative(d);
      else load();
    };
    addEventListener("oc-perms", onPerms);
    return () => {
      clearInterval(t);
      removeEventListener("oc-perms", onPerms);
    };
  }, [pollMs]); // eslint-disable-line
  useEvents((e) => e.type === "sources" && load());
  return { native, daemon, hasNative: !!window.ocNative, setNative, reload: load };
}

/** A grant a source you turned on is still waiting for. Optional extras (notifications, login,
    automation) never count. */
function needed(st: LiveState, r: Row, state: PermState) {
  const on = st.sources.some((s) => s.enabled && s.state !== "not_found" && r.sources?.includes(s.id));
  return on && state !== "granted" && state !== "unknown" && state !== "restricted";
}

/** How many grants sources you turned on are still waiting for. Drives the Settings nav badge. */
export function useMissingPerms(st: LiveState | null) {
  const { native, daemon } = usePerms(15_000);
  if (!st) return 0;
  return rows(st).filter((r) => needed(st, r, rowState(r, native, daemon))).length;
}

/** Every macOS permission in one list, inside Settings. Each row updates the moment it lands. */
export function PermissionsSection({ st }: { st: LiveState }) {
  const { native, daemon, hasNative, setNative } = usePerms(2000);
  const list = rows(st);
  const states = list.map((r) => rowState(r, native, daemon));
  const attention = list.map((r, i) => needed(st, r, states[i]));
  const prevFda = useRef<PermState | null>(null);

  // When Full Disk Access lands, re-detect and sync what it unlocked.
  const fda = states[0];
  useEffect(() => {
    if ((prevFda.current === "denied" || prevFda.current === "notDetermined") && fda === "granted") api("/api/permissions/recheck", { body: {} }).catch(() => {});
    prevFda.current = fda;
  }, [fda]);

  const act = async (r: Row, state: PermState, app?: string) => {
    const n = window.ocNative;
    const key = (app ? `automation:${app}` : r.key) as PermKey;
    if (!n) return r.key === "fda" ? api("/api/open-settings", { body: { pane: "fda" } }) : undefined;
    if (key === "loginItem") return n.setLoginItem(true).then(setNative);
    if (key === "fda" || state === "denied") return n.openPane(key);
    return n.request(key).then(setNative);
  };

  const row = (r: Row, i: number) => (
    <PermRow key={r.key} r={r} state={states[i]} st={st} nativeOnly={r.key !== "fda" && !hasNative} onAct={(app) => act(r, states[i], app)} autos={r.key === "automation:all" ? autoStates(native) : undefined} />
  );

  return (
    <Section label="Permissions" action={<span className="text-caption-1-regular text-text-secondary">Only allow what your sources need</span>}>
      {!hasNative && <p className="-mt-1 text-body-2-regular text-text-secondary">Open the app to allow the optional ones.</p>}
      {attention.some(Boolean) && (
        <>
          <p className="text-body-2-medium text-text-secondary">Needs your attention</p>
          <Card className="py-1 ps-4">{list.map((r, i) => attention[i] && row(r, i))}</Card>
        </>
      )}
      <p className="text-body-2-medium text-text-secondary">{attention.some(Boolean) ? "Other permissions" : "All permissions"}</p>
      <Card className="py-1 ps-4">{list.map((r, i) => !attention[i] && row(r, i))}</Card>
    </Section>
  );
}

function PermRow({ r, state, st, nativeOnly, onAct, autos }: { r: Row; state: PermState; st: LiveState; nativeOnly: boolean; onAct: (app?: string) => void; autos?: [string, PermState][] }) {
  const srcs = (r.sources || []).map((id) => st.sources.find((s) => s.id === id)).filter((s) => !!s);
  return (
    <div className="flex flex-col border-b border-separator-border py-3.5 pe-4 last:border-b-0">
      <div className="flex items-center gap-4">
        <StatusDot state={state} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <span className="text-body-medium text-text-primary">{r.title}</span>
            {srcs.length > 0 && (
              <span className="flex -space-x-1">
                {srcs.slice(0, 8).map((s) => (
                  <SourceIcon key={s.id} source={s} size={16} dim={state === "denied" || state === "notDetermined"} className="ring-2 ring-background-secondary-default" />
                ))}
              </span>
            )}
          </span>
          <span className="text-body-2-regular text-text-secondary">
            {r.why}
            {srcs.length > 1 && <span> Covers {srcs.map((s) => s.name).join(", ")}.</span>}
          </span>
          {r.key === "fda" && <span className="text-body-2-regular text-text-secondary">macOS grants broad access here. You still choose which sources Full Circle reads.</span>}
        </div>
        {!autos && <Action state={state} nativeOnly={nativeOnly} onPress={() => onAct()} label={r.key === "loginItem" ? "Turn on" : undefined} />}
        {autos && !autos.length && <Action state={state} nativeOnly={nativeOnly} onPress={() => onAct("notes")} />}
      </div>
      {autos && autos.length > 0 && (
        <div className="mt-2 ms-9 flex flex-col">
          {autos.map(([app, s]) => (
            <div key={app} className="flex items-center gap-3 py-1.5">
              <StatusDot state={s} small />
              <span className="w-28 shrink-0 text-body-2-medium text-text-primary">{AUTOMATION[app]?.name || app}</span>
              <span className="min-w-0 flex-1 truncate text-body-2-regular text-text-secondary">{AUTOMATION[app]?.why}</span>
              <Action state={s} nativeOnly={nativeOnly} onPress={() => onAct(app)} small />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StatusDot({ state, small }: { state: PermState; small?: boolean }) {
  const size = small ? "size-4" : "size-5";
  if (isOk(state))
    return (
      <span className={cx("flex shrink-0 items-center justify-center rounded-full bg-notification-success-foreground text-white", size)}>
        <RiCheckLine className={small ? "size-3" : "size-3.5"} />
      </span>
    );
  if (state === "denied")
    return (
      <span className={cx("flex shrink-0 items-center justify-center rounded-full bg-status-orange-background text-status-orange-text", size)}>
        <RiLockLine className={small ? "size-2.5" : "size-3"} />
      </span>
    );
  return <span className={cx("shrink-0 rounded-full border-[1.5px] border-dashed border-border-button-hover", size)} />;
}

function Action({ state, nativeOnly, onPress, label, small }: { state: PermState; nativeOnly: boolean; onPress: () => void; label?: string; small?: boolean }) {
  if (isOk(state)) return <span className={cx("shrink-0 text-body-2-medium text-notification-success-foreground", small ? "w-20 text-end" : "w-28 text-end")}>Allowed</span>;
  if (nativeOnly) return null;
  if (state === "restricted") return <span className="w-28 shrink-0 text-end text-caption-1-regular text-text-secondary">Set by your admin</span>;
  return (
    <Button size="xs" variant={state === "denied" ? "secondary" : "primary"} onClick={onPress} className={small ? "w-20" : "w-28"}>
      {state === "denied" ? "Open Settings" : label || "Allow"}
    </Button>
  );
}
