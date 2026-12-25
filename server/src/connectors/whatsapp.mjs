// WhatsApp desktop's local ChatStorage.sqlite. One item per chat per day. Read-only.
import path from "node:path";
import { LIB, PermissionError, appleTime, dayKey, fileSize, normHandle, openReadonly, probe, toApple } from "../util.mjs";
import { contactMap, prettyHandle } from "../contactbook.mjs";
import { affectedDays, chunked, groupByChatDay, transcript } from "./_chat.mjs";

const DB = path.join(LIB, "Group Containers/group.net.whatsapp.WhatsApp.shared/ChatStorage.sqlite");

// ZMESSAGETYPE → placeholder when there is no text. System/group events (6, 10, ...) are skipped.
const MEDIA = { 1: "[photo]", 2: "[video]", 3: "[voice note]", 4: "[contact card]", 5: "[location]", 7: "[link]", 8: "[document]", 11: "[gif]", 15: "[sticker]" };
const SKIP_TYPES = new Set([6, 10, 59, 66]);

const SELECT = `SELECT m.Z_PK id, m.ZCHATSESSION chat, m.ZMESSAGEDATE date, m.ZISFROMME me, m.ZTEXT text, m.ZMESSAGETYPE type,
    m.ZFROMJID fromjid, m.ZGROUPMEMBER gm
  FROM ZWAMESSAGE m`;

function contactName(jid) {
  if (!jid) return "";
  const num = String(jid).split("@")[0];
  if (/@lid$/.test(jid)) return "";
  return contactMap().get(normHandle(num)) || "";
}

export default {
  id: "whatsapp",
  name: "WhatsApp",
  catalog: "whatsapp",
  kind: "Messages",
  unit: "conversations",
  sensitive: true,
  permission: "fda",
  order: 11,
  window: 365,
  reads: ["WhatsApp chat text, grouped by chat and day", "Chat and group names", "Who said what, and when"],
  never: ["Never sends or edits messages", "Media files stay on disk", "Status updates stay out"],

  async detect() {
    const s = probe(DB);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s === "missing") return { state: "not_found", detail: "WhatsApp for Mac isn't installed or signed in" };
    return { state: "available", detail: "WhatsApp for Mac" };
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
      const push = new Map(db.prepare("SELECT ZJID jid, ZPUSHNAME n FROM ZWAPROFILEPUSHNAME WHERE ZPUSHNAME IS NOT NULL").all().map((r) => [r.jid, r.n]));
      const nameOfJid = (jid, partner) => contactName(jid) || partner || push.get(jid) || (/@lid$/.test(jid || "") ? "" : prettyHandle(jid || ""));

      const chats = new Map();
      for (const c of db.prepare("SELECT Z_PK id, ZCONTACTJID jid, ZPARTNERNAME partner, ZSESSIONTYPE type FROM ZWACHATSESSION").all()) {
        if (c.type === 2 || c.type === 3 || /@broadcast$|@status$|status@/.test(c.jid || "")) continue;
        const group = c.type === 1 || c.type === 4 || /@g\.us$/.test(c.jid || "");
        chats.set(c.id, { ...c, group, title: group ? c.partner || "WhatsApp group" : nameOfJid(c.jid, c.partner) || "WhatsApp chat", members: new Set() });
      }
      const members = new Map();
      for (const g of db.prepare("SELECT Z_PK id, ZCHATSESSION chat, ZMEMBERJID jid, ZCONTACTNAME cn, ZFIRSTNAME fn FROM ZWAGROUPMEMBER").all()) {
        const name = contactName(g.jid) || g.cn || push.get(g.jid) || g.fn || (/@lid$/.test(g.jid || "") ? "" : prettyHandle(g.jid || ""));
        members.set(g.id, name);
        if (name) chats.get(g.chat)?.members.add(name);
      }
      for (const c of chats.values()) {
        if (c.group && !String(c.partner || "").trim()) {
          const m = [...c.members].slice(0, 3);
          if (m.length) c.title = `Group with ${m.join(", ")}${c.members.size > 3 ? ` +${c.members.size - 3}` : ""}`;
        }
      }

      const toRow = (r) => {
        const c = chats.get(r.chat);
        if (!c || SKIP_TYPES.has(r.type)) return null;
        const ts = appleTime(r.date);
        if (!ts) return null;
        const text = (r.text && String(r.text).trim()) || MEDIA[r.type];
        if (!text) return null;
        let who = "Me";
        if (!r.me) who = c.group ? members.get(r.gm) || nameOfJid(r.fromjid) || "Someone" : c.title;
        return { id: r.id, chat: r.chat, ts, who, text };
      };

      const maxId = Number(db.prepare("SELECT MAX(Z_PK) m FROM ZWAMESSAGE").get().m || 0);
      const last = ctx.cursor?.pk;
      let groups;
      if (last == null) {
        groups = groupByChatDay(db.prepare(`${SELECT} WHERE m.ZMESSAGEDATE >= ?`).all(toApple(ctx.since)).map(toRow).filter(Boolean));
      } else {
        const fresh = db.prepare(`${SELECT} WHERE m.Z_PK > ?`).all(last).map(toRow).filter(Boolean);
        const want = new Set(fresh.map((r) => `${r.chat}|${dayKey(r.ts)}`));
        const q = db.prepare(`${SELECT} WHERE m.ZCHATSESSION = ? AND m.ZMESSAGEDATE >= ? AND m.ZMESSAGEDATE < ?`);
        const rows = [];
        for (const a of affectedDays(fresh)) rows.push(...q.all(a.chat, toApple(a.start), toApple(a.end)).map(toRow).filter(Boolean));
        groups = new Map([...groupByChatDay(rows)].filter(([k]) => want.has(k)));
      }

      const items = [];
      for (const [key, msgs] of groups) {
        const c = chats.get(msgs[0].chat);
        const day = key.split("|")[1];
        const people = c.group ? [...new Set(msgs.map((m) => m.who).filter((w) => w !== "Me" && w !== "Someone"))] : [c.title];
        items.push({
          ext_id: `${c.jid || c.id}:${day}`,
          kind: "conversation",
          title: c.title,
          body: transcript(msgs),
          ts: msgs[msgs.length - 1].ts,
          people,
          meta: { day, messages: msgs.length, group: c.group, members: c.group ? c.members.size : 2 },
        });
      }
      for (const part of chunked(items)) ctx.upsert(part);
      ctx.setCursor({ pk: maxId });
    } finally {
      db.close();
    }
  },
};
