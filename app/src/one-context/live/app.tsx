import { useEffect, useRef, useState } from "react";
import { RiArrowLeftSLine, RiEditLine, RiLayoutMasonryLine, RiSettings4Line } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";
import { Lockup } from "../parts";
import { useLive, type LiveState } from "./api";
import { primeDevices, readable } from "./common";
import { ConnectSheet } from "./connect";
import { SettingsSheet } from "./settings";
import { useMissingPerms } from "./grant";
import { AskRow, ChatPane, ChatsMenu, openChat } from "./chat";
import { AppsList, openSource, SourcePage } from "./home";
import { useLayout, WidgetsPanel } from "./layout";
import { Onboarding, onboarded } from "./onboarding";
import { OverviewPage } from "./overview";

const ICON_BTN = "relative flex size-8 cursor-pointer items-center justify-center rounded-[9px] text-foreground-icon-secondary outline-none transition-colors hover:bg-background-secondary-default hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring";
type Sheet = "settings" | "connect";
const SHEETS: Sheet[] = ["settings", "connect"];
/** home: the apps list on a phone, the overview on a Mac. */
type Route = { view: "home" } | { view: "overview" } | { view: "source"; id: string } | { view: "chat"; id: string | null };

/** Everything rides the hash: #overview, #source/<id>, #chat/<id>, plus ?sheet=settings and what a card shows (see param.ts). Old #sources / #settings links still work. */
function parseHash(): { route: Route; sheet: Sheet | null } {
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  const [path, query = ""] = h.split("?");
  const [page, id] = path.split("/");
  const q = new URLSearchParams(query).get("sheet");
  let sheet = (q === "pair" ? "connect" : q) as Sheet | null;
  if (sheet && !SHEETS.includes(sheet)) sheet = null;
  if (SHEETS.includes(page as Sheet) || page === "pair") return { route: { view: "home" }, sheet: page === "pair" ? "connect" : (page as Sheet) };
  if (page === "chat") return { route: { view: "chat", id: /^[a-f0-9]+$/.test(id || "") ? id : null }, sheet };
  if (page === "source" && id) return { route: { view: "source", id }, sheet };
  if (page === "overview") return { route: { view: "overview" }, sheet };
  return { route: { view: "home" }, sheet };
}
function setSheet(s: Sheet | null) {
  const [path, query] = location.hash.replace(/^#\/?/, "").split("?");
  const base = SHEETS.includes(path as Sheet) ? "" : path;
  const q = new URLSearchParams(query);
  if (s) q.set("sheet", s);
  else q.delete("sheet");
  location.hash = `#${base}${q.size ? `?${q}` : ""}`;
}
/** Kept for the parts that still link by page name. */
export function go(r: { page: string; sheet?: string }) {
  if (r.page === "sources") location.hash = "#";
  else setSheet((r.sheet as Sheet) || (SHEETS.includes(r.page as Sheet) ? (r.page as Sheet) : null));
}
export const openConnect = () => setSheet("connect");

function useHash() {
  const [v, setV] = useState(parseHash);
  useEffect(() => {
    const f = () => setV(parseHash());
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return v;
}
function usePhone() {
  const q = "(max-width: 639px)";
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const mq = matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  return m;
}

/** The Full Circle window. Desktop: the apps panel (Overview, Chat, every app) beside the page or the chat. Phone: three tabs. */
export function LiveWindow({ native = false, className }: { native?: boolean; className?: string }) {
  const { route, sheet } = useHash();
  const phone = usePhone();
  const live = useLive<LiveState>("/api/state", ["sources", "items", "ais", "ai-connected", "settings", "devices"], 15_000);
  const st = live.data;
  useEffect(() => primeDevices(st?.devices), [st]);
  // The loading screen lives in index.html. It covers the window until there is something to show.
  const booted = !!st || !!live.error;
  useEffect(() => {
    if (booted) document.getElementById("boot")?.classList.add("done");
  }, [booted]);
  // A web AI signing in is worth a Mac notification, so one you didn't start doesn't go unseen.
  const signIn = st?.remote?.lastSignIn;
  const told = useRef(Date.now() - 60_000);
  useEffect(() => {
    if (!signIn || signIn.at <= told.current) return;
    told.current = signIn.at;
    window.ocNative?.notify?.(`${signIn.name} signed in`, `It can read ${signIn.sources} ${signIn.sources === 1 ? "source" : "sources"} on this Mac. Not you? Disconnect it in Settings.`);
  }, [signIn]);
  const missing = useMissingPerms(st);
  const [setup, setSetup] = useState(() => !onboarded());
  const inChat = route.view === "chat";
  // People who already use Full Circle skip the first-run steps.
  const showSetup = !!st && setup && readable(st).length === 0 && !inChat;

  const layout = useLayout();
  const [editing, setEditing] = useState(false);
  // A phone's home is the apps list, so its overview is the #overview page.
  const onOverview = !!st && !showSetup && (route.view === "overview" || (route.view === "home" && !phone));
  const widgets = editing && onOverview && <WidgetsPanel layout={layout} onClose={() => setEditing(false)} className={phone ? "fixed inset-x-0 bottom-0 z-40 max-h-[62%] rounded-t-3xl pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_40px_rgb(0_0_0/0.18)]" : "mb-2.5 me-2.5 w-[300px] shrink-0 rounded-2xl max-[1000px]:absolute max-[1000px]:inset-y-0 max-[1000px]:end-0 max-[1000px]:z-20 max-[1000px]:shadow-xl"} />;

  const sourceId = route.view === "source" ? route.id : null;
  const page = !st ? null : route.view === "source" ? <SourcePage st={st} id={route.id} /> : <OverviewPage st={st} layout={layout} />;
  const gear = (
    <button type="button" className={ICON_BTN} aria-label="Settings" title="Settings" onClick={() => setSheet("settings")}>
      <RiSettings4Line className="size-[18px]" />
      {missing > 0 && <span className="pointer-events-none absolute end-1.5 top-1.5 size-1.5 rounded-full bg-status-orange-text" aria-hidden />}
    </button>
  );
  const newChat = (
    <button type="button" className={ICON_BTN} aria-label="New chat" title="New chat" onClick={() => openChat(null)}>
      <RiEditLine className="size-[18px]" />
    </button>
  );

  return (
    <div className={cx("relative flex h-[760px] w-[1180px] flex-col overflow-clip rounded-3xl bg-background-full shadow-xs ring-1 ring-border-button-default", className)}>
      {phone ? (
        <header className="flex shrink-0 flex-col pt-[calc(env(safe-area-inset-top)+10px)]">
          <div className="grid grid-cols-[44px_1fr_44px] items-center px-2.5 pb-2">
            {!inChat && route.view !== "home" && !sheet ? (
              <button type="button" className={cx(ICON_BTN, "size-[38px] rounded-full text-text-primary")} aria-label="All sources" onClick={() => (location.hash = "#")}>
                <RiArrowLeftSLine className="size-6" />
              </button>
            ) : (
              <span />
            )}
            {st && !showSetup ? (
              <div role="tablist" className="flex justify-self-center rounded-[11px] bg-segmented-control-background p-[3px]">
                {(
                  [
                    ["Sources", !inChat && !sheet, () => (location.hash = "#"), false],
                    ["Chat", inChat && !sheet, () => openChat(null), false],
                    ["Settings", !!sheet, () => setSheet("settings"), false],
                  ] as const
                ).map(([label, on, fn, dot]) => (
                  <button
                    key={label}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={fn}
                    className={cx("relative cursor-pointer rounded-lg px-3.5 py-1.5 text-body-medium outline-none transition-colors", on ? "bg-segmented-control-selected-background text-text-primary shadow-xs" : "text-text-secondary")}
                  >
                    {label}
                    {dot && <span className="absolute end-1.5 top-1.5 size-[5px] rounded-full bg-status-orange-text" aria-label="Needs you" />}
                  </button>
                ))}
              </div>
            ) : (
              <Lockup size={20} className="justify-self-center" />
            )}
            {onOverview && !sheet ? (
              <button type="button" className={cx(ICON_BTN, "size-[38px] rounded-full")} aria-label="Widgets" aria-expanded={editing} onClick={() => setEditing(!editing)}>
                <RiLayoutMasonryLine className="size-5" />
              </button>
            ) : (
              <span />
            )}
          </div>
          {inChat && st && (
            <div className="flex items-center justify-center gap-1 px-4 pb-1.5">
              <ChatsMenu st={st} />
              {route.id && newChat}
            </div>
          )}
        </header>
      ) : (
        <header className={cx("flex h-13 shrink-0 items-center gap-1 pe-3", native ? "ps-20" : "ps-4")}>
          <button type="button" onClick={() => openSource(null)} className="cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring" aria-label="Full Circle home">
            <Lockup size={22} />
          </button>
          {inChat && st && !showSetup && (
            <div className={cx("flex items-center gap-1", native ? "ms-[57px]" : "ms-[113px]")}>
              <ChatsMenu st={st} />
              {route.id && newChat}
            </div>
          )}
          {st && !showSetup && (
            <div className="ms-auto flex items-center gap-1.5">
              {onOverview && (
                <button type="button" aria-expanded={editing} onClick={() => setEditing(!editing)} className={cx(ICON_BTN, "w-auto gap-1.5 px-2.5 text-body-2-medium", editing && "bg-background-secondary-default text-text-primary")}>
                  <RiLayoutMasonryLine className="size-[18px]" aria-hidden />
                  Widgets
                </button>
              )}
              {gear}
            </div>
          )}
        </header>
      )}

      <main className="relative flex min-h-0 flex-1">
        {!st && live.error && <Offline error={live.error} />}
        {st &&
          (showSetup ? (
            <div className="flex-1">
              <Onboarding st={st} onDone={() => setSetup(false)} />
            </div>
          ) : phone && inChat ? (
            <div className="min-w-0 flex-1">
              <ChatPane st={st} />
            </div>
          ) : phone ? (
            <div className="min-w-0 flex-1 overflow-y-auto">{route.view === "home" ? <div className="px-3 pb-6"><AskRow className="pt-1 pb-3" /><AppsList st={st} current={null} phone /></div> : page}{widgets}</div>
          ) : (
            <>
              <aside className="mb-2.5 ms-2.5 w-[244px] shrink-0 overflow-y-auto rounded-2xl bg-background-secondary-default p-2 [scrollbar-width:none]">
                <AppsList st={st} current={inChat ? "chat" : sourceId} />
              </aside>
              {inChat ? (
                <div className="min-w-0 flex-1">
                  <ChatPane st={st} />
                </div>
              ) : (
                <div className="min-w-0 flex-1 overflow-y-auto">{page}</div>
              )}
              {widgets}
            </>
          ))}
      </main>

      {st && (
        <>
          <SettingsSheet st={st} isOpen={sheet === "settings"} onClose={() => setSheet(null)} reload={live.reload} />
          <ConnectSheet st={st} isOpen={sheet === "connect"} onClose={() => setSheet("settings")} />
        </>
      )}
    </div>
  );
}

function Offline({ error }: { error: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8 text-center">
      <p className="text-title-2-medium text-text-primary">Full Circle isn't running</p>
      <p className="max-w-md text-body-regular text-text-secondary">The window couldn't reach the part of the app that keeps your memory. Quit and reopen Full Circle.</p>
      <p className="font-mono text-caption-1-regular text-text-tertiary">{error}</p>
      <Button size="small" variant="secondary" onClick={() => location.reload()}>
        Try again
      </Button>
    </div>
  );
}
