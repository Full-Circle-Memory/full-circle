import { useState } from "react";
import { RiExternalLinkLine, RiFolderOpenLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Switch } from "@/components/base/switch/switch";
import { AlertDialog, Modal, ModalBody, ModalHeader } from "@/components/base/modal/modal";
import { ago, api, bytes, num, useLive, type ActivityRow, type LiveState } from "./api";
import { Card, Section, SourceIcon } from "./common";
import { MacsSection } from "./devices";
import { PermissionsSection, useMissingPerms } from "./grant";
import { ConnectedAppsSection, WebSection } from "./connect";

const REPO = "https://github.com/Full-Circle-Memory/full-circle";

function Row({ label, sub, children }: { label: string; sub?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-14 items-center gap-6 border-b border-separator-border py-3 pe-4 last:border-b-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body-regular text-text-primary">{label}</span>
        {sub && <span className="text-body-2-regular text-text-secondary">{sub}</span>}
      </div>
      {children}
    </div>
  );
}

/** A read in plain words. */
function said(r: ActivityRow, who: string, source: string | undefined) {
  if (r.blocked) return `${who} was kept out of ${source || "a source"} because it's ${/not shared/.test(r.result || "") ? "not shared with it" : "off"}`;
  switch (r.tool) {
    case "search":
      return r.query && r.query !== "(empty)" ? `${who} looked for "${r.query}"${source ? ` in ${source}` : ""}` : `${who} searched ${source || "your memory"}`;
    case "timeline":
      return `${who} read your day${source ? ` in ${source}` : ""}`;
    case "people":
      return `${who} looked up ${r.query || "a person"}`;
    case "list_sources":
      return `${who} checked your sources`;
    case "sign_in":
      return `${who} signed in`;
    default:
      return `${who} read ${source || "your memory"}`;
  }
}

/** Every read any AI made, from Full Circle's own log. Three lines, the newest first. */
function RecentReads({ st }: { st: LiveState }) {
  const { data } = useLive<{ activity: ActivityRow[] }>("/api/activity?limit=40", ["activity"], 30_000);
  const rows = (data?.activity || []).filter((r) => r.tool !== "list_sources").slice(0, 3);
  const [clearing, setClearing] = useState(false);
  return (
    <Row
      label="Recent reads"
      sub={
        !rows.length ? (
          "Nothing has read your memory yet."
        ) : (
          <span className="flex flex-col gap-1 pt-1">
            {rows.map((r) => {
              const s = st.sources.find((x) => x.id === r.source);
              const who = r.ai_id === "chat-local" ? "Chat" : st.ais.find((a) => a.id === r.ai_id)?.name || "An AI";
              return (
                <span key={r.id} className="flex items-center gap-2">
                  {s && <SourceIcon source={s} size={14} dim={!!r.blocked} />}
                  <span className="min-w-0 flex-1 truncate">{said(r, who, s?.name)}</span>
                  <span className="shrink-0 text-text-tertiary">{ago(r.ts)}</span>
                </span>
              );
            })}
          </span>
        )
      }
    >
      {rows.length > 0 && (
        <Button size="xs" variant="ghost" onClick={() => setClearing(true)}>
          Clear
        </Button>
      )}
      <AlertDialog
        isOpen={clearing}
        onOpenChange={setClearing}
        title="Clear the read log?"
        description="The list of what your AIs read is removed from this Mac. Your sources and chats stay."
        confirmLabel="Clear"
        onConfirm={() => api("/api/activity/clear", { body: {} })}
      />
    </Row>
  );
}

/** One anonymous note to the makers, off until switched on. The daemon sends it (server/src/ping.mjs). */
function PingRow() {
  const { data } = useLive<{ on: boolean; sent: boolean; ask: boolean }>("/api/ping", ["settings"]);
  if (!data) return null;
  return (
    <Row
      label="Tell us it works"
      sub={data.sent ? "Sent. It said your app version and nothing else." : "Sends your app version one time, after an AI has read from a source. Nothing about you or your memory."}
    >
      <Switch aria-label="Tell us it works" size="sm" isSelected={data.on} onChange={(on) => void api("/api/ping", { body: { on } }).catch(() => {})} />
    </Row>
  );
}

/** Settings sheet: the AI apps that can read your memory, where it lives, and how to wipe it. */
export function SettingsSheet({ st, isOpen, onClose, reload }: { st: LiveState; isOpen: boolean; onClose: () => void; reload: () => void }) {
  const [wipe, setWipe] = useState(false);
  const missing = useMissingPerms(st);
  const multi = (st.devices?.length || 1) > 1;
  return (
    <Modal isOpen={isOpen} onOpenChange={(o) => !o && onClose()} size="lg" aria-label="Settings">
      <ModalHeader title="Settings" />
      <ModalBody className="flex max-h-[72vh] flex-col gap-8 pb-6">
        <ConnectedAppsSection st={st} />
        {st.remote && <WebSection remote={st.remote} />}

        <Section label="Your memory">
          <Card className="ps-4">
            <Row label="Kept on this Mac" sub={`${num(st.totals.items)} things saved · ${bytes(st.totals.dbBytes)}`}>
              <Button size="small" variant="secondary" leadingIcon={RiFolderOpenLine} onClick={() => api("/api/reveal", { body: {} })}>
                Show folder
              </Button>
            </Row>
            <RecentReads st={st} />
            <PingRow />
            <Row label="Erase your memory" sub="Deletes everything Full Circle saved on this Mac, including chats and the read log. Your apps are not touched.">
              <Button size="small" variant="danger" onClick={() => setWipe(true)}>
                Erase
              </Button>
            </Row>
          </Card>
        </Section>

        {missing > 0 && <PermissionsSection st={st} />}
        {multi && <MacsSection st={st} />}

        <p className="flex items-center gap-1 text-caption-1-regular text-text-tertiary">
          Read-only on every source. What you save only leaves this Mac when your AI app sends it.
          <a href={`${REPO}/issues/new/choose`} target="_blank" rel="noopener" className="ms-auto flex items-center gap-1 text-text-secondary outline-none hover:text-text-primary">
            Report a problem <RiExternalLinkLine className="size-3" />
          </a>
        </p>
      </ModalBody>
      <AlertDialog
        isOpen={wipe}
        onOpenChange={setWipe}
        title="Erase your memory?"
        description={`${num(st.totals.items)} saved things, your chats and the read log are deleted from this Mac. Sources that are on start reading again. Paired Macs keep their copies.`}
        confirmLabel="Erase"
        onConfirm={async () => {
          await api("/api/wipe", { body: { confirm: "wipe" } });
          reload();
        }}
      />
    </Modal>
  );
}
