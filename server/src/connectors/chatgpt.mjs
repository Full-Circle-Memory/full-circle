// ChatGPT data export (Settings → Data controls → Export). The user points us at the zip, the
// unzipped folder, or conversations.json. One item per conversation. Read-only.
import fs from "node:fs";
import path from "node:path";
import { HOME, run, probe } from "../util.mjs";
import { clip, mtime, upsertChunked } from "./_common.mjs";

const BODY_CAP = 40_000;
const DOWNLOADS = path.join(HOME, "Downloads");

/** Resolve a user-picked path to { kind: "json"|"zip", file }. */
function resolveExport(p) {
  if (!p) return null;
  p = p.replace(/^~(?=$|\/)/, HOME);
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return null;
  }
  if (st.isDirectory()) {
    const f = path.join(p, "conversations.json");
    return fs.existsSync(f) ? { kind: "json", file: f } : null;
  }
  if (/\.zip$/i.test(p)) return { kind: "zip", file: p };
  if (/\.json$/i.test(p)) return { kind: "json", file: p };
  return null;
}

/** Look in ~/Downloads for something that looks like a ChatGPT export. Newest wins. */
function findInDownloads() {
  if (probe(DOWNLOADS) !== "ok") return null;
  const cands = [];
  for (const name of fs.readdirSync(DOWNLOADS)) {
    const p = path.join(DOWNLOADS, name);
    if (name === "conversations.json") cands.push(p);
    else if (/\.zip$/i.test(name) && /^[0-9a-f]{40,}-\d{4}-\d{2}-\d{2}|chatgpt|openai/i.test(name)) cands.push(p);
    else if (!name.includes(".") && fs.existsSync(path.join(p, "conversations.json")) && fs.existsSync(path.join(p, "chat.html"))) cands.push(p);
  }
  cands.sort((a, b) => mtime(b) - mtime(a));
  return cands.find((c) => resolveExport(c)) || null;
}

async function readConversations(exp) {
  const raw =
    exp.kind === "zip" ? await run("/usr/bin/unzip", ["-p", exp.file, "conversations.json"], { timeout: 120_000, maxBuffer: 1024 * 1024 * 1024 }) : fs.readFileSync(exp.file, "utf8");
  const data = JSON.parse(raw);
  return Array.isArray(data) ? data : data.conversations || [];
}

function partText(p) {
  if (typeof p === "string") return p;
  if (p && typeof p.text === "string") return p.text;
  return "";
}

/** Walk current_node → root through the mapping tree to get the thread the user actually saw. */
export function linearThread(conv) {
  const map = conv.mapping || {};
  let id = conv.current_node;
  if (!id || !map[id]) {
    // No pointer: fall back to the newest leaf.
    let best = null;
    for (const [k, n] of Object.entries(map)) if (!n.children?.length && (!best || (n.message?.create_time || 0) > (map[best].message?.create_time || 0))) best = k;
    id = best;
  }
  const chain = [];
  const seen = new Set();
  while (id && map[id] && !seen.has(id)) {
    seen.add(id);
    chain.push(map[id]);
    id = map[id].parent;
  }
  chain.reverse();
  const msgs = [];
  for (const n of chain) {
    const m = n.message;
    if (!m) continue;
    const role = m.author?.role;
    if (role !== "user" && role !== "assistant") continue;
    if (m.metadata?.is_visually_hidden_from_conversation) continue;
    const ct = m.content || {};
    if (ct.content_type && !["text", "multimodal_text"].includes(ct.content_type)) continue;
    const text = (ct.parts || []).map(partText).join("\n").trim();
    if (!text) continue;
    msgs.push({ role, text, t: m.create_time ? m.create_time * 1000 : null, model: m.metadata?.model_slug || null });
  }
  return msgs;
}

export function toItem(conv) {
  const msgs = linearThread(conv);
  if (!msgs.length) return null;
  const parts = msgs.map((m) => `${m.role === "user" ? "You" : "ChatGPT"}: ${m.text}`);
  let body = parts.join("\n\n");
  if (body.length > BODY_CAP) body = body.slice(0, 8000) + "\n\n[…]\n\n" + body.slice(-(BODY_CAP - 8100));
  const ts = (conv.update_time || conv.create_time || 0) * 1000 || msgs[msgs.length - 1].t;
  const firstUser = msgs.find((m) => m.role === "user");
  return {
    ext_id: conv.conversation_id || conv.id || `t:${conv.create_time}`,
    kind: "chatgpt-chat",
    title: clip((conv.title || firstUser?.text || "ChatGPT chat").replace(/\s+/g, " "), 160),
    body,
    ts,
    people: [],
    meta: {
      messages: msgs.length,
      model: msgs.filter((m) => m.model).pop()?.model || conv.default_model_slug || null,
      created: conv.create_time ? conv.create_time * 1000 : null,
    },
  };
}

export default {
  id: "chatgpt",
  name: "ChatGPT",
  catalog: "chatgpt",
  kind: "AI chats",
  unit: "chats",
  setup: "file",
  window: 3650,
  order: 21,
  reads: ["Your ChatGPT export file", "Each conversation's messages", "Titles and dates"],
  never: ["Never signs in to ChatGPT", "Never changes the export file"],

  async detect(ctx) {
    const picked = resolveExport(ctx.config?.path);
    if (picked) return { state: "available", detail: path.basename(ctx.config.path) };
    const found = findInDownloads();
    if (found) {
      ctx.setConfig({ path: found, autoFound: true });
      return { state: "available", detail: `Found ${path.basename(found)} in Downloads` };
    }
    if (ctx.config?.path) return { state: "needs_setup", detail: "That export is gone. Pick it again" };
    return { state: "needs_setup", detail: "Import your ChatGPT export" };
  },

  async sync(ctx) {
    const exp = resolveExport(ctx.config.path);
    if (!exp) throw new Error("ChatGPT export not found");
    const sig = `${exp.file}@${mtime(exp.file)}`;
    ctx.setSourceBytes(fs.statSync(exp.file).size);
    // An export is a static snapshot: skip the reparse when it hasn't changed.
    if (ctx.cursor?.sig === sig) return ctx.log("export unchanged");
    const convs = await readConversations(exp);
    const items = [];
    for (const c of convs) {
      try {
        const it = toItem(c);
        if (it) items.push(it);
      } catch (e) {
        ctx.log(`skip a conversation: ${e.message}`);
      }
    }
    upsertChunked(ctx, items);
    ctx.setCursor({ sig });
    ctx.log(`${convs.length} conversations → ${items.length} items`);
  },
};
