// What a source needs before it can be read: folders, an export, a token or Slack workspaces.
import { useState, type ReactNode } from "react";
import { RiAddLine, RiCloseLine, RiExternalLinkLine, RiFile3Line, RiFolder3Line } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { cx } from "@/utils/cx";
import { api, num, type LiveSource } from "./api";
import { MiniButton } from "./panel";

export interface PickedFolder {
  path: string;
  name: string;
  where: string;
  state: "ok" | "missing" | "denied";
  count: number;
}
export interface Suggested {
  kind: "folder" | "file";
  path: string;
  name: string;
}
interface Props {
  s: LiveSource;
  folders?: PickedFolder[];
  suggest?: Suggested[];
}

const BOX = "mb-7 flex flex-col gap-3 rounded-[14px] bg-background-secondary-default p-3.5";
const LINE = "flex min-h-10 items-center gap-3 text-body-2-regular text-text-primary";
const ICON = "size-5 shrink-0 text-foreground-icon-secondary";
const NOTE = "text-body-2-regular text-text-secondary";
const FAILED = "text-body-2-regular text-text-error-primary";

/** Runs one thing at a time and keeps what went wrong, in the server's own words. */
function useWork() {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const work = async (what: string, job: () => Promise<unknown>) => {
    setBusy(what);
    setError("");
    try {
      await job();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy("");
    }
  };
  return { busy, error, work };
}

export function SourceSetup(p: Props) {
  if (p.s.setup === "folders") return <Folders {...p} />;
  if (p.s.setup === "health") return <Health {...p} />;
  if (p.s.setup === "file") return <Export {...p} />;
  if (p.s.setup === "token") return <Account {...p} />;
  if (p.s.setup === "slack") return <Workspaces {...p} />;
  return null;
}

/* ---------------------------------------------------------------- folders */

/** Adding opens the native macOS picker. The kind only matters for a source that takes both. */
const pick = (s: LiveSource, body: object = {}) => api(`/api/sources/${s.id}/pick`, { body });
/** Turning a source on goes straight to the picker when a folder or export is all it needs. */
export async function setSource(s: LiveSource, on: boolean) {
  await api(`/api/sources/${s.id}`, { body: { enabled: on } });
  if (on && ((s.setup === "folders" && !s.config.folders?.length) || (s.setup === "file" && !s.config.path))) await pick(s);
}
const unpick = (s: LiveSource, body: object) => api(`/api/sources/${s.id}/unpick`, { body });

function FolderRows({ s, folders, busy, work }: Props & Pick<ReturnType<typeof useWork>, "busy" | "work">) {
  return folders?.map((f) => (
    <div key={f.path} className={LINE} title={f.path}>
      <RiFolder3Line className={ICON} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{f.name}</span>
        <span className="block truncate text-caption-1-regular text-text-tertiary">{f.where}</span>
      </span>
      {f.state === "ok" ? (
        !s.private && <span className="shrink-0 text-caption-1-regular text-text-tertiary tabular-nums">{num(f.count)}</span>
      ) : (
        <span className="shrink-0 text-caption-1-regular text-status-orange-text">{f.state === "denied" ? "No access" : "Not found"}</span>
      )}
      <MiniButton label={`Remove ${f.name}`} icon={RiCloseLine} onClick={() => work(f.path, () => unpick(s, { folder: f.path }))} disabled={!!busy} />
    </div>
  ));
}

function Folders({ s, folders }: Props) {
  const { busy, error, work } = useWork();
  return (
    <div className={BOX}>
      {!!folders?.length && (
        <div className="flex flex-col gap-1">
          <FolderRows s={s} folders={folders} busy={busy} work={work} />
        </div>
      )}
      <Row>
        <Button size="small" variant="secondary" leadingIcon={RiAddLine} onClick={() => work("add", () => pick(s))} disabled={!!busy}>
          {busy === "add" ? "Choose in the dialog" : "Add folder"}
        </Button>
      </Row>
      {error && <p className={FAILED}>{error}</p>}
    </div>
  );
}

const Row = ({ children }: { children: ReactNode }) => <div className="flex flex-wrap items-center gap-2">{children}</div>;
const fileName = (p: string) => p.split("/").pop() || p;

function Export({ s }: Props) {
  const { busy, error, work } = useWork();
  return (
    <div className={BOX}>
      {s.config.path && (
        <div className={LINE} title={s.config.path}>
          <RiFile3Line className={ICON} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{fileName(s.config.path)}</span>
        </div>
      )}
      <Row>
        <Button size="small" variant="secondary" onClick={() => work("file", () => pick(s))} disabled={!!busy}>
          {busy ? "Choose in the dialog" : s.config.path ? "Change file" : "Choose file"}
        </Button>
      </Row>
      {error && <p className={FAILED}>{error}</p>}
    </div>
  );
}

/** Health comes as an export from the iPhone, or a folder an app on the iPhone keeps filling. */
function Health({ s, folders, suggest }: Props) {
  const { busy, error, work } = useWork();
  const file = s.config.path;
  const more = (suggest || []).filter((x) => !folders?.some((f) => f.path === x.path) && file !== x.path);
  return (
    <div className={BOX}>
      {(file || !!folders?.length) && (
        <div className="flex flex-col gap-1">
          {file && (
            <div className={LINE} title={file}>
              <RiFile3Line className={ICON} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{fileName(file)}</span>
              <MiniButton label="Remove export" icon={RiCloseLine} onClick={() => work("unfile", () => unpick(s, { kind: "file" }))} disabled={!!busy} />
            </div>
          )}
          <FolderRows s={s} folders={folders} busy={busy} work={work} />
        </div>
      )}
      {!file && !folders?.length && (
        <div className={cx(NOTE, "flex flex-col gap-1.5")}>
          <p>On your iPhone, open Health, tap your photo, then Export All Health Data. AirDrop it to this Mac and choose it here.</p>
          <p>To stay up to date, use an iPhone app like Health Auto Export that saves to a folder, and add that folder.</p>
        </div>
      )}
      {more.map((x) => (
        <div key={x.path} className={LINE} title={x.path}>
          <RiFolder3Line className={ICON} aria-hidden />
          <span className="min-w-0 flex-1 truncate">Found {x.name}</span>
          <Button size="small" variant="secondary" onClick={() => work(x.path, () => pick(s, { kind: x.kind, path: x.path }))} disabled={!!busy}>
            Use it
          </Button>
        </div>
      ))}
      <Row>
        <Button size="small" variant="secondary" onClick={() => work("file", () => pick(s, { kind: "file" }))} disabled={!!busy}>
          {busy === "file" ? "Choose in the dialog" : file ? "Change export" : "Choose export"}
        </Button>
        <Button size="small" variant="secondary" leadingIcon={RiAddLine} onClick={() => work("add", () => pick(s, { kind: "folder" }))} disabled={!!busy}>
          {busy === "add" ? "Choose in the dialog" : "Add folder"}
        </Button>
      </Row>
      {error && <p className={FAILED}>{error}</p>}
    </div>
  );
}

/* ----------------------------------------------------------------- tokens */

/** One field for a token. It goes to the Mac's Keychain, and never comes back to this page. */
function TokenForm({ label, send, children }: { label: string; send: (token: string) => Promise<unknown>; children?: ReactNode }) {
  const [token, setToken] = useState("");
  const { busy, error, work } = useWork();
  const go = async () => {
    if (token.trim() && !busy && (await work("send", () => send(token)))) setToken("");
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <div className="flex items-start gap-2">
        <Input aria-label={label} placeholder={label} type="password" autoComplete="off" size="small" value={token} onChange={setToken} isInvalid={!!error} className="min-w-0 flex-1" />
        <Button size="small" type="submit" disabled={!token.trim() || !!busy}>
          {busy ? "Checking" : "Connect"}
        </Button>
        {children}
      </div>
      {error && <p className={FAILED}>{error}</p>}
    </form>
  );
}

/** A connected account or workspace. Removing it also removes what it brought in, so it asks once. */
function Connected({ name, detail, verb, warn, remove }: { name: string; detail?: string; verb: string; warn: string; remove: () => Promise<unknown> }) {
  const [asking, setAsking] = useState(false);
  const { busy, error, work } = useWork();
  return (
    <div className="flex flex-col">
      <div className={LINE}>
        <span className="min-w-0 flex-1">
          <span className="block truncate">{asking ? warn : name}</span>
          {detail && !asking && <span className="block truncate text-caption-1-regular text-text-tertiary">{detail}</span>}
        </span>
        {asking && (
          <Button size="small" variant="ghost" onClick={() => setAsking(false)} disabled={!!busy}>
            Cancel
          </Button>
        )}
        <Button size="small" variant="secondary" onClick={() => (asking ? work("remove", remove) : setAsking(true))} disabled={!!busy}>
          {verb}
        </Button>
      </div>
      {error && <p className={FAILED}>{error}</p>}
    </div>
  );
}

function Account({ s }: Props) {
  if (s.config.account)
    return (
      <div className={BOX}>
        <Connected name={s.config.account.name} verb="Disconnect" warn={`Disconnect and delete what ${s.name} brought in?`} remove={() => api(`/api/sources/${s.id}/disconnect`, { body: {} })} />
      </div>
    );
  return (
    <div className={BOX}>
      <p className={NOTE}>
        {s.token?.hint}.{" "}
        <a href={s.token?.url} target="_blank" rel="noreferrer" className="rounded text-accent-700 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-border-focus-ring">
          Open {s.name}
        </a>
      </p>
      <TokenForm label="Access token" send={(token) => api(`/api/sources/${s.id}/connect`, { body: { token } })} />
    </div>
  );
}

function Workspaces({ s }: Props) {
  const list = s.config.workspaces || [];
  const [adding, setAdding] = useState(false);
  const { error, work } = useWork();
  const open = adding || !list.length;
  return (
    <div className={BOX}>
      {list.map((w) => (
        <Connected key={w.team} name={w.name} detail={w.domain} verb="Remove" warn={`Remove ${w.name} and its messages?`} remove={() => api(`/api/slack/workspaces/${w.team}`, { method: "DELETE" })} />
      ))}
      {open ? (
        <>
          <ol className={cx(NOTE, "flex list-decimal flex-col gap-1 ps-5")}>
            <li>Create your own Slack app. It comes filled in and can only read.</li>
            <li>Install it to your workspace.</li>
            <li>Open OAuth & Permissions, copy the User OAuth Token and paste it here.</li>
          </ol>
          <Row>
            <Button size="small" variant="secondary" trailingIcon={RiExternalLinkLine} onClick={() => work("app", () => api("/api/slack/new-app", { body: {} }))}>
              Create Slack app
            </Button>
          </Row>
          {error && <p className={FAILED}>{error}</p>}
          <TokenForm
            label="User OAuth Token"
            send={async (token) => {
              await api("/api/slack/workspaces", { body: { token } });
              setAdding(false);
            }}
          >
            {list.length > 0 && (
              <Button size="small" variant="ghost" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            )}
          </TokenForm>
        </>
      ) : (
        <Row>
          <Button size="small" variant="secondary" leadingIcon={RiAddLine} onClick={() => setAdding(true)}>
            Add workspace
          </Button>
        </Row>
      )}
    </div>
  );
}
