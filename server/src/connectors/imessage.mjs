// iMessage / SMS from ~/Library/Messages/chat.db. One item per chat per day. Read-only.
import path from "node:path";
import { LIB, PermissionError, dayKey, fileSize, openReadonly, probe, toAppleNs } from "../util.mjs";
import { nameFor } from "../contactbook.mjs";
import { affectedDays, chunked, groupByChatDay, transcript } from "./_chat.mjs";

const DB = path.join(LIB, "Messages/chat.db");

/** Pull the plain string out of an NSAttributedString typedstream blob. */
export function decodeAttributedBody(blob) {
  if (!blob) return "";
  const b = Buffer.from(blob);
  let i = b.indexOf("NSString");
  if (i < 0) return "";
  i += 8;
  const p = b.indexOf(0x2b, i);
  if (p < 0 || p - i > 16) return "";
  let j = p + 1;
  let len = b[j++];
  if (len === 0x81) {
    len = b.readUInt16LE(j);
    j += 2;
  } else if (len === 0x82) {
    len = b.readUInt32LE(j);
    j += 4;
  }
  return b.toString("utf8", j, Math.min(b.length, j + len));
}

const SELECT = `SELECT m.ROWID id, m.text, m.attributedBody ab,
    CASE WHEN m.date > 100000000000 THEN m.date / 1000000 ELSE m.date * 1000 END ms2001, m.is_from_me me, h.id handle, cmj.chat_id chat,
    m.cache_has_attachments att
  FROM message m JOIN chat_message_join cmj ON cmj.message_id = m.ROWID LEFT JOIN handle h ON h.ROWID = m.handle_id`;
const FILTER = `AND m.associated_message_type = 0 AND m.item_type = 0`;

function toRow(r) {
  if (!r.ms2001) return null;
  const ts = r.ms2001 + 978307200000;
  let text = r.text;
  if (text == null || !String(text).trim()) text = decodeAttributedBody(r.ab);
  text = String(text || "").replace(/￼/g, "").trim();
  if (!text && r.att) text = "[attachment]";
  if (!text) return null;
  return { id: r.id, chat: r.chat, ts, who: r.me ? "Me" : nameFor(r.handle) || "Unknown", text };
}

function chatInfo(db) {
  const chats = new Map();
  for (const c of db.prepare("SELECT ROWID id, guid, display_name name, chat_identifier ident, style, service_name svc FROM chat").all())
    chats.set(c.id, { ...c, members: [] });
  for (const j of db.prepare("SELECT chj.chat_id c, h.id handle FROM chat_handle_join chj JOIN handle h ON h.ROWID = chj.handle_id").all())
    chats.get(j.c)?.members.push(nameFor(j.handle));
  for (const c of chats.values()) {
    c.members = [...new Set(c.members.filter(Boolean))];
    c.title = c.name || (c.members.length ? c.members.join(", ") : nameFor(c.ident) || "Messages");
  }
  return chats;
}

function toItems(groups, chats) {
  const items = [];
  for (const [key, msgs] of groups) {
    const c = chats.get(msgs[0].chat);
    if (!c) continue;
    const day = key.split("|")[1];
    const people = [...new Set([...c.members, ...msgs.map((m) => m.who).filter((w) => w !== "Me")])];
    items.push({
      ext_id: `${c.guid}:${day}`,
      kind: "conversation",
      title: c.title,
      body: transcript(msgs),
      ts: msgs[msgs.length - 1].ts,
      people,
      meta: { day, messages: msgs.length, group: c.members.length > 1 || !!c.name, service: c.svc || null },
    });
  }
  return items;
}

export default {
  id: "imessage",
  name: "Messages",
  catalog: "imsg",
  kind: "Messages",
  unit: "conversations",
  sensitive: true,
  permission: "fda",
  order: 10,
  window: 365,
  reads: ["iMessage and SMS text, grouped by chat and day", "Who each chat is with (names from Contacts)", "Message times"],
  never: ["Never sends or edits messages", "Attachments stay on disk"],

  async detect() {
    const s = probe(DB);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s === "missing") return { state: "not_found", detail: "Messages isn't set up on this Mac" };
    return { state: "available", detail: "Messages on this Mac" };
  },

  async sync(ctx) {
    let db;
    try {
      db = openReadonly(DB);
    } catch (e) {
      if (e instanceof PermissionError || e.code === "EPERM") throw new PermissionError();
      throw e;
    }
    try {
      ctx.setSourceBytes(fileSize(DB, DB + "-wal"));
      const chats = chatInfo(db);
      const maxId = Number(db.prepare("SELECT MAX(ROWID) m FROM message").get().m || 0);
      const last = ctx.cursor?.rowid;
      let groups;
      if (last == null) {
        const rows = db.prepare(`${SELECT} WHERE m.date >= ? ${FILTER}`).all(toAppleNs(ctx.since)).map(toRow).filter(Boolean);
        groups = groupByChatDay(rows);
      } else {
        const fresh = db.prepare(`${SELECT} WHERE m.ROWID > ? ${FILTER}`).all(last).map(toRow).filter(Boolean);
        const want = new Set(fresh.map((r) => `${r.chat}|${dayKey(r.ts)}`));
        const q = db.prepare(`${SELECT} WHERE cmj.chat_id = ? AND m.date >= ? AND m.date < ? ${FILTER}`);
        const rows = [];
        for (const a of affectedDays(fresh)) rows.push(...q.all(a.chat, toAppleNs(a.start), toAppleNs(a.end)).map(toRow).filter(Boolean));
        groups = new Map([...groupByChatDay(rows)].filter(([k]) => want.has(k)));
      }
      for (const part of chunked(toItems(groups, chats))) ctx.upsert(part);
      ctx.setCursor({ rowid: maxId });
    } finally {
      db.close();
    }
  },
};
