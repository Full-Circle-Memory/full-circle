import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button as AriaButton, Menu, MenuItem, MenuSection, MenuTrigger, Popover, Separator, Header } from "react-aria-components";
import { RiAddLine, RiArrowDownSLine, RiArrowUpLine, RiCheckLine, RiDeleteBinLine, RiExternalLinkLine, RiStopFill } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { SpinnerGlyph } from "@/components/base/spinner/spinner";
import { MENU_ITEM, MENU_ITEM_INTERACTIVE, MENU_POPOVER_SURFACE } from "@/components/base/dropdown/menu-styles";
import { useScrollFade, ScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import { ago, api, dayKey, useEvents, useLive, type Chat, type ChatEvent, type ChatMessage, type Cli, type CliId, type LiveState } from "./api";
import { AiIcon, SourceIcon } from "./common";

/* ----------------------------------------------------------------- state */

/** Which chat is open lives in the hash (#chat/<id>), so a reload keeps it. */
function chatFromHash() {
  const m = location.hash.match(/^#chat\/([a-f0-9]+)/);
  return m ? m[1] : null;
}
export function openChat(id: string | null) {
  location.hash = id ? `#chat/${id}` : "#chat";
}
/** Start a chat with a question from anywhere (an app page, the overview), using the AI picked last. */
export async function askNew(text: string) {
  const { preferred } = await api<{ preferred: CliId | null }>("/api/chat/clis");
  const r = await api<{ chat: Chat }>("/api/chats", { body: { text, cli: preferred || undefined } });
  openChat(r.chat.id);
}
const CLI_NAME: Record<string, string> = { claude: "Claude", codex: "Codex" };
/** Tiny label over an answer: which AI wrote it. */
function By({ cli }: { cli: string | null | undefined }) {
  if (!cli) return null;
  return (
    <p className="flex items-center gap-1.5 text-caption-1-regular text-text-tertiary">
      <AiIcon ai={cli} size={14} />
      {CLI_NAME[cli] || cli}
    </p>
  );
}
export function useChatId() {
  const [id, setId] = useState(chatFromHash);
  useEffect(() => {
    const f = () => setId(chatFromHash());
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return id;
}

export function useClis() {
  const { data, reload } = useLive<{ clis: Cli[]; preferred: CliId | null }>("/api/chat/clis", [], 60_000);
  const found = (data?.clis || []).filter((c) => c.found);
  return { all: data?.clis || [], found, preferred: data?.preferred, loaded: !!data, reload };
}

/** The live, not-yet-saved answer for the chat that is open. */
interface Pending {
  text: string;
  reading: string[];
  tool: string | null;
}

/* ------------------------------------------------------------------ home */

/** Chat is the whole app: an empty home with a big composer, or one conversation. */
export function ChatPane({ st }: { st: LiveState }) {
  const chatId = useChatId();
  const clis = useClis();
  const [cli, setCli] = useState<CliId | null>(null);
  const chosen = clis.found.find((c) => c.id === cli) || clis.found.find((c) => c.id === clis.preferred) || clis.found[0];
  const { data, setData, reload } = useLive<{ chat: Chat; messages: ChatMessage[] }>(chatId ? `/api/chats/${chatId}` : null, ["chats"], 0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [sentText, setSentText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const fade = useScrollFade();
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  const chat = data && data.chat.id === chatId ? data : null;
  const messages = chat?.messages || [];
  const busy = !!pending || !!chat?.chat.running;

  useEffect(() => {
    setPending(null);
    setSentText(null);
    setErr(null);
    pinned.current = true;
    if (!chatId) setData(null);
  }, [chatId]); // eslint-disable-line

  useEvents((e) => {
    if (e.type !== "chat") return;
    const d = e.data as unknown as ChatEvent;
    if (d.chat !== chatId) return;
    if (d.type === "start") setPending({ text: "", reading: [], tool: null });
    else if (d.type === "reset") setPending((p) => ({ ...(p || { reading: [], tool: null }), text: "" }));
    else if (d.type === "delta") setPending((p) => ({ ...(p || { reading: [], tool: null }), text: (p?.text || "") + (d.text || "") }));
    else if (d.type === "reading") setPending((p) => ({ ...(p || { text: "" }), reading: d.sources || p?.reading || [], tool: d.tool || null }));
    else if (d.type === "done") {
      reload().then(() => {
        setPending(null);
        setSentText(null);
      });
    }
  });

  // Follow the answer as it streams, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, pending?.text, sentText]);

  const send = async (text: string) => {
    if (!chosen) return;
    setErr(null);
    pinned.current = true;
    try {
      if (!chatId) {
        setSentText(text);
        setPending({ text: "", reading: [], tool: null });
        const r = await api<{ chat: Chat }>("/api/chats", { body: { text, cli: chosen.id } });
        openChat(r.chat.id);
        // The hash change resets local state; put the in-flight turn back.
        setTimeout(() => {
          setSentText(text);
          setPending((p) => p || { text: "", reading: [], tool: null });
        }, 0);
      } else {
        setSentText(text);
        setPending({ text: "", reading: [], tool: null });
        await api(`/api/chats/${chatId}/send`, { body: { text, cli: chosen.id } });
      }
    } catch (e) {
      setPending(null);
      setSentText(null);
      setErr((e as Error).message);
    }
  };
  const stop = () => chatId && api(`/api/chats/${chatId}/stop`, { body: {} });

  if (clis.loaded && !clis.found.length) return <NoCli clis={clis.all} recheck={() => api("/api/chat/clis?fresh=1").then(clis.reload)} />;

  const empty = !chatId;
  const picker = chosen && <CliPicker clis={clis.found} value={chosen.id} onChange={setCli} />;

  if (empty)
    return (
      <div className="flex h-full flex-col items-center justify-center px-8 pb-16">
        <div className="flex w-full max-w-[680px] flex-col gap-8">
          <div className="flex flex-col items-center gap-2 text-center">
            <h1 className="text-title-1-medium text-text-primary">What do you want to know?</h1>
            <p className="text-body-regular text-text-secondary">Ask about your week, your people or your work. Answers come from your memory on this Mac.</p>
          </div>
          <Composer big onSend={send} busy={busy} disabled={!chosen} picker={picker} autoFocus />
          {err && <p className="text-center text-body-2-regular text-text-error-primary">{err}</p>}
          <Starters onPick={send} disabled={!chosen || busy} />
        </div>
      </div>
    );

  return (
    <div className="flex h-full flex-col">
      <div className="relative min-h-0 flex-1">
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-full" className="top-0" />
        <div
          ref={scroller}
          className="h-full overflow-y-auto px-8"
          onScroll={(e) => {
            fade.onScroll(e);
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div className="mx-auto flex w-full max-w-[680px] flex-col gap-8 pt-8 pb-10">
            {messages.map((m) => (m.role === "user" ? <UserBubble key={m.id} text={m.text} /> : <Answer key={m.id} st={st} text={m.text} sources={m.sources} error={m.error} cli={m.cli} />))}
            {sentText && pending && !(messages.at(-1)?.role === "user" && messages.at(-1)?.text === sentText) && <UserBubble text={sentText} />}
            {pending && <Answer st={st} text={pending.text} sources={pending.reading} streaming tool={pending.tool} cli={chosen?.id} />}
            {!pending && chat?.chat.running && <Answer st={st} text="" sources={[]} streaming cli={chat.chat.cli} />}
          </div>
        </div>
      </div>
      <div className="px-8 pb-6">
        <div className="mx-auto flex w-full max-w-[680px] flex-col gap-2">
          {err && <p className="text-body-2-regular text-text-error-primary">{err}</p>}
          <Composer onSend={send} busy={busy} onStop={stop} disabled={!chosen} picker={picker} autoFocus />
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- composer */

/** Start a new chat from outside Chat (the overview): same composer and AI pill, one soft row. */
export function AskRow({ className }: { className?: string }) {
  const clis = useClis();
  const [cli, setCli] = useState<CliId | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const chosen = clis.found.find((c) => c.id === cli) || clis.found.find((c) => c.id === clis.preferred) || clis.found[0];
  if (clis.loaded && !clis.found.length) return null;
  const send = async (text: string) => {
    if (!chosen) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ chat: Chat }>("/api/chats", { body: { text, cli: chosen.id } });
      openChat(r.chat.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <Composer row onSend={send} busy={busy} disabled={!chosen} picker={chosen && <CliPicker clis={clis.found} value={chosen.id} onChange={setCli} />} placeholder="Ask about your life" />
      {err && <p className="px-4 text-body-2-regular text-text-error-primary">{err}</p>}
    </div>
  );
}

function Composer({ onSend, onStop, busy, disabled, picker, big, row, autoFocus, placeholder }: { onSend: (t: string) => void; onStop?: () => void; busy: boolean; disabled?: boolean; picker?: ReactNode; big?: boolean; row?: boolean; autoFocus?: boolean; placeholder?: string }) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    // Empty: one line, so a long placeholder never grows the box.
    if (text || !row) el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text, row]);
  const submit = () => {
    const t = text.trim();
    if (!t || busy || disabled) return;
    onSend(t);
    setText("");
  };
  const send =
    busy && onStop ? (
      <Button size="small" variant="secondary" iconOnly leadingIcon={RiStopFill} aria-label="Stop" onClick={onStop} />
    ) : (
      <Button size="small" iconOnly leadingIcon={RiArrowUpLine} aria-label="Send" onClick={submit} disabled={!text.trim() || busy || disabled} className="rounded-full" />
    );
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };
  // The overview's version: one soft row, no border, the AI pill beside the send button.
  if (row)
    return (
      <div className="flex items-center gap-1 rounded-[20px] bg-background-secondary-default py-1.5 ps-4 pe-1.5 transition-colors max-sm:gap-0.5 max-sm:ps-3 max-sm:pe-1 focus-within:bg-background-secondary-hover">
        <textarea
          ref={ref}
          value={text}
          autoFocus={autoFocus}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={keys}
          rows={1}
          placeholder={placeholder}
          aria-label="Message"
          className={cx("min-w-0 flex-1 resize-none overflow-hidden bg-transparent py-1.5 text-body-regular text-text-primary outline-none placeholder:text-text-placeholder placeholder:text-ellipsis", !text && "whitespace-nowrap")}
        />
        {picker}
        {send}
      </div>
    );
  return (
    <div className={cx("flex flex-col gap-2 rounded-3xl border border-border-button-default bg-background-primary-default shadow-xs transition-colors focus-within:border-border-button-hover", big ? "p-4" : "p-3")}>
      <textarea
        ref={ref}
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={keys}
        rows={big ? 2 : 1}
        placeholder={placeholder || (big ? "Ask anything about your life and work" : "Ask a follow-up")}
        aria-label="Message"
        className={cx("w-full resize-none bg-transparent px-1 text-text-primary outline-none placeholder:text-text-placeholder", big ? "min-h-14 text-headline-regular" : "text-body-regular")}
      />
      <div className="flex items-center justify-between gap-2">
        <div>{picker}</div>
        {send}
      </div>
    </div>
  );
}

function Starters({ onPick, disabled }: { onPick: (t: string) => void; disabled?: boolean }) {
  const { data } = useLive<{ prompts: string[] }>("/api/chat/starters", ["sources"], 0);
  if (!data?.prompts.length) return <div className="h-28" />;
  return (
    <div className="flex flex-col gap-1">
      {data.prompts.map((p) => (
        <button
          key={p}
          type="button"
          disabled={disabled}
          onClick={() => onPick(p)}
          className="flex cursor-pointer items-center rounded-2xl px-5 py-3 text-start text-body-regular text-text-secondary outline-none transition-colors hover:bg-background-secondary-default hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring disabled:cursor-default disabled:opacity-60"
        >
          {p}
        </button>
      ))}
    </div>
  );
}

/* -------------------------------------------------------------- messages */

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[80%] rounded-3xl bg-background-secondary-default px-4 py-2.5 text-body-regular whitespace-pre-wrap text-text-primary">{text}</p>
    </div>
  );
}

const TOOL_WORDS: Record<string, string> = {
  search: "Searching your memory",
  timeline: "Reading your day",
  people: "Looking up a person",
  recent: "Reading the latest",
  get: "Opening an item",
  sessions: "Reading your work sessions",
  session: "Reading a work session",
  list_sources: "Checking your sources",
};

function Answer({ st, text, sources, error, streaming, tool, cli }: { st: LiveState; text: string; sources: string[]; error?: string | null; streaming?: boolean; tool?: string | null; cli?: string | null }) {
  const list = sources.map((id) => st.sources.find((s) => s.id === id)).filter(Boolean) as LiveState["sources"];
  return (
    <div className="flex flex-col gap-3">
      <By cli={cli} />
      {error ? (
        <p className="rounded-2xl bg-status-orange-background/35 px-4 py-3 text-body-regular text-text-primary ring-1 ring-status-orange-background ring-inset">{error}</p>
      ) : text ? (
        <Prose text={text} />
      ) : streaming ? (
        <p className="flex items-center gap-2 text-body-regular text-text-tertiary">
          <SpinnerGlyph size="xs" /> {(tool && TOOL_WORDS[tool]) || "Thinking"}
        </p>
      ) : null}
      {list.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Sources it read">
          {list.slice(0, 6).map((s) => (
            <span key={s.id} className="flex h-7 items-center gap-1.5 rounded-full bg-background-secondary-default ps-1.5 pe-2.5 text-caption-1-medium text-text-secondary">
              <SourceIcon source={s} size={16} />
              {s.name}
            </span>
          ))}
          {list.length > 6 && (
            <span className="flex h-7 items-center rounded-full bg-background-secondary-default px-2.5 text-caption-1-medium text-text-tertiary" title={list.slice(6).map((s) => s.name).join(", ")}>
              +{list.length - 6} more
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const NEST = "\u0001";
/** Just enough Markdown for chat answers: paragraphs, lists, bold, headings. No HTML is ever injected. */
function Prose({ text }: { text: string }) {
  const blocks: { kind: "p" | "ul" | "ol" | "h"; lines: string[] }[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    // A nested bullet keeps a marker so it renders one level in.
    const m = line.match(/^(\s*)[-*•]\s+(.*)/);
    const li = m && [m[0], m[1].length >= 2 ? NEST + m[2] : m[2]];
    const ol = line.match(/^\s*\d+[.)]\s+(.*)/);
    const h = line.match(/^#{1,4}\s+(.*)/);
    const last = blocks.at(-1);
    if (!line.trim()) blocks.push({ kind: "p", lines: [] });
    else if (h) blocks.push({ kind: "h", lines: [h[1]] });
    else if (li) last?.kind === "ul" ? last.lines.push(li[1]) : blocks.push({ kind: "ul", lines: [li[1]] });
    else if (ol) last?.kind === "ol" ? last.lines.push(ol[1]) : blocks.push({ kind: "ol", lines: [ol[1]] });
    else if (/^\|?\s*:?-{2,}/.test(line)) continue; // table rules
    else last?.kind === "p" ? last.lines.push(line.replace(/^\||\|$/g, "").replace(/\s*\|\s*/g, " · ")) : blocks.push({ kind: "p", lines: [line.replace(/^\||\|$/g, "").replace(/\s*\|\s*/g, " · ")] });
  }
  return (
    <div className="flex flex-col gap-3 text-body-regular text-text-primary">
      {blocks
        .filter((b) => b.lines.length)
        .map((b, i) =>
          b.kind === "h" ? (
            <p key={i} className="text-body-semibold">
              <Inline text={b.lines[0]} />
            </p>
          ) : b.kind === "p" ? (
            <p key={i} className="whitespace-pre-wrap">
              {b.lines.map((l, j) => (
                <Fragment key={j}>
                  {j > 0 && "\n"}
                  <Inline text={l} />
                </Fragment>
              ))}
            </p>
          ) : (
            <ul key={i} className={cx("flex flex-col gap-1.5 ps-5", b.kind === "ol" ? "list-decimal" : "list-disc")}>
              {b.lines.map((l, j) => (
                <li key={j} className={cx("ps-1 marker:text-text-tertiary", l.startsWith(NEST) && "ms-5 list-[circle]")}>
                  <Inline text={l.replace(NEST, "")} />
                </li>
              ))}
            </ul>
          ),
        )}
    </div>
  );
}
function Inline({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") ? (
          <strong key={i} className="font-semibold">
            {p.slice(2, -2)}
          </strong>
        ) : p.startsWith("`") && p.endsWith("`") ? (
          <span key={i}>{p.slice(1, -1)}</span>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

/* ----------------------------------------------------------------- menus */

const POPOVER = cx(MENU_POPOVER_SURFACE, "rounded-[14px] p-1");
const ITEM = cx(MENU_ITEM, MENU_ITEM_INTERACTIVE, "px-2 py-1.5 text-body-2-regular");

/** Claude or Codex: one quiet menu, only the ones on this Mac. */
function CliPicker({ clis, value, onChange }: { clis: Cli[]; value: CliId; onChange: (id: CliId) => void }) {
  const cur = clis.find((c) => c.id === value);
  if (clis.length < 2)
    return (
      <span className="flex items-center gap-1.5 px-2 text-caption-1-medium text-text-tertiary">
        <AiIcon ai={value} size={14} />
        {cur?.name}
      </span>
    );
  return (
    <MenuTrigger>
      <AriaButton aria-label="Choose your AI" className="flex h-8 cursor-pointer items-center gap-1.5 rounded-full ps-2 pe-2.5 text-caption-1-medium text-text-secondary outline-none transition-colors hover:bg-background-secondary-default hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring">
        <AiIcon ai={value} size={14} />
        {cur?.name}
        <RiArrowDownSLine className="size-4 text-foreground-icon-tertiary" aria-hidden />
      </AriaButton>
      <Popover placement="top start" offset={8} className={cx(POPOVER, "w-60")}>
        <Menu className="outline-none" onAction={(k) => onChange(k as CliId)}>
          {clis.map((c) => (
            <MenuItem key={c.id} id={c.id} textValue={c.name} className={ITEM}>
              <AiIcon ai={c.id} size={20} />
              <span className="flex flex-1 flex-col">
                <span className="text-text-primary">{c.name}</span>
                <span className="text-caption-1-regular text-text-tertiary">Uses your {c.name} login</span>
              </span>
              {c.id === value && <RiCheckLine className="size-4 text-foreground-icon-secondary" aria-hidden />}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** Past chats live in one menu, not a sidebar. */
export function ChatsMenu({ st }: { st: LiveState }) {
  const chatId = useChatId();
  const { data } = useLive<{ chats: Chat[] }>("/api/chats", ["chats"], 0);
  const chats = data?.chats || [];
  const today = chats.filter((c) => dayKey(c.updatedAt, st.zone) === dayKey(Date.now(), st.zone));
  const earlier = chats.filter((c) => !today.includes(c)).slice(0, 12 - Math.min(today.length, 12));
  const del = async () => {
    if (!chatId) return;
    await api(`/api/chats/${chatId}`, { method: "DELETE" });
    openChat(null);
  };
  return (
    <MenuTrigger>
      <AriaButton aria-label="Your chats" className="flex h-[30px] max-w-[340px] min-w-0 cursor-pointer items-center gap-1.5 rounded-lg ps-2.5 pe-2 text-body-2-medium text-text-primary outline-none transition-colors hover:bg-background-secondary-default focus-visible:ring-2 focus-visible:ring-border-focus-ring data-[pressed]:bg-background-secondary-default max-sm:max-w-full max-sm:text-headline-medium">
        <span className="truncate">{chats.find((c) => c.id === chatId)?.title || "New chat"}</span>
        <RiArrowDownSLine className="size-4 shrink-0 text-foreground-icon-tertiary" aria-hidden />
      </AriaButton>
      <Popover placement="bottom start" className={cx(POPOVER, "max-h-[480px] w-80")}>
        <Menu
          className="outline-none"
          onAction={(k) => {
            if (k === "new") openChat(null);
            else if (k === "delete") del();
            else openChat(String(k));
          }}
        >
          <MenuItem id="new" textValue="New chat" className={ITEM}>
            <RiAddLine className="size-4 text-foreground-icon-secondary" aria-hidden /> New chat
          </MenuItem>
          {[
            ["Today", today],
            ["Earlier", earlier],
          ].map(([label, list]) =>
            (list as Chat[]).length ? (
              <MenuSection key={label as string}>
                <Header className="px-2 pt-3 pb-1 text-caption-1-medium text-text-tertiary">{label as string}</Header>
                {(list as Chat[]).map((c) => (
                  <MenuItem key={c.id} id={c.id} textValue={c.title} className={cx(ITEM, c.id === chatId && "bg-dropdown-item-hover-background")}>
                    <span className="min-w-0 flex-1 truncate">{c.title}</span>
                    <span className="shrink-0 text-caption-1-regular text-text-tertiary">{ago(c.updatedAt)}</span>
                  </MenuItem>
                ))}
              </MenuSection>
            ) : null,
          )}
          {!chats.length && (
            <MenuItem id="none" isDisabled textValue="No chats yet" className={cx(MENU_ITEM, "px-2 py-1.5 text-body-2-regular text-text-tertiary")}>
              No chats yet
            </MenuItem>
          )}
          {chatId && (
            <>
              <Separator className="my-1 h-px bg-separator-border" />
              <MenuItem id="delete" textValue="Delete this chat" className={cx(ITEM, "text-text-error-primary")}>
                <RiDeleteBinLine className="size-4" aria-hidden /> Delete this chat
              </MenuItem>
            </>
          )}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/* ------------------------------------------------------------- no CLI */

/** Neither Claude nor Codex is on this Mac. One plain line and one button. */
function NoCli({ clis, recheck }: { clis: Cli[]; recheck: () => void }) {
  const claude = clis.find((c) => c.id === "claude");
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 pb-16">
      <div className="flex max-w-md flex-col items-center gap-5 text-center">
        <h1 className="text-title-2-medium text-text-primary">Chat needs Claude on this Mac</h1>
        <p className="text-body-regular text-text-secondary">Install Claude, sign in with your own account, then come back.</p>
        <div className="flex items-center gap-2">
          <Button trailingIcon={RiExternalLinkLine} onClick={() => window.open(claude?.install || "https://claude.com/product/claude-code", "_blank", "noopener")}>
            Get Claude
          </Button>
          <Button variant="ghost" onClick={recheck}>
            I installed it
          </Button>
        </div>
      </div>
    </div>
  );
}
