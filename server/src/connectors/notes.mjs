// Apple Notes from the local NoteStore.sqlite. Note bodies are gzipped protobuf; we pull the plain text. Read-only.
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { LIB, PermissionError, appleTime, fileSize, openReadonly, probe, toApple } from "../util.mjs";
import { chunked } from "./_chat.mjs";

const DB = path.join(LIB, "Group Containers/group.com.apple.notes/NoteStore.sqlite");

/** Minimal protobuf walk: return the first length-delimited field `num` in buf. */
function field(buf, num) {
  let i = 0;
  const varint = () => {
    let r = 0,
      s = 0,
      b;
    do {
      b = buf[i++];
      r += (b & 0x7f) * 2 ** s;
      s += 7;
    } while (b & 0x80 && i < buf.length);
    return r;
  };
  while (i < buf.length) {
    const key = varint();
    const f = Math.floor(key / 8),
      wt = key & 7;
    if (wt === 0) varint();
    else if (wt === 1) i += 8;
    else if (wt === 5) i += 4;
    else if (wt === 2) {
      const len = varint();
      if (f === num) return buf.subarray(i, i + len);
      i += len;
    } else return null;
  }
  return null;
}

export function noteText(zdata) {
  if (!zdata) return "";
  let raw = Buffer.from(zdata);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  const doc = field(raw, 2);
  const note = doc && field(doc, 3);
  const text = note && field(note, 2);
  return text ? text.toString("utf8").replace(/￼/g, "").trim() : "";
}

export default {
  id: "notes",
  name: "Notes",
  catalog: "notes",
  kind: "Notes",
  unit: "notes",
  sensitive: true,
  permission: "fda",
  order: 14,
  reads: ["The text of every note", "Note titles and folders", "When each note was last edited"],
  never: ["Never edits or deletes notes", "Locked notes stay locked", "Recently Deleted stays out"],

  async detect() {
    const s = probe(DB);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (s === "missing") return { state: "not_found", detail: "Notes isn't set up on this Mac" };
    return { state: "available", detail: "Notes on this Mac" };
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
      const since = ctx.cursor?.modified ?? 0;
      const rows = db
        .prepare(
          `SELECT n.Z_PK pk, n.ZIDENTIFIER uid, n.ZTITLE1 title, n.ZSNIPPET snippet, n.ZMODIFICATIONDATE1 mod, n.ZCREATIONDATE3 created,
             n.ZISPASSWORDPROTECTED locked, f.ZTITLE2 folder, f.ZFOLDERTYPE ftype, d.ZDATA data
           FROM ZICCLOUDSYNCINGOBJECT n
           JOIN ZICNOTEDATA d ON d.Z_PK = n.ZNOTEDATA
           LEFT JOIN ZICCLOUDSYNCINGOBJECT f ON f.Z_PK = n.ZFOLDER
           WHERE n.ZNOTEDATA IS NOT NULL AND COALESCE(n.ZMARKEDFORDELETION, 0) = 0 AND n.ZMODIFICATIONDATE1 > ?
           ORDER BY n.ZMODIFICATIONDATE1`,
        )
        .all(since);
      let newest = since;
      const items = [];
      for (const r of rows) {
        newest = Math.max(newest, r.mod || 0);
        if (r.ftype === 1 || /^recently deleted$/i.test(r.folder || "")) continue;
        let body;
        if (r.locked) body = `${r.title || "Locked note"}\n(This note is locked with a password. Its contents are not read.)`;
        else {
          try {
            body = noteText(r.data) || r.snippet || "";
          } catch {
            body = r.snippet || "";
          }
        }
        items.push({
          ext_id: r.uid || String(r.pk),
          kind: "note",
          title: r.title || body.split("\n")[0].slice(0, 120) || "Untitled note",
          body,
          ts: appleTime(r.mod) || appleTime(r.created) || 978307200000,
          people: [],
          meta: { folder: r.folder || null, locked: !!r.locked, created: appleTime(r.created) },
        });
      }
      for (const part of chunked(items, 200)) ctx.upsert(part);
      ctx.setCursor({ modified: newest });
    } finally {
      db.close();
    }
  },
};
