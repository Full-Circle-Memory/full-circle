import { useEffect, useState } from "react";
import { RiAddLine, RiArrowLeftSLine, RiCheckLine, RiPencilLine, RiRefreshLine, RiShieldKeyholeLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Chip } from "@/components/base/badges/chip";
import { StatusDot } from "@/components/base/badges/status-dot";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Input } from "@/components/base/input/input";
import { InputOtp } from "@/components/base/input-otp/input-otp";
import { AlertDialog } from "@/components/base/modal/modal";
import { SpinnerGlyph } from "@/components/base/spinner/spinner";
import { cx } from "@/utils/cx";
import { ago, api, num, useLive, type DevicesInfo, type DiscoveredMac, type LiveState, type PeerDevice } from "./api";
import { Card, Loading, MacGlyph, Section } from "./common";

const sum = (c: Record<string, number> | undefined) => Object.values(c || {}).reduce((a, b) => a + b, 0);

/** Your Macs, inside Settings: this one, the ones paired with it, and pairing. */
export function MacsSection({ st }: { st: LiveState }) {
  const { data, error, reload } = useLive<DevicesInfo>("/api/devices", ["devices", "items"], 20_000);
  const [adding, setAdding] = useState<null | "pick" | "show" | "enter">(null);

  return (
    <Section
      label="Macs"
      action={
        data?.tailscale && !adding ? (
          <Button size="xs" variant="secondary" leadingIcon={RiAddLine} onClick={() => setAdding("pick")}>
            Add a Mac
          </Button>
        ) : undefined
      }
    >
      {!data ? (
        error ? <p className="text-body-2-regular text-text-tertiary">Mac sync isn't running. Restart the app.</p> : <Loading />
      ) : (
        <div className="flex flex-col gap-3">
          {adding && <AddMac info={data} mode={adding} setMode={setAdding} onPaired={reload} />}
          {!data.tailscale && data.peers.length > 0 && <TailscaleOff />}
          <ThisMac info={data} st={st} />
          {data.peers.map((p) => (
            <PeerCard key={p.id} p={p} onChange={reload} />
          ))}
          {!data.tailscale && !data.peers.length ? (
            <SyncOptional />
          ) : (
            <p className="flex items-start gap-2 text-caption-1-regular text-text-secondary">
              <RiShieldKeyholeLine className="mt-px size-3.5 shrink-0" />
              {data.listening ? `Macs sync directly over your private Tailscale network (${data.listening.ip}). Only Macs you pair with a code can read from this one.` : "Sync is off until Tailscale is on. Nothing is shared with another Mac."}
            </p>
          )}
        </div>
      )}
    </Section>
  );
}

/** One Mac, no Tailscale: nothing is wrong, so say so quietly. */
function SyncOptional() {
  return (
    <Card className="flex items-start gap-3 px-5 py-4">
      <RiShieldKeyholeLine className="mt-0.5 size-4 shrink-0 text-foreground-icon-secondary" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-body-medium text-text-primary">Sync another Mac (optional)</p>
        <p className="text-body-2-regular text-text-secondary">Full Circle works on this Mac alone. Syncing uses Tailscale, a free private network between your own devices.</p>
      </div>
    </Card>
  );
}

function TailscaleOff() {
  return (
    <div className="flex items-center gap-4 rounded-2xl bg-status-orange-background/35 px-5 py-4 ring-1 ring-status-orange-background ring-inset">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-status-orange-background/70">
        <RiShieldKeyholeLine className="size-4 text-status-orange-text" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <p className="text-body-medium text-text-primary">Tailscale is off</p>
        <p className="text-body-2-regular text-text-secondary">Your Macs sync only over your private Tailscale network. Open Tailscale on both Macs and sign in to the same account. This page picks it up on its own.</p>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- this mac */

function ThisMac({ info }: { info: DevicesInfo; st: LiveState }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(info.self.name);
  const [busy, setBusy] = useState(false);
  useEffect(() => setName(info.self.name), [info.self.name]);
  const save = async () => {
    const n = name.trim();
    if (!n || n === info.self.name) return setEditing(false);
    setBusy(true);
    try {
      await api("/api/devices/self", { method: "PUT", body: { name: n } });
      setEditing(false);
    } finally {
      setBusy(false);
    }
  };
  const total = sum(info.selfCounts);
  return (
    <Card className="flex items-center gap-5 px-5 py-4">
      <MacTile icon={info.self.icon} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {editing ? (
          <div className="flex items-center gap-2">
            <Input aria-label="Name" size="small" value={name} onChange={setName} autoFocus onKeyDown={(e) => (e.key === "Enter" ? save() : e.key === "Escape" ? (setName(info.self.name), setEditing(false)) : undefined)} className="w-64" />
            <Button size="small" onClick={save} disabled={busy}>
              {busy ? "Saving" : "Save"}
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setEditing(true)} className="group flex w-fit items-center gap-2 text-start outline-none" title="Rename">
              <span className="text-headline-medium text-text-primary">{info.self.name}</span>
              <RiPencilLine className="size-4 text-foreground-icon-tertiary opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
            </button>
            <Chip variant="caption" color="neutral">This Mac</Chip>
          </div>
        )}
        <span className="text-body-2-regular text-text-secondary">
          {info.self.model} · {num(total)} items from {Object.keys(info.selfCounts || {}).length} sources
        </span>
      </div>
    </Card>
  );
}

/** Same tile for every Mac so the cards line up. */
function MacTile({ icon }: { icon: string }) {
  return (
    <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-background-primary-default text-text-primary ring-1 ring-border-button-default">
      <MacGlyph icon={icon} size={30} />
    </span>
  );
}

/* ------------------------------------------------------------------ peers */

function PeerCard({ p, onChange }: { p: PeerDevice; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [purge, setPurge] = useState(false);
  const sync = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ pulled: number }>(`/api/devices/${p.id}/sync`, { body: {} });
      setMsg(r.pulled ? `${num(r.pulled)} new` : "Up to date");
      onChange();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="flex items-center gap-5 px-5 py-4">
      <MacTile icon={p.icon} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-headline-medium text-text-primary">{p.name}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-body-2-regular text-text-secondary">
          <StatusDot color={p.online ? "green" : "yellow"} />
          <span className="truncate">{p.online ? "Online" : `Not reachable · last seen ${ago(p.lastSeen).toLowerCase()}`}</span>
        </span>
        <span className="truncate text-body-2-regular text-text-secondary">
          {num(sum(p.counts))} items · synced {ago(p.lastPullAt).toLowerCase()}
        </span>
        {(msg || (p.online && p.lastError)) && <span className={cx("truncate text-caption-1-regular", msg ? "text-text-secondary" : "text-status-orange-text")}>{msg || p.lastError}</span>}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1">
        <Button size="xs" variant="secondary" leadingIcon={busy ? undefined : RiRefreshLine} onClick={sync} disabled={busy || !p.online} aria-label={p.online ? "Sync now" : "Sync now, available when this Mac is reachable"}>
          {busy ? (
            <span className="flex items-center gap-1.5">
              <SpinnerGlyph size="xs" /> Syncing
            </span>
          ) : (
            "Sync now"
          )}
        </Button>
        <button type="button" onClick={() => setConfirm(true)} className="rounded-md px-2 py-1 text-caption-1-regular text-text-tertiary outline-none transition-colors hover:text-text-error-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring">
          Unpair
        </button>
      </div>
      <AlertDialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title={`Unpair ${p.name}?`}
        description="The two Macs stop syncing right away. Copies already sent are not deleted. You can pair again with a new code."
        confirmLabel="Unpair"
        pendingLabel="Unpairing"
        onConfirm={async () => {
          await api(`/api/devices/${p.id}${purge ? "?purge=1" : ""}`, { method: "DELETE" });
          onChange();
        }}
      >
        <Checkbox isSelected={purge} onChange={setPurge} size="sm">
          <span className="text-body-2-regular text-text-secondary">Also remove its {num(sum(p.counts))} items from this Mac</span>
        </Checkbox>
      </AlertDialog>
    </Card>
  );
}

/* ---------------------------------------------------------------- pairing */

function AddMac({ info, mode, setMode, onPaired }: { info: DevicesInfo; mode: "pick" | "show" | "enter"; setMode: (m: null | "pick" | "show" | "enter") => void; onPaired: () => void }) {
  return (
    <Card className="flex flex-col gap-5 p-6">
      <div className="flex items-center gap-2">
        {mode !== "pick" && (
          <Button size="xs" variant="ghost" iconOnly leadingIcon={RiArrowLeftSLine} aria-label="Back" onClick={() => setMode("pick")} />
        )}
        <p className="flex-1 text-headline-medium text-text-primary">{mode === "show" ? "Type this code on your other Mac" : mode === "enter" ? "Pair with a Mac on your private Tailscale network" : "Add a Mac"}</p>
        <Button size="xs" variant="ghost" onClick={() => setMode(null)}>
          Cancel
        </Button>
      </div>
      {mode === "pick" && <p className="-mt-2 text-body-2-regular text-text-secondary">Both Macs will swap copies of every source that's on. Only pair Macs you own. Unpairing stops future sync but doesn't delete copies already sent.</p>}
      {mode === "pick" && (
        <div className="grid grid-cols-2 gap-3">
          <Choice title="Show a code here" body="Then type it on the other Mac, in Settings, Add a Mac." onPress={() => setMode("show")} />
          <Choice title="Enter a code from the other Mac" body="In Settings there, pick Show a code, and type it here." onPress={() => setMode("enter")} />
        </div>
      )}
      {mode === "show" && <ShowCode info={info} onDone={() => (setMode(null), onPaired())} />}
      {mode === "enter" && <EnterCode info={info} onDone={() => (setMode(null), onPaired())} />}
    </Card>
  );
}

function Choice({ title, body, onPress }: { title: string; body: string; onPress: () => void }) {
  return (
    <button type="button" onClick={onPress} className="flex flex-col gap-1 rounded-2xl bg-background-primary-default p-4 text-start ring-1 ring-border-button-default outline-none transition-shadow hover:ring-border-button-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring">
      <span className="text-body-medium text-text-primary">{title}</span>
      <span className="text-body-2-regular text-text-secondary">{body}</span>
    </button>
  );
}

function ShowCode({ info, onDone }: { info: DevicesInfo; onDone: () => void }) {
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const peers0 = info.peers.length;
  const fresh = () => api<{ code: string; expiresAt: number }>("/api/devices/code", { body: {} }).then(setCode).catch((e) => setErr((e as Error).message));
  useEffect(() => void fresh(), []);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  // A new peer appearing means the other Mac used the code.
  useEffect(() => {
    if (info.peers.length > peers0) onDone();
  }, [info.peers.length]); // eslint-disable-line
  const left = code ? Math.max(0, Math.round((code.expiresAt - now) / 1000)) : 0;
  if (err) return <p className="text-body-2-regular text-text-error-primary">{err}</p>;
  if (!code) return <Loading label="Making a code" />;
  return (
    <div className="flex flex-col items-center gap-5 py-2">
      <div dir="ltr" className="flex gap-2">
        {code.code.split("").map((d, i) => (
          <span
            key={code.code + i}
            style={{ opacity: left ? 1 : 0.35 }}
            className={cx("flex h-16 w-12 items-center justify-center rounded-xl bg-background-primary-default font-mono text-title-1-medium text-text-primary ring-1 ring-border-button-default", i === 3 && "ms-3")}
          >
            {d}
          </span>
        ))}
      </div>
      {left > 0 ? (
        <p className="text-body-2-regular text-text-tertiary">
          Type it on your other Mac. Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
        </p>
      ) : (
        <Button size="small" variant="secondary" onClick={fresh}>
          New code
        </Button>
      )}
    </div>
  );
}

function EnterCode({ info, onDone }: { info: DevicesInfo; onDone: () => void }) {
  const macs = [...info.discovered].filter((d) => !d.paired && d.ip !== info.listening?.ip).sort((a, b) => Number(b.oneContext) - Number(a.oneContext) || Number(b.online) - Number(a.online));
  const [pick, setPick] = useState<DiscoveredMac | null>(macs.find((m) => m.oneContext && m.online) || null);
  const [code, setCode] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const pair = async (c = code) => {
    if (!pick || c.length < 6) return;
    setState("busy");
    setErr(null);
    try {
      await api("/api/devices/pair", { body: { ip: pick.ip, code: c } });
      setState("done");
      setTimeout(onDone, 1100);
    } catch (e) {
      setErr((e as Error).message);
      setState("error");
      setCode("");
    }
  };
  if (state === "done")
    return (
      <div className="flex flex-col items-center gap-3 py-6">
        <span className="flex size-12 items-center justify-center rounded-full bg-notification-success-foreground text-white">
          <RiCheckLine className="size-6" />
        </span>
        <p className="text-body-medium text-text-primary">Paired with {pick?.name}. First sync is on its way.</p>
      </div>
    );
  return (
    <div className="grid grid-cols-[1fr_auto] gap-8">
      <div className="flex flex-col gap-2">
        <p className="text-body-2-medium text-text-secondary">Macs on your private Tailscale network</p>
        {macs.length === 0 ? (
          <p className="text-body-2-regular text-text-tertiary">No other Macs found. Make sure Tailscale is on there too.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {macs.map((m) => (
              <button
                key={m.ip}
                type="button"
                onClick={() => setPick(m)}
                disabled={!m.online}
                className={cx(
                  "flex items-center gap-3 rounded-xl px-3 py-2.5 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  pick?.ip === m.ip ? "bg-background-primary-default ring-2 ring-accent-500" : "hover:bg-background-secondary-hover",
                  !m.online && "cursor-not-allowed opacity-50",
                )}
              >
                <MacGlyph icon={/book/i.test(m.name) ? "macbook" : /mini/i.test(m.name) ? "macmini" : /imac/i.test(m.name) ? "imac" : "mac"} size={20} className="text-text-secondary" />
                <span className="min-w-0 flex-1 truncate text-body-medium text-text-primary">{m.name}</span>
                <span className="text-caption-1-regular text-text-tertiary">{!m.online ? "Offline" : m.oneContext ? "Full Circle" : "No Full Circle yet"}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-col items-center gap-3">
        <p className="text-body-2-medium text-text-secondary">{pick ? `Code shown on ${pick.name}` : "Pick a Mac first"}</p>
        <InputOtp aria-label="Pair code" length={6} groupEvery={3} value={code} onChange={setCode} onComplete={(c) => pick && c.length === 6 && setAsk(true)} isDisabled={!pick || state === "busy"} isInvalid={state === "error"} />
        <div className="flex h-8 items-center">
          {state === "busy" ? (
            <span className="text-body-2-regular text-text-tertiary">Pairing</span>
          ) : err ? (
            <span className="text-body-2-regular text-text-error-primary">{err}</span>
          ) : (
            <span className="text-caption-1-regular text-text-tertiary">Codes last 5 minutes and work once.</span>
          )}
        </div>
      </div>
      <AlertDialog
        isOpen={ask}
        onOpenChange={setAsk}
        variant="default"
        icon={false}
        title={`Pair with ${pick?.name || "this Mac"}?`}
        description="Both Macs will swap copies of every source that's on. Only pair Macs you own. Unpairing stops future sync but doesn't delete copies already sent."
        confirmLabel="Pair"
        onCancel={() => setCode("")}
        onConfirm={() => pair()}
      />
    </div>
  );
}
