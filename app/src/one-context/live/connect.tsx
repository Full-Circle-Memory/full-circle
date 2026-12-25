import { useEffect, useState } from "react";
import { RiAddLine, RiArrowLeftSLine, RiCheckLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader, AlertDialog } from "@/components/base/modal/modal";
import { Switch } from "@/components/base/switch/switch";
import { cx } from "@/utils/cx";
import { ago, api, type LiveAi, type LiveState, type Remote, type Setup } from "./api";
import { AiIcon, Card, CopyField, isConnected, readable, Section } from "./common";
import { go, openConnect } from "./app";

type Client = "claudedesktop" | "claudecode" | "claudeweb" | "cursor" | "chatgpt" | "other";
const APPS: { id: Client; name: string; sub: string }[] = [
  { id: "claudedesktop", name: "Claude Desktop", sub: "One click" },
  { id: "claudecode", name: "Claude Code", sub: "One command" },
  { id: "cursor", name: "Cursor", sub: "One click" },
  { id: "claudeweb", name: "Claude on the web", sub: "And on your phone" },
  { id: "chatgpt", name: "ChatGPT", sub: "On the web" },
  { id: "other", name: "Other AI app", sub: "Zed, Windsurf and more" },
];

/** The apps that sign in over the web instead of holding a private link. */
const webApp = (c: Client | null) => (c === "claudeweb" ? "claude" : c === "chatgpt" ? "chatgpt" : null);

/** A link made for a Claude client works for both Desktop and Code, so reuse it. */
function existing(st: LiveState, client: Client) {
  const web = webApp(client);
  if (web) return st.ais.find((a) => a.remote && a.client === web);
  const same = (a: LiveAi) => !a.remote && (a.client === client || (a.client === "claude" && (client === "claudedesktop" || client === "claudecode")));
  return st.ais.find(same);
}

/**
 * Connecting an AI is one quiet step: pick the app, do the one thing it needs, done.
 * Every connected AI reads the sources that are on. Each still gets its own private link, so
 * one can be disconnected without touching the others.
 */
export function ConnectSheet({ st, isOpen, onClose }: { st: LiveState; isOpen: boolean; onClose: () => void }) {
  const [client, setClient] = useState<Client | null>(null);
  const [made, setMade] = useState<{ ai: LiveAi; setup: Setup } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (isOpen) {
      setClient(null);
      setMade(null);
      setDone(null);
      setErr(null);
    }
  }, [isOpen]);

  const pick = async (c: Client) => {
    setErr(null);
    setClient(c);
    if (webApp(c)) return;
    try {
      const have = existing(st, c);
      setMade(have ? await api<{ ai: LiveAi; setup: Setup }>(`/api/ais/${have.id}/setup`) : await api<{ ai: LiveAi; setup: Setup }>("/api/ais", { body: { client: c } }));
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const app = APPS.find((a) => a.id === client);
  const on = readable(st).length;
  const enabled = st.sources.filter((s) => s.enabled);
  // The live copy of the AI we just set up. The state reloads on "ai-connected", so this flips on its own.
  const linked = made ? st.ais.find((a) => a.id === made.ai.id) : undefined;
  const connected = !!linked && isConnected(linked);
  const web = webApp(client);
  // Only offered once this Mac has a public address.
  const apps = APPS.filter((a) => a.id !== "claudeweb" || st.remote?.on);

  return (
    <Modal isOpen={isOpen} onOpenChange={(o) => !o && onClose()} size="md" aria-label="Connect an AI">
      <ModalHeader title={app ? `Connect ${app.name}` : "Connect an AI"}>
        <p className="pt-1 text-body-2-regular text-text-secondary">
          {web ? "You pick what it can read when you sign in." : on ? `It can read your memory: the ${on} ${on === 1 ? "source" : "sources"} you have on, and any you turn on later.` : "Turn on a source first, so it has something to read."}
        </p>
      </ModalHeader>
      <ModalBody>
        {!client && (
          <div className="grid grid-cols-2 gap-2">
            {apps.map((a) => {
              const live = webApp(a.id) ? !!st.remote?.on : st.clients[a.id]?.live !== false;
              const have = existing(st, a.id);
              const sub = have && isConnected(have) ? "Connected" : live ? a.sub : "Not supported yet";
              return (
                <button
                  key={a.id}
                  type="button"
                  disabled={!live}
                  onClick={() => pick(a.id)}
                  title={live ? undefined : st.clients[a.id]?.why}
                  className={cx(
                    "flex items-center gap-3 rounded-2xl bg-background-secondary-default px-3 py-3 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    live ? "cursor-pointer hover:bg-background-secondary-hover" : "cursor-not-allowed opacity-55",
                  )}
                >
                  <AiIcon ai={webApp(a.id) || a.id} size={32} />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-body-medium text-text-primary">{a.name}</span>
                    <span className="truncate text-caption-1-regular text-text-tertiary">{sub}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {web && st.remote && <WebSteps remote={st.remote} only={web} />}
        {client && made && <SetupFor client={client} made={made} onDone={setDone} />}
        {client && made && (
          <p className="mt-4 text-body-2-regular text-text-secondary">Full Circle never sends your data to an AI company. The app you connect may send what it reads to its own provider.</p>
        )}
        {client && made && connected && (
          <div className="mt-4 flex items-start gap-3 rounded-2xl bg-notification-success-background px-4 py-3">
            <RiCheckLine className="mt-0.5 size-5 shrink-0 text-notification-success-foreground" />
            {on ? (
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-body-medium text-text-primary">{app?.name || linked?.name} is connected</span>
                <span className="text-body-2-regular text-text-secondary">Ask it: What's on my calendar this week?</span>
              </span>
            ) : (
              <>
                <span className="min-w-0 flex-1 text-body-medium text-text-primary">{app?.name || linked?.name} is connected. Set up a source before you ask it something.</span>
                <Button size="small" variant="secondary" className="shrink-0" onClick={() => (onClose(), go({ page: "sources" }))}>
                  Sources
                </Button>
              </>
            )}
          </div>
        )}
        {client && made && !connected && <p className="mt-4 text-body-2-regular text-text-tertiary">Not verified yet. You can close this and finish later.</p>}
        {done && !connected && (
          <div className="mt-4 flex items-center gap-3 rounded-2xl bg-notification-success-background px-4 py-3">
            <RiCheckLine className="size-5 shrink-0 text-notification-success-foreground" />
            <span className="text-body-medium text-text-primary">{done}</span>
          </div>
        )}
        {err && <p className="pt-3 text-body-2-regular text-text-error-primary">{err}</p>}
      </ModalBody>
      <ModalFooter>
        {client ? (
          <Button variant="ghost" size="small" className="me-auto" leadingIcon={RiArrowLeftSLine} onClick={() => (setClient(null), setMade(null), setDone(null), setErr(null))}>
            Other apps
          </Button>
        ) : null}
        <Button size="small" variant={client ? "primary" : "secondary"} onClick={onClose}>
          {client ? "Done" : "Cancel"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

/** The one step each app needs. One-click where the app allows it, copy-paste where it doesn't. */
function SetupFor({ client, made, onDone }: { client: Client; made: { ai: LiveAi; setup: Setup }; onDone: (msg: string) => void }) {
  const { ai, setup } = made;
  const [busy, setBusy] = useState(false);
  const run = (path: string, msg: string) => {
    setBusy(true);
    api(path, { body: {} })
      .then(() => onDone(msg))
      .catch((e) => onDone((e as Error).message))
      .finally(() => setBusy(false));
  };
  if (client === "claudedesktop")
    return (
      <div className="flex flex-col gap-3">
        <Button size="small" onClick={() => run(`/api/ais/${ai.id}/install-desktop`, "Added. Quit and reopen Claude to load it.")} disabled={busy}>
          Add to Claude Desktop
        </Button>
        <p className="text-body-2-regular text-text-secondary">Or paste this into Claude's config (Settings, Developer, Edit Config).</p>
        <CopyField value={setup.claudeDesktop} multiline label="Copy config" />
      </div>
    );
  if (client === "claudecode")
    return (
      <div className="flex flex-col gap-3">
        <ol className="flex flex-col gap-1 text-body-2-regular text-text-secondary">
          <li>1. Copy the command.</li>
          <li>2. Run it in Terminal.</li>
          <li>3. Ask Claude Code to use Full Circle.</li>
        </ol>
        <CopyField value={setup.claudeCode} label="Copy command" showLabel />
        <p className="text-body-2-regular text-status-orange-text">This command holds a private key. Don't share it or post it in screenshots. Your terminal may also save it in its history.</p>
      </div>
    );
  if (client === "cursor")
    return (
      <div className="flex flex-col gap-3">
        <Button size="small" onClick={() => run(`/api/ais/${ai.id}/open-cursor`, "Sent to Cursor. Click Install there.")} disabled={busy}>
          Add to Cursor
        </Button>
        <p className="text-body-2-regular text-text-secondary">Or paste this into ~/.cursor/mcp.json.</p>
        <CopyField value={setup.cursor} multiline label="Copy config" />
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body-2-regular text-text-secondary">Your private link. Paste it into any AI app on this Mac that asks for a server link. Treat it like a password.</p>
      <CopyField value={setup.url} label="Copy link" />
    </div>
  );
}

const WEB_APPS = [
  { id: "claude", name: "Claude", step: "Add custom connector, then paste the address. Works on your phone too.", open: "https://claude.ai/customize/connectors" },
  { id: "chatgpt", name: "ChatGPT", step: "Add custom MCP server, then paste the address.", open: "https://chatgpt.com/plugins" },
];

/** The address, where to paste it, and the code the sign-in page asks for. */
function WebSteps({ remote: { url, lastSignIn: last }, only }: { remote: Remote; only?: string }) {
  const [code, setCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!code) return;
    const t = setTimeout(() => setCode(null), Math.max(0, code.expiresAt - Date.now()));
    return () => clearTimeout(t);
  }, [code]);
  const get = () =>
    api<{ code: string; expiresAt: number }>("/api/remote/code", { body: {} })
      .then((c) => (setErr(null), setCode(c)))
      .catch((e) => setErr((e as Error).message));
  const row = "flex min-h-14 items-center gap-3 border-b border-separator-border py-3 pe-4 last:border-b-0";
  return (
    <div className="flex flex-col gap-3">
      <CopyField value={url} label="Copy address" showLabel />
      <Card className="ps-4">
        {WEB_APPS.filter((a) => !only || a.id === only).map((a) => (
          <div key={a.id} className={row}>
            <AiIcon ai={a.id} size={28} />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-body-regular text-text-primary">{a.name}</span>
              <span className="text-body-2-regular text-text-secondary">{a.step}</span>
            </span>
            <Button size="small" variant="secondary" className="shrink-0" aria-label={`Open ${a.name}`} onClick={() => window.open(a.open, "_blank", "noopener")}>
              Open
            </Button>
          </div>
        ))}
        <div className={row}>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-body-regular text-text-primary">Sign-in code</span>
            <span className={cx("text-body-2-regular", err ? "text-text-error-primary" : "text-text-secondary")}>{err || (code ? `Only type it on a page at ${new URL(url).host}. Anywhere else is a trick.` : "The sign-in page asks for it. It works once, for 10 minutes.")}</span>
          </span>
          {code ? (
            <span className="flex h-8 shrink-0 items-center text-title-3-semibold text-text-primary tabular-nums select-all" aria-live="polite">
              {code.code}
            </span>
          ) : (
            <Button size="small" variant="secondary" className="shrink-0" onClick={get}>
              Get a code
            </Button>
          )}
        </div>
      </Card>
      {last && Date.now() - last.at < 3600e3 && (
        <p className="text-body-2-regular text-text-secondary" role="status">
          {last.name} signed in {ago(last.at).toLowerCase()} and can read {last.sources} {last.sources === 1 ? "source" : "sources"}. Not you? Disconnect it under Other AI apps{only ? " in Settings" : ""}.
        </p>
      )}
    </div>
  );
}

/** Settings: the public address for Claude and ChatGPT on the web, and the switch that closes it. */
export function WebSection({ remote }: { remote: Remote }) {
  return (
    <Section
      label="Claude and ChatGPT on the web"
      action={<Switch aria-label="Let web apps connect" size="sm" isSelected={remote.on} onChange={(on) => void api("/api/remote", { body: { on } }).catch(() => {})} />}
    >
      {remote.on ? (
        <WebSteps remote={remote} />
      ) : (
        <Card className="px-4 py-3.5">
          <p className="text-body-2-regular text-text-tertiary">Off. Web apps can't reach this Mac. The ones you connected work again when you turn it on.</p>
        </Card>
      )}
    </Section>
  );
}

/** "Last read 4 min ago", with how much a web AI was given in front. */
function usedLine(a: LiveAi) {
  const used = a.lastCallAt ? `Last read ${ago(a.lastCallAt).toLowerCase()}` : isConnected(a) ? "Connected, no reads yet" : "Not used yet";
  if (!a.sources) return used;
  const n = `${a.sources.length} ${a.sources.length === 1 ? "source" : "sources"}`;
  return a.lastCallAt ? `${n}, ${used.toLowerCase()}` : `${n}, no reads yet`;
}

/** Settings: the apps that hold a link, and a way to cut one off. */
export function ConnectedAppsSection({ st }: { st: LiveState }) {
  const [drop, setDrop] = useState<LiveAi | null>(null);
  return (
    <Section
      label="Other AI apps"
      action={
        <Button size="xs" variant="secondary" leadingIcon={RiAddLine} onClick={openConnect}>
          Connect one
        </Button>
      }
    >
      {st.ais.length === 0 ? (
        <Card className="px-4 py-3.5">
          <p className="text-body-2-regular text-text-tertiary">Claude Desktop, Cursor and other AI apps can read your memory too. None are connected.</p>
        </Card>
      ) : (
        <Card className="ps-4">
          {st.ais.map((a) => (
            <div key={a.id} className="flex min-h-14 items-center gap-3 border-b border-separator-border py-3 pe-4 last:border-b-0">
              <AiIcon ai={a} size={28} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-body-regular text-text-primary">{a.name}</span>
                <span className="truncate text-body-2-regular text-text-secondary">{usedLine(a)}</span>
              </span>
              <Button size="small" variant="secondary" onClick={() => setDrop(a)}>
                Disconnect
              </Button>
            </div>
          ))}
        </Card>
      )}
      <AlertDialog
        isOpen={!!drop}
        onOpenChange={(o) => !o && setDrop(null)}
        title={`Disconnect ${drop?.name}?`}
        description={drop?.remote ? "It can't read your memory from now on. You can connect it again any time." : "Its private link stops working right away. You can connect it again any time."}
        confirmLabel="Disconnect"
        onConfirm={async () => {
          if (drop) await api(`/api/ais/${drop.id}`, { method: "DELETE" });
          setDrop(null);
        }}
      />
    </Section>
  );
}
