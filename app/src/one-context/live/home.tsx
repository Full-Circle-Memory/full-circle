import { useState } from "react";
import { RiAddLine, RiApps2Line, RiArrowRightSLine, RiLockLine, RiMessage3Line } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Switch } from "@/components/base/switch/switch";
import { SpinnerGlyph } from "@/components/base/spinner/spinner";
import { cx } from "@/utils/cx";
import { ago, bytes, unitLabel, useLive, when, whenDay, type ItemPreview, type LiveSource, type LiveState } from "./api";
import { GrantAccess, isChecking, SourceIcon } from "./common";
import { askNew, openChat } from "./chat";
import { setSource, SourceSetup, type PickedFolder, type Suggested } from "./setup";
import { byType } from "./dataTypes";

/* ------------------------------------------------------------------ routes */

export const openSource = (id: string | null) => (location.hash = id ? `#source/${id}` : "#overview");

function Dot({ s }: { s: LiveSource }) {
  const warn = s.enabled && (s.state === "needs_permission" || s.state === "needs_setup");
  const on = s.enabled && !warn && s.state !== "not_found";
  return (
    <span
      className={cx("size-[7px] shrink-0 rounded-full", warn ? "bg-status-orange-text/80" : on ? "bg-state-success-base" : "bg-background-quaternary-default")}
      title={warn ? "Needs you" : on ? "On" : "Off"}
    />
  );
}

/* ----------------------------------------------------------------- sidebar */

/** The apps panel: Overview, then every app on this Mac with a status dot. */
export function AppsList({ st, current, phone }: { st: LiveState; current: string | null; phone?: boolean }) {
  const here = st.sources.filter((s) => s.state !== "not_found");
  const gone = st.sources.filter((s) => s.state === "not_found");
  const [showGone, setShowGone] = useState(false);
  const row = (active: boolean, off = false) =>
    cx(
      "flex w-full cursor-pointer items-center gap-2.5 rounded-[9px] text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-border-focus-ring",
      phone ? "px-2.5 py-2.5 text-headline-regular" : "px-2.5 py-[5px] text-body-2-regular",
      active && !phone ? "bg-background-full shadow-xs" : "hover:bg-background-secondary-hover",
      off && "text-text-secondary",
    );
  const chev = phone && <RiArrowRightSLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />;
  return (
    <nav aria-label="Your apps" className="flex flex-col">
      <button type="button" className={cx(row(!current), "font-medium")} aria-current={!current} onClick={() => openSource(null)}>
        <RiApps2Line className={cx("shrink-0 text-foreground-icon-secondary", phone ? "size-[30px] p-1" : "size-5")} aria-hidden />
        <span className="min-w-0 flex-1 truncate">Overview</span>
        {chev}
      </button>
      {!phone && (
        <button type="button" className={cx(row(current === "chat"), "font-medium")} aria-current={current === "chat"} onClick={() => openChat(null)}>
          <RiMessage3Line className="size-5 shrink-0 text-foreground-icon-secondary" aria-hidden />
          <span className="min-w-0 flex-1 truncate">Chat</span>
        </button>
      )}
      {byType(here).map((t) => (
        <div key={t.id} className="flex flex-col">
          <p className={cx("px-2.5 pb-1 text-text-tertiary", phone ? "pt-4 text-caption-1-medium" : "pt-3 text-[11px] leading-4 font-medium")}>{t.name}</p>
          {t.sources.map((s) => (
            <button key={s.id} type="button" className={row(current === s.id, !s.enabled)} aria-current={current === s.id} onClick={() => openSource(s.id)}>
              <SourceIcon source={s} size={phone ? 30 : 20} dim={!s.enabled} />
              <span className="min-w-0 flex-1 truncate">{s.name}</span>
              <Dot s={s} />
              {chev}
            </button>
          ))}
        </div>
      ))}
      {gone.length > 0 && (
        <section aria-label="Connect more" className={cx("mt-3 flex flex-col rounded-[12px] bg-background-full/60", phone ? "p-1.5" : "p-1")}>
          <div className="flex items-start gap-2 px-2 pt-2 pb-1.5">
            <span className="mt-px flex size-[18px] shrink-0 items-center justify-center rounded-full bg-accent-100 text-accent-700">
              <RiAddLine className="size-3.5" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className={cx("font-medium text-text-primary", phone ? "text-body-medium" : "text-body-2-medium")}>Connect more</p>
              <p className="text-caption-1-regular text-text-secondary">Every app you add fills in more of your life, so your AIs need less explaining.</p>
            </div>
          </div>
          {(showGone ? gone : gone.slice(0, 4)).map((s) => (
            <button key={s.id} type="button" className={cx(row(current === s.id), "group text-text-secondary")} onClick={() => openSource(s.id)} aria-label={`Add ${s.name}`}>
              <SourceIcon source={s} size={phone ? 30 : 20} dim />
              <span className="min-w-0 flex-1 truncate">{s.name}</span>
              <RiAddLine className="size-4 shrink-0 text-foreground-icon-tertiary transition-colors group-hover:text-accent-600" aria-hidden />
            </button>
          ))}
          {gone.length > 4 && (
            <button
              type="button"
              onClick={() => setShowGone(!showGone)}
              aria-expanded={showGone}
              className="flex cursor-pointer items-center gap-1 px-2.5 pt-1 pb-1.5 text-caption-1-medium text-text-tertiary outline-none hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              {showGone ? "Show fewer" : `Show all ${gone.length}`}
              <RiArrowRightSLine className={cx("size-3 transition-transform", showGone && "-rotate-90", !showGone && "rotate-90")} aria-hidden />
            </button>
          )}
        </section>
      )}
    </nav>
  );
}

/* ---------------------------------------------------------------- one app */

const STAMP = /^\d{1,2}:\d{2}\s?[AP]M\s+[^:\n]{1,40}:\s*/;
/** One readable line from a preview: no repeated title, and for chats the latest message without its time and sender. */
function previewLine(r: ItemPreview) {
  const lines = (r.snippet || "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && l !== r.title);
  const chat = lines.some((l) => STAMP.test(l));
  const line = chat ? lines.at(-1) || "" : lines[0] || "";
  return line.replace(STAMP, "").replace(/\s+/g, " ");
}

/** Two plain questions to try, picked by what kind of app it is. */
function asksFor(s: LiveSource) {
  const n = s.name;
  switch (s.kind) {
    case "Messages":
      return [`What did I promise people in ${n} this week?`, `Who have I talked to most in ${n} lately?`];
    case "Chats":
      return [`What needs an answer from me in ${n}?`, `What happened in ${n} this week?`];
    case "Email":
      return ["Which emails still need a reply?", "What came in this week that matters?"];
    case "Money":
      return ["Where did my money go this month?", "Which subscriptions could I drop?"];
    case "Health":
      return ["How did I sleep this week?", "Am I moving more or less than last month?"];
    case "Calendar":
      return ["What is coming up this week?", "What did I do last weekend?"];
    case "Coding":
    case "Code":
      return [`What did I work on in ${n} this week?`, "What did I ship lately?"];
    case "Notes":
      return [`What have I been writing about in ${n}?`];
    case "Tasks":
      return ["What am I behind on?"];
    case "Location":
      return ["Where was I last month?", "What time is it at home right now?"];
    case "Browsing":
      return [`What was I reading about in ${n} this week?`];
    default:
      return [`What is new in ${n} this week?`];
  }
}

function status(s: LiveSource, checking: boolean) {
  if (s.state === "needs_permission") return { text: "Needs your OK", warn: true };
  if (s.state === "needs_setup") return { text: s.detail || "Needs setup", warn: s.enabled };
  if (!s.enabled) return { text: s.count ? `${unitLabel(s)} kept, not reading` : "Not reading", warn: false };
  if (!s.count) return { text: s.syncing || checking ? "Reading for the first time" : "Nothing yet", warn: false };
  return { text: `${unitLabel(s)}${s.lastSyncAt ? `, read ${ago(s.lastSyncAt).toLowerCase()}` : ""}`, warn: false };
}

export function SourcePage({ st, id }: { st: LiveState; id: string }) {
  const s = st.sources.find((x) => x.id === id);
  const { data } = useLive<{ recent: ItemPreview[]; folders?: PickedFolder[]; suggest?: Suggested[] }>(s ? `/api/sources/${id}?n=5` : null, ["sources", "items"], 60_000);
  if (!s) return <p className="p-10 text-body-regular text-text-secondary">That app isn't on this Mac.</p>;
  if (s.state === "not_found") return <AddSource s={s} />;
  const st0 = status(s, isChecking(st, s));
  const recent = (data?.recent || []).filter((r) => r.title || r.snippet);
  return (
    <div className="mx-auto flex w-full max-w-[600px] flex-col px-7 pt-10 pb-16 max-sm:px-[18px] max-sm:pt-3">
      <div className="mb-3 flex items-center gap-3.5">
        <SourceIcon source={s} size={48} dim={!s.enabled} />
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-1.5 text-[22px] leading-7 font-semibold tracking-tight">
            {s.name}
            {s.sensitive && <RiLockLine className="size-3.5 text-text-tertiary" aria-label="Private" />}
          </h1>
          <p className={cx("mt-0.5 flex items-center gap-1.5 text-body-2-regular whitespace-nowrap tabular-nums", st0.warn ? "text-status-orange-text" : "text-text-secondary")}>
            {s.syncing && <SpinnerGlyph size="xs" />}
            {st0.text}
            {s.bytes ? <span className="text-text-tertiary max-sm:hidden">· {bytes(s.bytes)}</span> : null}
          </p>
        </div>
        <Switch aria-label={`Read ${s.name}`} isSelected={s.enabled} onChange={(v) => setSource(s, v)} />
      </div>
      {s.reads.length > 0 && (
        <p className="mb-8 text-body-regular text-text-secondary">
          {s.reads.join(". ").replace(/\.\./g, ".")}.{s.private && ` Private: it stays out of Memory and suggestions. ${s.enabled ? "AIs you connect can ask about it while it's on." : "Turn it on to let AIs you connect ask about it."}`}
        </p>
      )}

      {s.enabled && s.state === "needs_permission" && (
        <div className="mb-7">
          <GrantAccess compact />
        </div>
      )}
      {(s.enabled || !!s.token || s.setup === "slack" || s.setup === "health") && <SourceSetup key={s.id} s={s} folders={data?.folders} suggest={data?.suggest} />}

      {recent.length > 0 && (
        <section className="mb-7">
          <p className="px-0.5 pb-2 text-caption-1-medium text-text-tertiary">Lately kept</p>
          <div className="flex flex-col gap-0.5 overflow-hidden rounded-[14px]">
            {recent.map((r) => (
              <div key={r.id} className="flex min-h-12 items-center gap-3 bg-background-secondary-default px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-2-medium text-text-primary">{r.title || r.people || s.name}</p>
                  {previewLine(r) && <p className="truncate text-caption-1-regular text-text-secondary">{previewLine(r)}</p>}
                </div>
                <span className="shrink-0 text-caption-1-regular text-text-tertiary">{typeof r.meta.day === "string" ? whenDay(r.meta.day, st.zone) : when(r.ts, r.zone, st.zone)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {s.enabled && s.count > 0 && (
        <section>
          <p className="px-0.5 pb-2 text-caption-1-medium text-text-tertiary">Ask about this</p>
          <div className="flex flex-wrap gap-2">
            {asksFor(s).map((q) => (
              <button key={q} type="button" onClick={() => askNew(q)} className="cursor-pointer rounded-full bg-accent-50 px-3.5 py-[7px] text-body-2-regular text-accent-700 outline-none transition-colors hover:bg-accent-100 focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                {q}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** An app that isn't on this Mac yet: what it would add, and how to get it in. */
function AddSource({ s }: { s: LiveSource }) {
  return (
    <div className="mx-auto flex w-full max-w-[600px] flex-col px-7 pt-10 pb-16 max-sm:px-[18px] max-sm:pt-3">
      <div className="mb-3 flex items-center gap-3.5">
        <SourceIcon source={s} size={48} />
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] leading-7 font-semibold tracking-tight">Add {s.name}</h1>
          <p className="mt-0.5 text-body-2-regular text-text-secondary">Not on this Mac yet</p>
        </div>
      </div>
      {s.reads.length > 0 && <p className="mb-6 text-body-regular text-text-secondary">Once it's here, your AIs get: {s.reads.join(". ").replace(/\.\./g, ".").toLowerCase()}.</p>}
      <div className="flex flex-col gap-2 rounded-[16px] bg-background-secondary-default p-4">
        <p className="text-body-2-medium text-text-primary">Two ways in</p>
        <p className="text-body-2-regular text-text-secondary">{s.id === "spark" ? "Install Spark for Mac and its command line tool. Full Circle then reads it on its own." : `Use ${s.name} on this Mac and Full Circle starts reading it on its own, no setup.`}</p>
        <p className="text-body-2-regular text-text-secondary">Or pair the Mac that already has it. Both Macs then share one memory.</p>
        <div className="pt-1">
          <Button size="small" variant="secondary" onClick={() => (location.hash = "#overview?sheet=settings")}>
            Pair a Mac
          </Button>
        </div>
      </div>
    </div>
  );
}
