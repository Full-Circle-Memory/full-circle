import { useState } from "react";
import { RiCheckLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";
import { api, type LiveState, type PermKey } from "./api";
import { readable, SourceIcon } from "./common";
import { usePerms } from "./grant";
import { setSource } from "./setup";

const KEY = "oc.onboarded";
export const onboarded = () => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return true;
  }
};
const finish = () => {
  try {
    localStorage.setItem(KEY, "1");
  } catch {}
};

/** Sources most people want first. */
const FIRST = ["calendar", "reminders", "notes", "imessage", "mail", "contacts", "files", "voicememos", "claudecode", "codex"];
/** Which macOS grant each source waits on, besides Full Disk Access. */
const GRANTS: Record<string, PermKey> = { calendar: "calendar", reminders: "reminders", contacts: "contacts", photos: "photos" };

/** Three steps: pick sources, allow access with one button, say hi. */
export function Onboarding({ st, onDone }: { st: LiveState; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const here = st.sources.filter((s) => s.state !== "not_found").sort((a, b) => rank(a.id) - rank(b.id));
  const on = here.filter((s) => s.enabled);
  const { native, hasNative } = usePerms(2000);
  const [granting, setGranting] = useState(false);
  const needFda = on.some((s) => s.permission === "fda") && native?.fda !== "granted" && st.fullDiskAccess !== true;
  const asks = on.map((s) => GRANTS[s.id]).filter(Boolean) as PermKey[];
  const pendingAsks = asks.filter((k) => (native as unknown as Record<string, string> | null)?.[k] !== "granted");
  const allSet = !needFda && (!hasNative || pendingAsks.length === 0);

  const grant = async () => {
    setGranting(true);
    try {
      const n = window.ocNative;
      if (n) for (const k of pendingAsks) await n.request(k).catch(() => {});
      if (needFda) {
        if (n) n.openPane("fda");
        else await api("/api/open-settings", { body: { pane: "fda" } });
      }
      await api("/api/permissions/recheck", { body: {} }).catch(() => {});
    } finally {
      setGranting(false);
    }
  };
  const done = () => {
    finish();
    onDone();
  };

  return (
    <div className="flex h-full flex-col items-center justify-center px-8 pb-12">
      <div className="flex w-full max-w-[640px] flex-col gap-8">
        <div className="flex items-center justify-center gap-2" aria-label={`Step ${step + 1} of 3`}>
          {[0, 1, 2].map((i) => (
            <span key={i} className={cx("h-1 w-8 rounded-full transition-colors", i <= step ? "bg-text-primary" : "bg-background-tertiary-default")} />
          ))}
        </div>

        {step === 0 && (
          <>
            <Head title="What should your AI remember?" sub="Pick the apps it may read. Everything stays on this Mac, and you can change this any time." />
            <div className="grid max-h-[360px] grid-cols-3 gap-2 overflow-y-auto p-0.5">
              {here.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSource(s, !s.enabled)}
                  aria-pressed={s.enabled}
                  className={cx(
                    "flex cursor-pointer items-center gap-2.5 rounded-2xl px-3 py-2.5 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                    s.enabled ? "bg-background-secondary-hover ring-1 ring-border-button-hover ring-inset" : "bg-background-secondary-default hover:bg-background-secondary-hover",
                  )}
                >
                  <SourceIcon source={s} size={28} dim={!s.enabled} />
                  <span className="min-w-0 flex-1 truncate text-body-2-medium text-text-primary">{s.name}</span>
                  {s.enabled && <RiCheckLine className="size-4 shrink-0 text-foreground-icon-primary" aria-hidden />}
                </button>
              ))}
            </div>
            <Footer>
              <Button onClick={() => setStep(1)} disabled={!on.length}>
                {on.length ? `Continue with ${on.length}` : "Pick at least one"}
              </Button>
            </Footer>
          </>
        )}

        {step === 1 && (
          <>
            <Head
              title={allSet ? "You're all set" : "Let your Mac share them"}
              sub={allSet ? "Full Circle can read everything you picked. It only reads, it never changes anything." : needFda ? "macOS asks once per app. For Messages, Mail and Safari it opens Full Disk Access: switch Full Circle on there, then come back." : "macOS asks once per app. Full Circle only reads, it never changes anything."}
            />
            <Footer>
              {!allSet && (
                <Button onClick={grant} disabled={granting}>
                  {granting ? "Waiting for macOS" : "Allow access"}
                </Button>
              )}
              <Button variant={allSet ? "primary" : "ghost"} onClick={() => setStep(2)}>
                {allSet ? "Continue" : "Skip for now"}
              </Button>
            </Footer>
          </>
        )}

        {step === 2 && (
          <>
            <Head
              title="Say hi"
              sub={readable(st).length ? "Your memory is ready. Ask it anything, like what you did yesterday or who you owe a reply." : "Your memory is filling up in the background. You can ask now, answers get better as it reads."}
            />
            <Footer>
              <Button onClick={done}>Start chatting</Button>
            </Footer>
          </>
        )}
      </div>
    </div>
  );
}

function Head({ title, sub }: { title: string; sub: string }) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <h1 className="text-title-1-medium text-text-primary">{title}</h1>
      <p className="max-w-md text-body-regular text-text-secondary">{sub}</p>
    </div>
  );
}
function Footer({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center justify-center gap-2">{children}</div>;
}
const rank = (id: string) => {
  const i = FIRST.indexOf(id);
  return i < 0 ? 99 : i;
};
