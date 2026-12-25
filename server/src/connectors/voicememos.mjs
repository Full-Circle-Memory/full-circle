// Voice Memos. Titles, dates, lengths, and transcripts. macOS embeds a transcript in the .m4a
// (a "tsrp" atom) when it made one; otherwise Apple Speech transcribes a few per sync, on this Mac
// (on-device recognition only, the audio never leaves). Read-only.
import fs from "node:fs";
import path from "node:path";
import { LIB, appleTime, columns, fmtDuration, probe, tableExists, withDb, dirSize, dayLabel, run } from "../util.mjs";
import { upsertChunked } from "./_common.mjs";

const DIRS = [
  path.join(LIB, "Group Containers/group.com.apple.VoiceMemos.shared/Recordings"),
  path.join(LIB, "Application Support/com.apple.voicememos/Recordings"),
];
const PER_SYNC = 5;
const AUDIO = /\.(m4a|qta|caf|wav|mp3)$/i;

/**
 * Find the transcript macOS stores inside the audio file: an atom of type "tsrp" whose payload is
 * JSON like {"attributedString":{"runs":["Hello", 0, " world", 1, ...]}}. Returns text or null.
 */
export function embeddedTranscript(file) {
  let buf;
  try {
    const st = fs.statSync(file);
    if (st.size > 400 * 1024 * 1024) {
      // Very long recording: the atom lives in the metadata, which is near the end.
      const fd = fs.openSync(file, "r");
      const n = 32 * 1024 * 1024;
      buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, st.size - n);
      fs.closeSync(fd);
    } else buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  let at = buf.indexOf("tsrp");
  while (at >= 4) {
    const size = buf.readUInt32BE(at - 4);
    const start = at + 4;
    const end = size > 8 && at - 4 + size <= buf.length ? at - 4 + size : buf.indexOf(0, start);
    const raw = buf.subarray(start, end > start ? end : buf.length).toString("utf8");
    const j = raw.indexOf("{");
    if (j >= 0) {
      try {
        const o = JSON.parse(raw.slice(j, raw.lastIndexOf("}") + 1));
        const runs = o.attributedString?.runs || o.runs || [];
        const text = (Array.isArray(runs) ? runs.filter((r) => typeof r === "string").join("") : "") || o.attributedString?.string || o.string || "";
        if (text.trim()) return text.trim();
      } catch {}
    }
    at = buf.indexOf("tsrp", at + 4);
  }
  return null;
}

/** Recordings from each Recordings dir: from CloudRecordings.db when present, else the files. */
function recordings() {
  const out = [];
  const seen = new Set();
  for (const dir of DIRS) {
    if (probe(dir) !== "ok") continue;
    const db = path.join(dir, "CloudRecordings.db");
    if (probe(db) === "ok") {
      try {
        withDb(db, (d) => {
          if (!tableExists(d, "ZCLOUDRECORDING")) return;
          const c = columns(d, "ZCLOUDRECORDING");
          const pick = (n) => (c.has(n) ? n : "NULL");
          const rows = d
            .prepare(
              `SELECT Z_PK pk, ${pick("ZUNIQUEID")} uid, ${pick("ZENCRYPTEDTITLE")} etitle, ${pick("ZCUSTOMLABEL")} label,
                ${pick("ZDATE")} date, ${pick("ZDURATION")} dur, ${pick("ZPATH")} p FROM ZCLOUDRECORDING`,
            )
            .all();
          for (const r of rows) {
            const file = r.p ? (path.isAbsolute(r.p) ? r.p : path.join(dir, r.p)) : null;
            const id = r.uid || (file ? path.basename(file) : `pk${r.pk}`);
            if (seen.has(id)) continue;
            seen.add(id);
            out.push({ id, title: r.label || r.etitle || null, ts: appleTime(r.date), dur: r.dur || 0, file: file && fs.existsSync(file) ? file : null });
          }
        });
        continue;
      } catch {}
    }
    for (const f of fs.readdirSync(dir)) {
      if (!AUDIO.test(f) || seen.has(f)) continue;
      seen.add(f);
      const p = path.join(dir, f);
      out.push({ id: f, title: null, ts: fs.statSync(p).birthtimeMs, dur: 0, file: p });
    }
  }
  return out;
}

export default {
  id: "voicememos",
  name: "Voice Memos",
  catalog: "voicememos",
  kind: "Audio",
  unit: "memos",
  sensitive: true,
  permission: "fda",
  window: 3650,
  order: 35,
  reads: ["Voice memo titles, dates, and lengths", "Transcripts macOS already made", "New transcripts made on this Mac by Apple Speech"],
  never: ["Never edits or deletes recordings", "Audio never leaves this Mac"],

  async detect() {
    const states = DIRS.map(probe);
    if (states.includes("ok")) {
      const n = recordings().length;
      if (!n) return { state: "not_found", detail: "No Voice Memos on this Mac" };
      return { state: "available", detail: `${n} memo${n === 1 ? "" : "s"}` };
    }
    if (states.includes("denied")) return { state: "needs_permission", detail: "Needs Full Disk Access" };
    return { state: "not_found", detail: "No Voice Memos on this Mac" };
  },

  async sync(ctx) {
    const recs = recordings()
      .filter((r) => r.ts && r.ts >= ctx.since)
      .sort((a, b) => b.ts - a.ts);
    let budget = ctx.tool && fs.existsSync(ctx.tool) ? PER_SYNC : 0;
    const items = [];
    for (const r of recs) {
      const ck = `transcript:voicememo:${r.id}`;
      let text = ctx.store.cacheGet(ck);
      let how = text ? "cached" : null;
      if (!text && r.file) {
        text = embeddedTranscript(r.file);
        if (text) {
          how = "embedded";
          ctx.store.cacheSet(ck, text);
        }
      }
      if (!text && r.file && budget > 0) {
        budget--;
        try {
          const out = String(await run(ctx.tool, ["transcribe", r.file], { timeout: 15 * 60_000 })).trim();
          if (out) {
            text = out === "(no speech)" ? "" : out;
            how = "speech";
            ctx.store.cacheSet(ck, text || "(no speech)");
          }
        } catch (e) {
          // Exit 3: Speech is not allowed or has no on-device model. Stop for this sync, try later.
          if (e.code === 3) budget = 0;
          else ctx.log(`transcribe failed: ${e.message}`);
        }
      }
      const silent = text === "(no speech)";
      if (silent) text = "";
      const title = r.title || `Voice memo · ${dayLabel(r.ts)}`;
      items.push({
        ext_id: r.id,
        kind: "voice-memo",
        title,
        body: [`${title}${r.dur ? ` (${fmtDuration(r.dur)})` : ""}`, text || ""].filter(Boolean).join("\n\n"),
        ts: r.ts,
        people: [],
        meta: { duration: r.dur || null, file: r.file, transcript: text ? "done" : silent ? "no speech" : r.file ? "pending" : "missing" },
      });
    }
    upsertChunked(ctx, items);
    ctx.setCursor({ count: recs.length, newest: recs[0]?.ts || null });
    ctx.setSourceBytes(DIRS.reduce((a, d) => a + (probe(d) === "ok" ? dirSize(d) : 0), 0));
    ctx.log(`${recs.length} memos, ${items.filter((i) => i.meta.transcript !== "pending").length} with transcripts`);
  },
};
