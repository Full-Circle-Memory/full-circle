// Shared code for Chromium-family browsers (Chrome, Arc, ...). Not a connector itself.
// History is locked while the browser runs, so we always read a temp copy. Never writes.
import fs from "node:fs";
import path from "node:path";
import { probe, withDb, fileSize, startOfDay } from "../util.mjs";
import { groupVisitsByDomainDay, upsertChunked } from "./_common.mjs";

/** Profile dirs under a Chromium "User Data" root that have a History db. */
export function profiles(root) {
  let ents = [];
  try {
    ents = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return ents
    .filter((e) => e.isDirectory() && e.name !== "System Profile" && e.name !== "Guest Profile")
    .map((e) => ({ name: e.name, file: path.join(root, e.name, "History") }))
    .filter((p) => fs.existsSync(p.file));
}

const toChrome = (ms) => Math.round((ms + 11644473600000) * 1000);

export function chromiumConnector({ id, name, catalog, root, order = 31 }) {
  return {
    id,
    name,
    catalog,
    kind: "Browsing",
    unit: "site-days",
    window: 90,
    order,
    reads: ["Pages you visited and their titles", "When you visited them", "Every browser profile", "Grouped by site and day"],
    never: ["Never reads passwords, cookies, or saved cards", "Never writes to the browser"],

    async detect() {
      const p = probe(root);
      if (p === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
      const ps = profiles(root);
      if (p === "missing" || !ps.length) return { state: "not_found", detail: `No ${name} history on this Mac` };
      return { state: "available", detail: `${ps.length} profile${ps.length === 1 ? "" : "s"}` };
    },

    async sync(ctx) {
      const cur = ctx.cursor?.profiles || {};
      const next = { ...cur };
      let bytes = 0,
        total = 0;
      for (const prof of profiles(root)) {
        bytes += fileSize(prof.file, prof.file + "-wal");
        const last = cur[prof.name] || 0;
        const from = last ? Math.max(ctx.since, startOfDay(last)) : ctx.since;
        let visits;
        try {
          visits = withDb(
            prof.file,
            (db) =>
              db
                .prepare(
                  `SELECT v.visit_time / 1000 - 11644473600000 t, u.url, u.title FROM visits v JOIN urls u ON u.id = v.url
                   WHERE v.visit_time >= ? AND (v.transition & 255) NOT IN (3, 4) ORDER BY v.visit_time`,
                )
                .all(BigInt(toChrome(from)))
                .map((r) => ({ ts: Number(r.t), url: r.url, title: r.title })),
            { copy: true },
          );
        } catch (e) {
          ctx.log(`skip profile ${prof.name}: ${e.message}`);
          continue;
        }
        // Keep ext_ids stable per profile so two profiles on one day don't overwrite each other.
        const items = groupVisitsByDomainDay(visits, { prefix: `${prof.name}:`, browser: name });
        for (const it of items) it.meta.profile = prof.name;
        upsertChunked(ctx, items);
        total += visits.length;
        next[prof.name] = visits.reduce((m, v) => Math.max(m, v.ts || 0), last);
      }
      ctx.setCursor({ profiles: next });
      ctx.setSourceBytes(bytes);
      ctx.log(`${total} visits read`);
    },
  };
}
