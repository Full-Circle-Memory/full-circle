// Apple Photos library metadata, one item per day: counts, times, named people, rough places,
// your own captions, plus on-device Vision labels and text for new photos. Read-only, and nothing
// leaves this Mac.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HOME, PermissionError, appleTime, toApple, columns, tableExists, probe, run, dayKey, timeLabel, startOfDay, DAY } from "../util.mjs";
import { upsertChunked } from "./_common.mjs";

const LIBRARY = path.join(HOME, "Pictures/Photos Library.photoslibrary");
const DB = path.join(LIBRARY, "database/Photos.sqlite");
const PER_SYNC = 60; // photos labeled per sync, so a big library catches up without pinning the CPU
const DEFAULT_CAPTIONS = 400; // per day

/** Photos.sqlite is often over a GB, so never copy it: open in place, read-only. */
function openDb() {
  const p = probe(DB);
  if (p === "denied") throw new PermissionError();
  if (p === "missing") throw Object.assign(new Error("No Photos library"), { code: "ENOENT" });
  try {
    const db = new DatabaseSync(DB, { readOnly: true });
    db.prepare("SELECT 1 FROM ZASSET LIMIT 1").get();
    return db;
  } catch (e) {
    if (/authoriz|permission|not permitted/i.test(e.message)) throw new PermissionError();
    throw e;
  }
}

/** Column names move between macOS versions; resolve the ones we need once. */
function schema(db) {
  const a = columns(db, "ZASSET");
  const aa = tableExists(db, "ZADDITIONALASSETATTRIBUTES") ? columns(db, "ZADDITIONALASSETATTRIBUTES") : new Set();
  const df = tableExists(db, "ZDETECTEDFACE") ? columns(db, "ZDETECTEDFACE") : new Set();
  const per = tableExists(db, "ZPERSON") ? columns(db, "ZPERSON") : new Set();
  return {
    hidden: a.has("ZHIDDEN"),
    added: a.has("ZADDEDDATE"),
    mod: a.has("ZMODIFICATIONDATE"),
    aaLink: aa.has("ZASSET") ? "aa.ZASSET = a.Z_PK" : a.has("ZADDITIONALATTRIBUTES") ? "aa.Z_PK = a.ZADDITIONALATTRIBUTES" : null,
    aaTitle: aa.has("ZTITLE"),
    aaName: aa.has("ZORIGINALFILENAME"),
    desc: tableExists(db, "ZASSETDESCRIPTION") && columns(db, "ZASSETDESCRIPTION").has("ZLONGDESCRIPTION"),
    faceAsset: df.has("ZASSETFORFACE") ? "ZASSETFORFACE" : df.has("ZASSET") ? "ZASSET" : null,
    facePerson: df.has("ZPERSONFORFACE") ? "ZPERSONFORFACE" : df.has("ZPERSON") ? "ZPERSON" : null,
    personName: per.has("ZFULLNAME") ? (per.has("ZDISPLAYNAME") ? "COALESCE(NULLIF(p.ZFULLNAME, ''), p.ZDISPLAYNAME)" : "p.ZFULLNAME") : per.has("ZDISPLAYNAME") ? "p.ZDISPLAYNAME" : null,
  };
}

function assetsBetween(db, s, from, to) {
  const aaJoin = s.aaLink ? `LEFT JOIN ZADDITIONALASSETATTRIBUTES aa ON ${s.aaLink}` : "";
  const descJoin = s.aaLink && s.desc ? "LEFT JOIN ZASSETDESCRIPTION d ON d.ZASSETATTRIBUTES = aa.Z_PK" : "";
  return db
    .prepare(
      `SELECT a.Z_PK pk, a.ZUUID uuid, a.ZDATECREATED t, a.ZKIND kind, a.ZFAVORITE fav, a.ZLATITUDE lat, a.ZLONGITUDE lon,
        a.ZDIRECTORY dir, a.ZFILENAME file
        ${s.aaLink && s.aaName ? ", aa.ZORIGINALFILENAME orig" : ""}${s.aaLink && s.aaTitle ? ", aa.ZTITLE title" : ""}${descJoin ? ", d.ZLONGDESCRIPTION caption" : ""}
       FROM ZASSET a ${aaJoin} ${descJoin}
       WHERE a.ZTRASHEDSTATE = 0 ${s.hidden ? "AND a.ZHIDDEN = 0" : ""} AND a.ZDATECREATED >= ? AND a.ZDATECREATED < ?
       ORDER BY a.ZDATECREATED`,
    )
    .all(toApple(from), toApple(to));
}

function peopleBetween(db, s, from, to) {
  const m = new Map();
  if (!s.faceAsset || !s.facePerson || !s.personName) return m;
  const rows = db
    .prepare(
      `SELECT df.${s.faceAsset} a, ${s.personName} n FROM ZDETECTEDFACE df
       JOIN ZPERSON p ON p.Z_PK = df.${s.facePerson} JOIN ZASSET z ON z.Z_PK = df.${s.faceAsset}
       WHERE z.ZDATECREATED >= ? AND z.ZDATECREATED < ?`,
    )
    .all(toApple(from), toApple(to));
  for (const r of rows) {
    if (!r.n || !String(r.n).trim()) continue;
    if (!m.has(r.a)) m.set(r.a, new Set());
    m.get(r.a).add(String(r.n).trim());
  }
  return m;
}

const hasPlace = (r) => r.lat != null && r.lon != null && Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180 && !(r.lat === -180 || r.lon === -180) && !(r.lat === 0 && r.lon === 0);

function dayItem(day, rows, people, captionOf) {
  const photos = rows.filter((r) => r.kind !== 1).length,
    videos = rows.length - photos;
  const last = appleTime(rows[rows.length - 1].t);
  const label = new Date(last).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const count = [photos && `${photos} photo${photos === 1 ? "" : "s"}`, videos && `${videos} video${videos === 1 ? "" : "s"}`].filter(Boolean).join(", ");
  const allPeople = new Set();
  const places = new Set();
  const lines = [];
  for (const r of rows.slice(0, 600)) {
    const ppl = [...(people.get(r.pk) || [])];
    ppl.forEach((p) => allPeople.add(p));
    const place = hasPlace(r) ? `${r.lat.toFixed(2)},${r.lon.toFixed(2)}` : null;
    if (place) places.add(place);
    const cap = r.caption || r.title || captionOf(r.uuid);
    lines.push(
      [timeLabel(appleTime(r.t)), r.kind === 1 ? "video" : "photo", r.fav ? "★" : "", ppl.length ? `with ${ppl.join(", ")}` : "", place ? `at ${place}` : "", cap ? `: ${cap}` : ""]
        .filter(Boolean)
        .join(" "),
    );
  }
  const head = [`Photos on ${label}: ${count}.`, allPeople.size && `People: ${[...allPeople].join(", ")}.`, places.size && `Places: ${[...places].slice(0, 12).join("; ")}.`]
    .filter(Boolean)
    .join(" ");
  return {
    ext_id: `day:${day}`,
    kind: "photos-day",
    title: `Photos · ${label} · ${count}`,
    body: [head, ...lines].join("\n"),
    ts: last,
    people: [...allPeople],
    meta: { day, photos, videos, favorites: rows.filter((r) => r.fav).length, places: places.size },
  };
}

/** An image Vision can read fast: Photos' own derivative when there is one, else a thumb of the original. */
async function jpegFor(r, tool, tmp) {
  const cands = [
    path.join(LIBRARY, "resources/derivatives", r.dir || "", `${r.uuid}_1_105_c.jpeg`),
    path.join(LIBRARY, "resources/derivatives/masters", r.dir || "", `${r.uuid}_4_5005_c.jpeg`),
    r.file ? path.join(LIBRARY, "originals", r.dir || "", r.file) : null,
  ].filter(Boolean);
  const src = cands.find((p) => fs.existsSync(p));
  if (!src) return null;
  if (tool && fs.existsSync(tool)) {
    const out = path.join(tmp, `${r.uuid}.jpg`);
    try {
      await run(tool, ["thumb", src, out, "768"], { timeout: 30_000 });
      if (fs.existsSync(out)) return out;
    } catch {}
  }
  return /\.jpe?g$/i.test(src) ? src : null;
}

/** Caption up to `limit` of the newest uncaptioned photos. Returns the days that gained captions. */
async function captionNewest(ctx, db, s, limit) {
  const days = new Set();
  if (limit <= 0 || !ctx.tool || !fs.existsSync(ctx.tool)) return days;
  const rows = db
    .prepare(
      `SELECT a.ZUUID uuid, a.ZDATECREATED t, a.ZDIRECTORY dir, a.ZFILENAME file FROM ZASSET a
       WHERE a.ZTRASHEDSTATE = 0 AND a.ZKIND = 0 ${s.hidden ? "AND a.ZHIDDEN = 0" : ""} AND a.ZDATECREATED >= ?
       ORDER BY a.ZDATECREATED DESC LIMIT 3000`,
    )
    .all(toApple(ctx.since));
  const todo = rows.filter((r) => r.uuid && !ctx.store.cacheGet(`caption:${r.uuid}`)).slice(0, limit);
  if (!todo.length) return days;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oc-cap-"));
  const usedKey = `photo-captions:${dayKey(Date.now())}`;
  try {
    for (const r of todo) {
      const jpg = await jpegFor(r, ctx.tool, tmp);
      if (!jpg) continue;
      try {
        // Apple Vision, on this Mac: scene labels plus any text in the photo. No network.
        const text = String(await run(ctx.tool, ["caption", jpg], { timeout: 30_000 })).trim().replace(/\s+/g, " ");
        // An empty result is cached too, so the same photo isn't labeled again every sync.
        ctx.store.cacheSet(`caption:${r.uuid}`, text || "-");
        ctx.store.cacheSet(usedKey, String(Number(ctx.store.cacheGet(usedKey) || 0) + 1));
        if (text) days.add(dayKey(appleTime(r.t)));
      } catch (e) {
        ctx.log(`caption failed: ${e.message}`);
        break; // stop for this sync on any error, try again next time
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return days;
}

export default {
  id: "photos",
  name: "Photos",
  catalog: "photos",
  kind: "Photos",
  unit: "days",
  sensitive: true,
  permission: "fda",
  window: 365,
  order: 34,
  reads: ["When photos and videos were taken", "Names you gave people in Photos", "Rough places and your own captions", "Scene labels and text in photos, made on this Mac"],
  never: ["Never edits, moves, or deletes photos", "Skips hidden and deleted photos", "Photos never leave this Mac"],

  async detect() {
    const p = probe(DB);
    if (p === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    if (p === "missing") return { state: "not_found", detail: "No Photos library on this Mac" };
    return { state: "available", detail: "Photos library found" };
  },

  async sync(ctx) {
    const cur = ctx.cursor || {};
    const db = openDb();
    try {
      const s = schema(db);
      const now = Date.now();
      // Captions first, so the days they land in get rebuilt in this same pass.
      const perDay = Number(ctx.config?.captionsPerDay ?? DEFAULT_CAPTIONS);
      const usedToday = Number(ctx.store.cacheGet(`photo-captions:${dayKey(now)}`) || 0);
      const capDays = await captionNewest(ctx, db, s, Math.min(PER_SYNC, perDay - usedToday));

      // Which days need rebuilding: everything on a first sync, else days touched since last time.
      let days = null;
      const stamp = s.mod ? "ZMODIFICATIONDATE" : s.added ? "ZADDEDDATE" : null;
      if (cur.mod && stamp) {
        days = new Set(capDays);
        const rows = db
          .prepare(`SELECT ZDATECREATED t FROM ZASSET WHERE ${stamp} >= ? ${s.added ? "OR ZADDEDDATE >= ?" : ""}`)
          .all(...(s.added ? [toApple(cur.mod), toApple(cur.mod)] : [toApple(cur.mod)]));
        for (const r of rows) {
          const t = appleTime(r.t);
          if (t && t >= ctx.since) days.add(dayKey(t));
        }
      }
      const items = [];
      const captionOf = (uuid) => ctx.store.cacheGet(`caption:${uuid}`);
      const build = (from, to, only) => {
        const rows = assetsBetween(db, s, from, to);
        const people = peopleBetween(db, s, from, to);
        const byDay = new Map();
        for (const r of rows) {
          const t = appleTime(r.t);
          if (!t) continue;
          const k = dayKey(t);
          if (only && !only.has(k)) continue;
          if (!byDay.has(k)) byDay.set(k, []);
          byDay.get(k).push(r);
        }
        for (const [k, rs] of byDay) items.push(dayItem(k, rs, people, captionOf));
      };
      if (!days) {
        // First sync: walk the window a month at a time to keep memory flat.
        for (let from = startOfDay(ctx.since); from < now + DAY; from += 30 * DAY) {
          build(from, Math.min(from + 30 * DAY, now + DAY));
          if (items.length >= 400) upsertChunked(ctx, items.splice(0));
        }
      } else if (days.size) {
        const sorted = [...days].sort();
        const from = new Date(sorted[0] + "T00:00:00").getTime();
        const to = new Date(sorted[sorted.length - 1] + "T00:00:00").getTime() + DAY + 3600e3;
        build(from, to, days);
      }
      upsertChunked(ctx, items);
      const maxMod = stamp ? db.prepare(`SELECT MAX(${stamp}) m FROM ZASSET`).get().m : null;
      // Library size via du is slow on big libraries; refresh it about once a day.
      let du = cur.du;
      if (!du || now - du.at > DAY) {
        try {
          du = { bytes: Number((await run("/usr/bin/du", ["-sk", LIBRARY], { timeout: 120_000 })).split(/\s/)[0]) * 1024, at: now };
        } catch {
          du = { bytes: fs.statSync(DB).size, at: now };
        }
      }
      ctx.setSourceBytes(du.bytes);
      ctx.setCursor({ mod: appleTime(maxMod) || now, du });
      ctx.log(`${days ? days.size : "all"} days rebuilt, ${capDays.size ? `${capDays.size} days got captions` : "no new captions"}`);
    } finally {
      db.close();
    }
  },
};
