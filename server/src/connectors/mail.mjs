// Apple Mail's local "Envelope Index". Every account added to Mail.app (Gmail, iCloud, Exchange, IMAP)
// lands here, so Gmail arrives with zero extra login. Read-only.
import fs from "node:fs";
import path from "node:path";
import { LIB, PermissionError, columns, dayLabel, fileSize, openReadonly, probe, tableExists, timeLabel, walk } from "../util.mjs";
import { chunked } from "./_chat.mjs";

const ROOT = process.env.OC_MAIL_ROOT || path.join(LIB, "Mail");
const SKIP_BOX = /(^|\/)(trash|deleted( items| messages)?|junk|spam|bin)$/i;
const BODY_CAP = 4096;

/** Newest ~/Library/Mail/V<n> that has an Envelope Index. */
function mailDir() {
  let vs = [];
  try {
    vs = fs
      .readdirSync(ROOT)
      .filter((d) => /^V\d+$/.test(d))
      .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  } catch {}
  for (const v of vs) {
    const db = path.join(ROOT, v, "MailData/Envelope Index");
    if (fs.existsSync(db)) return { dir: path.join(ROOT, v), db };
  }
  return null;
}

/** Envelope Index dates are Unix seconds; older builds used Apple seconds. */
const mailTime = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round((n > 1.2e9 ? n : n + 978307200) * 1000);
};

const accountOf = (url) => (/^[a-z]+:\/\/([^/]+)/i.exec(url || "") || [])[1] || "local";
function boxName(url) {
  const p = String(url || "").replace(/^[a-z]+:\/\/[^/]+\/?/i, "");
  try {
    return decodeURIComponent(p) || "Inbox";
  } catch {
    return p || "Inbox";
  }
}

function accountsIn(db) {
  if (!tableExists(db, "mailboxes")) return [];
  return [...new Set(db.prepare("SELECT url FROM mailboxes").all().map((m) => accountOf(m.url)).filter((a) => a !== "local"))];
}

// ---- optional .emlx body text (only for messages with no stored summary) ----
let emlxIndex = null;
function emlxPath(dir, rowid) {
  if (!emlxIndex) {
    emlxIndex = new Map();
    const t0 = Date.now();
    for (const f of walk(dir, { filter: (p, n) => n.endsWith(".emlx"), maxDepth: 12, maxFiles: 60000 })) {
      emlxIndex.set(path.basename(f).split(".")[0], f);
      if (Date.now() - t0 > 15_000) break;
    }
  }
  return emlxIndex.get(String(rowid));
}

function decodeQP(s) {
  return s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}
function stripHtml(s) {
  return s
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"');
}
/** Crude but cheap: first text/plain (else text/html) part of the message. */
export function emlxText(file) {
  let raw;
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(256 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    raw = buf.toString("latin1", 0, n);
  } catch {
    return "";
  }
  raw = raw.replace(/^\d+\s*\n/, "");
  const parts = raw.split(/\r?\n--[^\r\n]+\r?\n/);
  const pick = (type) => {
    for (const p of parts) {
      const m = /^([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(p);
      if (!m) continue;
      const head = m[1];
      if (!new RegExp(`content-type:\\s*${type}`, "i").test(head) && !(parts.length === 1 && type === "text/plain" && !/content-type:\s*text\/html/i.test(head)))
        continue;
      let body = m[2];
      if (/content-transfer-encoding:\s*quoted-printable/i.test(head)) body = decodeQP(body);
      else if (/content-transfer-encoding:\s*base64/i.test(head)) body = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("latin1");
      const utf8 = /charset="?utf-8/i.test(head) || !/charset=/i.test(head);
      if (utf8) body = Buffer.from(body, "latin1").toString("utf8");
      if (type === "text/html") body = stripHtml(body);
      return body.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
    }
    return "";
  };
  return (pick("text/plain") || pick("text/html")).slice(0, BODY_CAP);
}

export default {
  id: "mail",
  name: "Mail",
  catalog: "applemail",
  kind: "Email",
  unit: "emails",
  sensitive: true,
  permission: "fda",
  order: 18,
  window: 90,
  reads: ["Subject, sender, and date of each email", "Which mailbox it's in", "A short preview of the message"],
  never: ["Never sends, moves, or deletes email", "Attachments stay on disk", "Trash and spam stay out"],

  async detect() {
    const s = probe(ROOT);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    const m = mailDir();
    if (!m) return { state: "not_found", detail: "Apple Mail has no accounts on this Mac" };
    if (probe(m.db) === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    let db;
    try {
      db = openReadonly(m.db);
    } catch (e) {
      if (e instanceof PermissionError) return { state: "needs_permission", detail: "Needs Full Disk Access" };
      return { state: "not_found", detail: "Apple Mail has no accounts on this Mac" };
    }
    try {
      const n = accountsIn(db).length;
      if (!n) return { state: "not_found", detail: "Apple Mail has no accounts on this Mac" };
      return { state: "available", detail: `${n} account${n === 1 ? "" : "s"} in Apple Mail`, accounts: n };
    } finally {
      db.close();
    }
  },

  async sync(ctx) {
    const m = mailDir();
    if (!m) return;
    let db;
    try {
      db = openReadonly(m.db);
    } catch (e) {
      if (e instanceof PermissionError || e.code === "EPERM") throw new PermissionError();
      throw e;
    }
    try {
      ctx.setSourceBytes(fileSize(m.db, m.db + "-wal"));
      const cols = columns(db, "messages");
      const has = (c) => cols.has(c);
      const summaries = has("summary") && tableExists(db, "summaries");
      const dateCol = has("date_received") ? "date_received" : "date_sent";
      const last = ctx.cursor?.rowid;
      const maxDate = Number(db.prepare(`SELECT MAX(${dateCol}) d FROM messages`).get().d || 0);
      const sinceSec = Math.floor(ctx.since / 1000) - (maxDate > 1.2e9 ? 0 : 978307200);
      const rows = db
        .prepare(
          `SELECT m.ROWID id, ${has("global_message_id") ? "m.global_message_id gid," : ""} ${has("conversation_id") ? "m.conversation_id conv," : ""}
             m.${dateCol} date, ${has("read") ? "m.read," : ""} ${has("flagged") ? "m.flagged," : ""} ${has("deleted") ? "m.deleted," : ""}
             s.subject, ${has("subject_prefix") ? "m.subject_prefix prefix," : ""} a.address addr, a.comment sender, mb.url box
             ${summaries ? ", su.summary" : ""}
           FROM messages m
           LEFT JOIN subjects s ON s.ROWID = m.subject
           LEFT JOIN addresses a ON a.ROWID = m.sender
           LEFT JOIN mailboxes mb ON mb.ROWID = m.mailbox
           ${summaries ? "LEFT JOIN summaries su ON su.ROWID = m.summary" : ""}
           WHERE ${last == null ? `m.${dateCol} >= ?` : "m.ROWID > ?"}
           ORDER BY m.ROWID`,
        )
        .all(last == null ? sinceSec : last);
      const maxId = Number(db.prepare("SELECT MAX(ROWID) m FROM messages").get().m || 0);

      // Recipients, only for the rows we're indexing.
      const recips = new Map();
      if (tableExists(db, "recipients") && rows.length) {
        const q = db.prepare(
          `SELECT r.message msg, r.type, a.address, a.comment FROM recipients r JOIN addresses a ON a.ROWID = r.address WHERE r.message >= ? AND r.message <= ?`,
        );
        for (const r of q.all(rows[0].id, rows[rows.length - 1].id)) {
          if (!recips.has(r.msg)) recips.set(r.msg, []);
          recips.get(r.msg).push({ name: r.comment || r.address, type: r.type });
        }
      }

      const t0 = Date.now();
      const items = [];
      for (const r of rows) {
        if (r.deleted) continue;
        const box = boxName(r.box);
        if (SKIP_BOX.test(box)) continue;
        const ts = mailTime(r.date);
        if (!ts || (last == null && ts < ctx.since)) continue;
        const from = (r.sender && r.sender.trim()) || r.addr || "Unknown sender";
        const subject = `${r.prefix || ""}${r.subject || ""}`.trim() || "(No subject)";
        let preview = (r.summary || "").trim();
        if (!preview && Date.now() - t0 < 20_000) {
          const f = emlxPath(m.dir, r.id);
          if (f) preview = emlxText(f);
        }
        const to = (recips.get(r.id) || []).filter((x) => x.type === 0).map((x) => x.name);
        const cc = (recips.get(r.id) || []).filter((x) => x.type === 1).map((x) => x.name);
        const body = [
          subject,
          `From: ${from}${r.addr && r.addr !== from ? ` <${r.addr}>` : ""}`,
          to.length && `To: ${to.slice(0, 10).join(", ")}${to.length > 10 ? ` +${to.length - 10}` : ""}`,
          cc.length && `Cc: ${cc.slice(0, 10).join(", ")}`,
          `${dayLabel(ts)} · ${timeLabel(ts)} · ${box}`,
          preview && `\n${preview.slice(0, BODY_CAP)}`,
        ].filter(Boolean);
        items.push({
          ext_id: String(r.gid || r.id),
          kind: "email",
          title: subject,
          body: body.join("\n"),
          ts,
          people: [from, ...to.slice(0, 5)],
          meta: { from: r.addr || null, mailbox: box, account: accountOf(r.box), read: !!r.read, flagged: !!r.flagged, thread: r.conv ?? null },
        });
      }
      for (const part of chunked(items)) ctx.upsert(part);
      ctx.setCursor({ rowid: maxId });
    } finally {
      db.close();
    }
  },
};
