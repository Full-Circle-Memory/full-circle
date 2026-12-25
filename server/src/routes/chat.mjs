// Chat: the home screen. Each turn runs the user's own Claude or Codex CLI with Full Circle as
// its only tool. Chats stay in this Mac's SQLite. Replies stream to the UI over /api/events.
import crypto from "node:crypto";
import path from "node:path";
import { CLIS, detectClis, friendlyError, runTurn } from "../chat.mjs";
import { newMcpToken } from "../secrets.mjs";
import { hashToken } from "../security.mjs";
import { connector } from "../registry.mjs";
import { trackOf } from "../track.mjs";

/** The chat's own row in `ais`, so its reads go through the same gate and land in the same log. */
export const CHAT_AI = "chat-local";

/** Starter prompts, picked from the sources that actually hold something. */
const STARTERS = [
  { sources: ["imessage", "mail", "whatsapp", "bee"], text: "What did I promise people this week?" },
  { sources: ["spark", "slack"], text: "Who is waiting on a reply from me?" },
  { sources: ["calendar"], text: "What's coming up on my calendar?" },
  { sources: ["claudecode", "codex", "cursor", "git", "gemini", "aider", "opencode", "cline"], text: "What did I work on today?" },
  { sources: ["notes", "files", "obsidian", "voicememos"], text: "What have I been writing about lately?" },
  { sources: ["reminders"], text: "What's on my to-do list?" },
  { sources: ["safari", "chrome", "arc"], text: "What was I reading about this week?" },
  { sources: ["imessage", "whatsapp", "calls"], text: "Who have I been talking to most?" },
  { sources: ["lunchmoney"], text: "Where did my money go this month?" },
  { sources: ["health"], text: "How have I been sleeping?" },
];

export default function ({ on, store, port, dataDir, emit, httpError }) {
  const sandbox = path.join(dataDir, "chat-sandbox");
  // A fresh token every time the daemon starts. Only its hash is stored, the token stays in memory.
  const token = newMcpToken();
  // Upserted before every turn too, so a full wipe can't leave the chat without its row.
  const ensureAi = () =>
    store
      .prep("INSERT INTO ais(id, name, client, token, created_at) VALUES(?, 'Chat', 'chat', ?, ?) ON CONFLICT(id) DO UPDATE SET token = excluded.token")
      .run(CHAT_AI, hashToken(token), Date.now());
  ensureAi();

  const running = new Map(); // chat id → { stop }
  let clis = null;
  let clisAt = 0;
  const found = (fresh = false) => {
    if (fresh || !clis || Date.now() - clisAt > 30_000) {
      clis = detectClis();
      clisAt = Date.now();
    }
    return clis;
  };

  const chatRow = (id) => store.prep("SELECT * FROM chats WHERE id = ?").get(id);
  const chatView = (c) => ({ id: c.id, title: c.title, cli: c.cli, createdAt: c.created_at, updatedAt: c.updated_at, running: running.has(c.id) });
  const msgView = (m) => ({ id: m.id, role: m.role, text: m.text, sources: m.sources ? JSON.parse(m.sources) : [], error: m.error, cli: m.cli || null, ts: m.ts });

  on("GET", "/api/chat/clis", (p, q) => {
    const list = found(q.get("fresh") === "1");
    return { clis: list.map(({ id, name, found, install }) => ({ id, name, found, install })), preferred: store.getSetting("chat_cli", null) };
  });

  on("GET", "/api/chat/starters", () => {
    const counts = store.sourceCounts();
    const has = (id) => store.source(id).enabled === 1 && (counts[id]?.n || 0) > 0;
    const picked = STARTERS.filter((s) => s.sources.some(has)).map((s) => s.text);
    const fallback = ["What did I do yesterday?", "What's on my mind lately?", "What should I follow up on?"];
    return { prompts: [...new Set([...picked, ...fallback])].slice(0, 3) };
  });

  on("GET", "/api/chats", () => ({ chats: store.prep("SELECT * FROM chats ORDER BY updated_at DESC LIMIT 200").all().map(chatView) }));

  on("GET", "/api/chats/:id", ({ id }) => {
    const c = chatRow(id);
    if (!c) throw httpError(404, "No such chat");
    return { chat: chatView(c), messages: store.prep("SELECT * FROM chat_messages WHERE chat_id = ? ORDER BY id").all(id).map(msgView) };
  });

  on("POST", "/api/chats", (p, q, body) => {
    const text = cleanText(body.text, httpError);
    const cli = pickCli(body.cli);
    const id = crypto.randomBytes(6).toString("hex");
    const t = Date.now();
    store.prep("INSERT INTO chats(id, title, cli, created_at, updated_at) VALUES(?, ?, ?, ?, ?)").run(id, titleFrom(text), cli, t, t);
    send(id, text, cli);
    emit("chats");
    return { chat: chatView(chatRow(id)) };
  });

  on("POST", "/api/chats/:id/send", ({ id }, q, body) => {
    const c = chatRow(id);
    if (!c) throw httpError(404, "No such chat");
    if (running.has(id)) throw httpError(409, "Still answering. Wait for it, or stop it.");
    const text = cleanText(body.text, httpError);
    const cli = pickCli(body.cli || c.cli);
    // Switching AI mid-chat starts that AI fresh (each CLI only resumes its own sessions), so hand it the recent turns.
    let prompt = text;
    if (cli !== c.cli) {
      store.prep("UPDATE chats SET cli = ?, session = NULL WHERE id = ?").run(cli, id);
      prompt = withHistory(store.prep("SELECT role, text FROM chat_messages WHERE chat_id = ? AND error IS NULL ORDER BY id DESC LIMIT 8").all(id).reverse(), text);
    }
    send(id, text, cli, false, prompt);
    return { ok: true };
  });

  on("POST", "/api/chats/:id/stop", ({ id }) => {
    running.get(id)?.stop();
    return { ok: true };
  });

  on("DELETE", "/api/chats/:id", ({ id }) => {
    running.get(id)?.stop();
    store.prep("DELETE FROM chat_messages WHERE chat_id = ?").run(id);
    store.prep("DELETE FROM chats WHERE id = ?").run(id);
    emit("chats");
    return { ok: true };
  });

  function pickCli(want) {
    const list = found();
    const c = list.find((x) => x.id === want && x.found) || list.find((x) => x.found);
    if (!c) throw httpError(400, "No AI app is installed on this Mac yet.");
    store.setSetting("chat_cli", c.id);
    return c.id;
  }

  function send(chatId, text, cli, retry = false, prompt = text) {
    ensureAi();
    const c = chatRow(chatId);
    const bin = found().find((x) => x.id === cli)?.path;
    const t0 = Date.now();
    if (!retry) store.prep("INSERT INTO chat_messages(chat_id, role, text, ts) VALUES(?, 'user', ?, ?)").run(chatId, text, t0);
    store.prep("UPDATE chats SET updated_at = ? WHERE id = ?").run(t0, chatId);
    let answer = "";
    let lastMessage = "";
    let session = c.session;
    const sources = new Set();
    const push = (e) => emit("chat", { chat: chatId, ...e });
    if (!retry) push({ type: "start", cli });

    // Which sources the answer read: the activity rows the chat AI wrote during this turn.
    const readSince = () =>
      store
        .prep("SELECT DISTINCT source FROM activity WHERE ai_id = ? AND ts >= ? AND blocked = 0 AND count > 0 AND source IS NOT NULL")
        .all(CHAT_AI, t0)
        .map((r) => r.source)
        .filter((s) => connector(s));

    const turn = runTurn({
      cli,
      bin,
      prompt,
      session,
      sandbox,
      port,
      token,
      zone: trackOf(store).current.zone,
      onEvent(e) {
        if (e.type === "session" && e.id) {
          session = e.id;
          store.prep("UPDATE chats SET session = ? WHERE id = ?").run(e.id, chatId);
        } else if (e.type === "message") {
          // Text before a tool call is the AI thinking aloud. Keep only the last message as the answer.
          if (answer.trim()) lastMessage = answer;
          answer = "";
          push({ type: "reset" });
        } else if (e.type === "delta") {
          answer += e.text;
          push({ type: "delta", text: e.text });
        } else if (e.type === "tool") {
          for (const s of readSince()) sources.add(s);
          push({ type: "reading", tool: e.name, sources: [...sources] });
        } else if (e.type === "done" || e.type === "error") {
          for (const s of readSince()) sources.add(s);
          const final = (answer.trim() || e.text || lastMessage || "").trim();
          // A resumed session the CLI lost (history cleared, other Mac) fails fast. Retry once fresh.
          if (e.type === "error" && !final && c.session && !retry && sources.size === 0) {
            store.prep("UPDATE chats SET session = NULL WHERE id = ?").run(chatId);
            running.delete(chatId);
            return send(chatId, text, cli, true, prompt);
          }
          const error = e.type === "error" && !final ? friendlyError(cli, e.message) : null;
          if (e.type === "error") console.error(`[chat] ${cli} turn failed: ${String(e.message).slice(0, 300)}`);
          const textOut = final || (e.stopped ? "Stopped." : error ? "" : "No answer came back.");
          store
            .prep("INSERT INTO chat_messages(chat_id, role, text, sources, error, cli, ts) VALUES(?, 'assistant', ?, ?, ?, ?, ?)")
            .run(chatId, textOut, JSON.stringify([...sources]), error, cli, Date.now());
          store.prep("UPDATE chats SET updated_at = ? WHERE id = ?").run(Date.now(), chatId);
          running.delete(chatId);
          push({ type: "done", text: textOut, sources: [...sources], error });
          emit("chats");
        }
      },
    });
    running.set(chatId, turn);
  }
}

/** The question, with the chat so far in front of it, for an AI that joins mid-chat. */
export function withHistory(rows, text, max = 6000) {
  let past = rows.map((m) => `${m.role === "user" ? "Me" : "You"}: ${m.text.replace(/\s+/g, " ").trim()}`).join("\n");
  if (past.length > max) past = past.slice(-max);
  return past ? `Our chat so far, for context:\n${past}\n\nMy new question: ${text}` : text;
}

function cleanText(t, httpError) {
  const s = String(t || "").trim();
  if (!s) throw httpError(400, "Type a question first.");
  return s.slice(0, 8000);
}
function titleFrom(text) {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > 60 ? `${one.slice(0, 57).trimEnd()}…` : one;
}
export { CLIS };
