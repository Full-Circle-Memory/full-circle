// The one SQLite store. Items are normalized across sources and indexed with FTS5.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { loadDevice } from "./device.mjs";
import { connector } from "./registry.mjs";

/**
 * Sources whose data lives in a cloud account (iCloud, Bee, WhatsApp linked device, a shared
 * git remote). The same (source, ext_id) on two Macs is the same thing, so it shows once with
 * both device chips. Everything else (coding sessions, browsing, files) is per Mac.
 */
export const SHARED_SOURCES = new Set(["imessage", "notes", "reminders", "calendar", "contacts", "calls", "photos", "whatsapp", "bee", "git", "voicememos", "books", "podcasts", "slack", "spark", "lunchmoney", "health"]);

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 8000;
PRAGMA synchronous = NORMAL;
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  state TEXT,            -- available | needs_permission | not_found | needs_setup | error
  state_detail TEXT,
  cursor TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  source_bytes INTEGER,  -- size of the source data on disk, when knowable
  last_sync_at INTEGER,
  last_sync_ms INTEGER,
  last_added INTEGER,
  last_error TEXT,
  syncing INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  device TEXT NOT NULL,         -- origin device id (devices.id)
  source TEXT NOT NULL,
  ext_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  ts INTEGER NOT NULL,          -- ms since epoch
  people TEXT NOT NULL DEFAULT '',  -- comma separated display names
  meta TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL,
  UNIQUE (device, source, ext_id)
);

CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
  title, body, people, content='items', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS items_ai AFTER INSERT ON items BEGIN
  INSERT INTO items_fts(rowid, title, body, people) VALUES (new.id, new.title, new.body, new.people);
END;
CREATE TRIGGER IF NOT EXISTS items_ad AFTER DELETE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, body, people) VALUES ('delete', old.id, old.title, old.body, old.people);
END;
CREATE TRIGGER IF NOT EXISTS items_au AFTER UPDATE ON items BEGIN
  INSERT INTO items_fts(items_fts, rowid, title, body, people) VALUES ('delete', old.id, old.title, old.body, old.people);
  INSERT INTO items_fts(rowid, title, body, people) VALUES (new.id, new.title, new.body, new.people);
END;
-- Sign-in for AIs on the web (oauth.mjs). Codes and tokens are kept as SHA-256 hashes only.
CREATE TABLE IF NOT EXISTS oauth_clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,  -- JSON list, every one on the allowlist
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  sources TEXT NOT NULL,        -- JSON list the owner picked
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,           -- access | refresh
  grant_id TEXT NOT NULL,       -- one sign-in; revoking it kills every token it ever made
  client_id TEXT NOT NULL,
  ai_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  parent TEXT,                  -- the refresh token this pair was traded for
  replaced_at INTEGER           -- refresh tokens rotate; an old one used again ends the grant
);
CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT 'mac',
  model TEXT,
  self INTEGER NOT NULL DEFAULT 0,
  url TEXT,                     -- peer sync URL on the tailnet (peers only)
  token TEXT,                   -- shared pairing secret (peers only)
  paired_at INTEGER,
  last_seen INTEGER,
  last_pull_at INTEGER,
  last_error TEXT,
  cursor TEXT,                  -- "updated_at:id" of the last item pulled from this peer
  pulled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ais (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  client TEXT NOT NULL,         -- claudedesktop | claudecode | cursor | other (claude: older links)
  token TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  first_call_at INTEGER,
  last_call_at INTEGER,
  client_info TEXT
);
CREATE TABLE IF NOT EXISTS access (
  ai_id TEXT NOT NULL,
  source TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('full','sum','off')),
  PRIMARY KEY (ai_id, source)
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  ai_id TEXT,
  tool TEXT NOT NULL,
  query TEXT,
  source TEXT,
  level TEXT,
  result TEXT,
  count INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS activity_ts ON activity (ts DESC);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  cli TEXT NOT NULL,            -- claude | codex
  session TEXT,                 -- the CLI's own session id, so the next turn resumes it
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  text TEXT NOT NULL,
  sources TEXT,                 -- JSON array of source ids the answer read
  error TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages (chat_id, id);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, source TEXT NOT NULL, added INTEGER, ms INTEGER, error TEXT
);
`;

const INDEXES = `
CREATE INDEX IF NOT EXISTS items_source_ts ON items (source, ts DESC);
CREATE INDEX IF NOT EXISTS items_ts ON items (ts DESC);
CREATE INDEX IF NOT EXISTS items_device_upd ON items (device, updated_at, id);
CREATE INDEX IF NOT EXISTS items_source_ext ON items (source, ext_id);
`;
const TRIGGERS = SCHEMA.slice(SCHEMA.indexOf("CREATE TRIGGER IF NOT EXISTS items_ai"), SCHEMA.indexOf("CREATE TABLE IF NOT EXISTS devices"));

/** v1 stores had no device column and UNIQUE(source, ext_id). Rebuild in place, ids kept. */
function migrate(db, selfId) {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'items'").get()?.sql || "";
  if (sql.includes("device")) return;
  db.exec("BEGIN");
  try {
    db.exec(`DROP TRIGGER IF EXISTS items_ai; DROP TRIGGER IF EXISTS items_ad; DROP TRIGGER IF EXISTS items_au;
      ALTER TABLE items RENAME TO items_v1;
      DROP INDEX IF EXISTS items_source_ts; DROP INDEX IF EXISTS items_ts;`);
    db.exec(SCHEMA.slice(SCHEMA.indexOf("CREATE TABLE IF NOT EXISTS items ("), SCHEMA.indexOf("CREATE VIRTUAL TABLE")));
    db.prepare(`INSERT INTO items(id, device, source, ext_id, kind, title, body, ts, people, meta, updated_at)
      SELECT id, ?, source, ext_id, kind, title, body, ts, people, meta, updated_at FROM items_v1`).run(selfId);
    db.exec("DROP TABLE items_v1;");
    db.exec(TRIGGERS);
    db.exec("INSERT INTO items_fts(items_fts) VALUES('rebuild');");
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function openStore(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const device = loadDevice(dir);
  const db = new DatabaseSync(path.join(dir, "context.db"));
  // Fresh store: full schema. Old store: everything but the items table first, then migrate.
  const old = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'items'").get()?.sql;
  if (old && !old.includes("device")) {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 8000;");
    migrate(db, device.id);
  }
  db.exec(SCHEMA);
  db.exec(INDEXES);
  // Which AI wrote each chat answer, so a chat that switched AIs mid-way can label every answer.
  if (!db.prepare("PRAGMA table_info(chat_messages)").all().some((c) => c.name === "cli")) db.exec("ALTER TABLE chat_messages ADD COLUMN cli TEXT");
  // An AI on the web signs in with OAuth and only reads the sources picked for it (the access table).
  if (!db.prepare("PRAGMA table_info(ais)").all().some((c) => c.name === "remote")) db.exec("ALTER TABLE ais ADD COLUMN remote INTEGER NOT NULL DEFAULT 0");
  if (!db.prepare("PRAGMA table_info(oauth_tokens)").all().some((c) => c.name === "parent")) db.exec("ALTER TABLE oauth_tokens ADD COLUMN parent TEXT");
  db.prepare(`INSERT INTO devices(id, name, icon, model, self, last_seen) VALUES(?, ?, ?, ?, 1, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon, model = excluded.model, self = 1, last_seen = excluded.last_seen`).run(
    device.id, device.name, device.icon, device.model || null, Date.now());
  const q = (sql) => {
    const st = db.prepare(sql);
    return st;
  };
  const cached = new Map();
  const prep = (sql) => {
    let s = cached.get(sql);
    if (!s) cached.set(sql, (s = db.prepare(sql)));
    return s;
  };

  const SHARED_IN = [...SHARED_SOURCES].map((s) => `'${s}'`).join(",");
  /** Collapse true duplicates (same shared item seen on two Macs) into one row with every device. */
  const collapse = (rows) => {
    const out = [];
    const seen = new Map();
    for (const r of rows) {
      const key = SHARED_SOURCES.has(r.source) ? `${r.source}\u0000${r.ext_id}` : `#${r.id}`;
      const hit = seen.get(key);
      if (hit) {
        if (!hit.devices.includes(r.device)) hit.devices.push(r.device);
        continue;
      }
      const o = { ...r, devices: [r.device] };
      seen.set(key, o);
      out.push(o);
    }
    return out;
  };
  const devWhere = (devices, col = "device") => (devices?.length ? ` AND ${col} IN (${devices.map(() => "?").join(",")})` : "");

  const store = {
    db,
    dir,
    prep,
    /** This Mac. Re-read so a rename in Settings shows up everywhere. */
    get device() {
      return { ...device, ...prep("SELECT name, icon FROM devices WHERE id = ?").get(device.id) };
    },
    deviceId: device.id,
    devices() {
      return prep("SELECT * FROM devices ORDER BY self DESC, paired_at").all();
    },
    deviceName(id) {
      return prep("SELECT name FROM devices WHERE id = ?").get(id)?.name || "Unknown Mac";
    },
    collapse,
    tx(fn) {
      db.exec("BEGIN");
      try {
        const r = fn();
        db.exec("COMMIT");
        return r;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },

    /* settings */
    getSetting(key, fallback) {
      const r = prep("SELECT value FROM settings WHERE key = ?").get(key);
      return r ? JSON.parse(r.value) : fallback;
    },
    setSetting(key, value) {
      prep("INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
    },

    /* sources */
    source(id) {
      let r = prep("SELECT * FROM sources WHERE id = ?").get(id);
      if (!r) {
        // Sensitive sources (Messages, Mail, Notes, Photos...) start off: the user opts in.
        prep("INSERT INTO sources(id, enabled) VALUES(?, ?)").run(id, connector(id)?.sensitive ? 0 : 1);
        r = prep("SELECT * FROM sources WHERE id = ?").get(id);
      }
      return { ...r, config: JSON.parse(r.config || "{}") };
    },
    updateSource(id, patch) {
      store.source(id);
      const keys = Object.keys(patch);
      if (!keys.length) return;
      const vals = keys.map((k) => (k === "config" ? JSON.stringify(patch[k]) : patch[k]));
      prep(`UPDATE sources SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...vals, id);
    },
    sourceCounts() {
      // Shared items count once even when two Macs both indexed them.
      const rows = prep(`SELECT source, COUNT(DISTINCT CASE WHEN source IN (${SHARED_IN}) THEN ext_id ELSE device || ':' || ext_id END) n,
        SUM(CASE WHEN device = ? THEN LENGTH(title) + LENGTH(body) ELSE 0 END) bytes, MAX(ts) latest, MIN(ts) earliest FROM items GROUP BY source`).all(device.id);
      return Object.fromEntries(rows.map((r) => [r.source, r]));
    },
    /** Item counts per device per source, for the Devices page. */
    deviceCounts() {
      return prep("SELECT device, source, COUNT(*) n, MAX(ts) latest FROM items GROUP BY device, source").all();
    },
    kindCounts(source) {
      return prep("SELECT kind, COUNT(*) n FROM items WHERE source = ? GROUP BY kind ORDER BY n DESC").all(source);
    },

    /* items */
    /** Upsert items for one source. `dev` is the origin device (this Mac unless pulled from a peer). */
    upsertItems(source, items, dev = device.id) {
      const now = Date.now();
      const ins = prep(`INSERT INTO items(device, source, ext_id, kind, title, body, ts, people, meta, updated_at)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(device, source, ext_id) DO UPDATE SET kind = excluded.kind, title = excluded.title, body = excluded.body,
          ts = excluded.ts, people = excluded.people, meta = excluded.meta, updated_at = excluded.updated_at
        WHERE items.title IS NOT excluded.title OR items.body IS NOT excluded.body OR items.ts IS NOT excluded.ts
          OR items.people IS NOT excluded.people OR items.meta IS NOT excluded.meta`);
      const exists = prep("SELECT 1 FROM items WHERE device = ? AND source = ? AND ext_id = ?");
      let added = 0;
      store.tx(() => {
        for (const it of items) {
          if (!it || it.ext_id == null || !Number.isFinite(it.ts)) continue;
          const isNew = !exists.get(dev, source, String(it.ext_id));
          ins.run(
            dev,
            source,
            String(it.ext_id),
            it.kind || "item",
            clip(it.title || "", 500),
            clip(it.body || "", 200_000),
            Math.round(it.ts),
            Array.isArray(it.people) ? [...new Set(it.people.filter(Boolean))].join(", ") : it.people || "",
            JSON.stringify(it.meta || {}),
            // Pulled items keep the origin's updated_at so cursors stay meaningful.
            dev === device.id ? now : it.updated_at || now,
          );
          if (isNew) added++;
        }
      });
      return added;
    },
    deleteSourceItems(source) {
      prep("DELETE FROM items WHERE source = ? AND device = ?").run(source, device.id);
    },
    recent(source, n = 20, before, { devices } = {}) {
      const rows = prep(`SELECT * FROM items WHERE source = ? AND ts < ?${devWhere(devices)} ORDER BY ts DESC LIMIT ?`).all(
        source,
        before ?? Date.now() + 366 * 864e5,
        ...(devices || []),
        n * 2,
      );
      return collapse(rows).slice(0, n).map(rowOut);
    },
    range(from, to, sources, { devices } = {}) {
      const rows = prep(`SELECT * FROM items WHERE ts >= ? AND ts < ?${devWhere(devices)}${sources ? ` AND source IN (${sources.map(() => "?").join(",")})` : ""} ORDER BY ts ASC LIMIT 3000`).all(from, to, ...(devices || []), ...(sources || []));
      return collapse(rows).map(rowOut);
    },
    /** sources limits what is matched at all. loose: when no item has every word, take items with any of them. */
    search(query, { sources, since, until, limit = 20, devices, loose = true } = {}) {
      let match = ftsQuery(query);
      if (!match) return [];
      const run = (m) => prep(`SELECT items.*, bm25(items_fts, 4.0, 1.0, 2.0) AS score,
          snippet(items_fts, 1, '[[', ']]', ' … ', 24) AS snip
        FROM items_fts JOIN items ON items.id = items_fts.rowid
        WHERE items_fts MATCH ? AND items.ts >= ? AND items.ts < ?${devWhere(devices, "items.device")}${sources ? ` AND items.source IN (${sources.map(() => "?").join(",")})` : ""}
        ORDER BY score LIMIT 400`).all(m, since ?? 0, until ?? 8.64e15, ...(devices || []), ...(sources || []));
      let rows = run(match);
      if (loose && !rows.length && match.includes(" AND ")) rows = run(match.replaceAll(" AND ", " OR "));
      // Blend relevance with recency so last week's chat beats a 2019 note at equal relevance.
      const now = Date.now();
      const scored = collapse(rows)
        .map((r) => ({ r, s: -r.score * (1 + 0.6 * Math.exp(-(now - r.ts) / (30 * 864e5))) }))
        .sort((a, b) => b.s - a.s)
        .slice(0, limit);
      return scored.map(({ r }) => ({ ...rowOut(r), snippet: r.snip }));
    },
    people(name, limit = 30, sources = null) {
      const like = `%${name}%`;
      return collapse(prep(`SELECT * FROM items WHERE (people LIKE ? OR (source = 'contacts' AND title LIKE ?))${sources ? ` AND source IN (${sources.map(() => "?").join(",")})` : ""} ORDER BY ts DESC LIMIT ?`).all(like, like, ...(sources || []), limit * 2))
        .slice(0, limit)
        .map(rowOut);
    },
    totals() {
      return prep("SELECT COUNT(*) n, COALESCE(SUM(LENGTH(title) + LENGTH(body)), 0) bytes FROM items").get();
    },
    item(id) {
      const r = prep("SELECT * FROM items WHERE id = ?").get(Number(id));
      if (!r) return null;
      const out = rowOut(r);
      out.devices = SHARED_SOURCES.has(r.source)
        ? prep("SELECT DISTINCT device FROM items WHERE source = ? AND ext_id = ?").all(r.source, r.ext_id).map((x) => x.device)
        : [r.device];
      return out;
    },

    /* cache */
    cacheGet(key, maxAgeMs = Infinity) {
      const r = prep("SELECT value, created_at FROM cache WHERE key = ?").get(key);
      if (!r || Date.now() - r.created_at > maxAgeMs) return null;
      return JSON.parse(r.value);
    },
    cacheSet(key, value) {
      prep("INSERT INTO cache(key, value, created_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at").run(
        key,
        JSON.stringify(value),
        Date.now(),
      );
    },

    /* activity */
    logActivity(a) {
      prep("INSERT INTO activity(ts, ai_id, tool, query, source, level, result, count, blocked) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        Date.now(),
        a.ai_id ?? null,
        a.tool,
        a.query ?? null,
        a.source ?? null,
        a.level ?? null,
        a.result ?? null,
        a.count ?? 0,
        a.blocked ? 1 : 0,
      );
    },
    activity({ limit = 100, ai, source } = {}) {
      let sql = "SELECT * FROM activity WHERE 1=1";
      const args = [];
      if (ai) (sql += " AND ai_id = ?"), args.push(ai);
      if (source) (sql += " AND source = ?"), args.push(source);
      sql += " ORDER BY ts DESC LIMIT ?";
      args.push(limit);
      return prep(sql).all(...args);
    },

    /**
     * Delete the index so it can't be read back from the file: rows, the FTS index, activity,
     * caches (transcripts, captions), sync logs and every cursor. secure_delete
     * zeroes freed pages, VACUUM rebuilds the file, and the WAL is checkpointed and truncated.
     * all: also AIs, their access, paired Macs and source settings; sources are switched off.
     */
    wipe({ all = false } = {}) {
      db.exec("PRAGMA secure_delete = ON;");
      store.tx(() => {
        db.exec(`DELETE FROM items; DELETE FROM activity; DELETE FROM cache; DELETE FROM sync_log; DELETE FROM chats; DELETE FROM chat_messages;
          UPDATE sources SET cursor = NULL, last_sync_at = NULL, last_sync_ms = NULL, last_added = NULL, last_error = NULL, source_bytes = NULL;
          UPDATE devices SET cursor = NULL, pulled = 0 WHERE self = 0;`);
        db.exec("INSERT INTO items_fts(items_fts) VALUES('delete-all');");
        // The knowledge graph is built from the items, so it goes with them.
        for (const t of ["kg_mentions", "kg_rels", "kg_edges", "kg_item_areas", "kg_items", "kg_areas", "kg_entities"]) {
          if (prep("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t)) db.exec(`DELETE FROM ${t};`);
        }
        if (all) {
          db.exec(`DELETE FROM ais; DELETE FROM access; DELETE FROM oauth_tokens; DELETE FROM oauth_codes; DELETE FROM oauth_clients; DELETE FROM devices WHERE self = 0;
            UPDATE sources SET enabled = 0, config = '{}', state = NULL, state_detail = NULL;
            DELETE FROM settings WHERE key IN ('public_url', 'remote_url');`);
        }
      });
      db.exec("INSERT INTO items_fts(items_fts) VALUES('rebuild');");
      db.exec("VACUUM;");
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    },
  };
  return store;
}

function clip(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n) : s;
}

function rowOut(r) {
  const { score, snip, ...rest } = r;
  return { ...rest, devices: r.devices || [r.device], meta: typeof r.meta === "string" ? JSON.parse(r.meta || "{}") : r.meta || {} };
}

/** Turn free text into a safe FTS5 query: quoted terms, prefix match on the last word, OR-joined fallback. */
export function ftsQuery(q) {
  const words = String(q || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s@.'-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter((w) => w && !STOP.has(w));
  if (!words.length) return "";
  const terms = words.map((w, i) => `"${w.replace(/"/g, "")}"${i === words.length - 1 && w.length > 2 ? "*" : ""}`);
  // Every word must match when the query is short; otherwise any word, ranked by bm25.
  return words.length <= 3 ? terms.join(" AND ") : terms.join(" OR ");
}
const STOP = new Set("a an and are as at be by did do does for from had has have how i in is it me my of on or so that the to was we what when where which who why will with you your about".split(" "));
