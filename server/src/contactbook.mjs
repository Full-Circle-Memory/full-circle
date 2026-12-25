// Handle → name lookup built from the local Contacts databases. Shared by Messages, WhatsApp, Calls.
import fs from "node:fs";
import path from "node:path";
import { LIB, normHandle, openReadonly, tableExists } from "./util.mjs";

const ROOT = path.join(LIB, "Application Support/AddressBook");
let cache = { at: 0, map: null };

export function addressBookFiles() {
  const out = [];
  const main = path.join(ROOT, "AddressBook-v22.abcddb");
  if (fs.existsSync(main)) out.push(main);
  try {
    for (const s of fs.readdirSync(path.join(ROOT, "Sources"))) {
      const f = path.join(ROOT, "Sources", s, "AddressBook-v22.abcddb");
      if (fs.existsSync(f)) out.push(f);
    }
  } catch {}
  return out;
}

/** Every contact record across all address books: { id, name, org, phones[], emails[], note, birthday, modified }. */
export function readContacts() {
  const people = new Map();
  for (const f of addressBookFiles()) {
    let db;
    try {
      db = openReadonly(f);
    } catch {
      continue;
    }
    try {
      if (!tableExists(db, "ZABCDRECORD")) continue;
      const recs = db
        .prepare(
          `SELECT Z_PK pk, ZUNIQUEID uid, ZFIRSTNAME first, ZLASTNAME last, ZNICKNAME nick, ZORGANIZATION org, ZJOBTITLE job,
            ZBIRTHDAY bday, ZMODIFICATIONDATE mod, ZCREATIONDATE created
           FROM ZABCDRECORD WHERE ZFIRSTNAME IS NOT NULL OR ZLASTNAME IS NOT NULL OR ZORGANIZATION IS NOT NULL`,
        )
        .all();
      const phones = groupBy(db.prepare("SELECT ZOWNER o, ZFULLNUMBER v FROM ZABCDPHONENUMBER").all());
      const emails = groupBy(db.prepare("SELECT ZOWNER o, ZADDRESS v FROM ZABCDEMAILADDRESS").all());
      const notes = tableExists(db, "ZABCDNOTE") ? groupBy(db.prepare("SELECT ZCONTACT o, ZTEXT v FROM ZABCDNOTE").all()) : new Map();
      for (const r of recs) {
        const name = [r.first, r.last].filter(Boolean).join(" ") || r.org;
        if (!name) continue;
        const key = r.uid || `${f}:${r.pk}`;
        const prev = people.get(name.toLowerCase());
        const rec = {
          id: key,
          name,
          nick: r.nick || "",
          org: r.org && r.org !== name ? r.org : "",
          job: r.job || "",
          phones: phones.get(r.pk) || [],
          emails: emails.get(r.pk) || [],
          note: (notes.get(r.pk) || []).join("\n"),
          birthday: r.bday,
          modified: r.mod || r.created,
        };
        if (prev) {
          prev.phones = [...new Set([...prev.phones, ...rec.phones])];
          prev.emails = [...new Set([...prev.emails, ...rec.emails])];
          prev.org ||= rec.org;
          prev.note ||= rec.note;
        } else people.set(name.toLowerCase(), rec);
      }
    } finally {
      db.close();
    }
  }
  return [...people.values()];
}

/** Map of normalized phone/email → display name. Cached for 10 minutes. */
export function contactMap() {
  if (cache.map && Date.now() - cache.at < 10 * 60_000) return cache.map;
  const map = new Map();
  try {
    for (const p of readContacts()) {
      for (const h of [...p.phones, ...p.emails]) {
        const k = normHandle(h);
        if (k && !map.has(k)) map.set(k, p.name);
      }
    }
  } catch {}
  cache = { at: Date.now(), map };
  return map;
}

export function nameFor(handle) {
  if (!handle) return "";
  return contactMap().get(normHandle(handle)) || prettyHandle(handle);
}

export function prettyHandle(h) {
  h = String(h).replace(/@s\.whatsapp\.net$|@c\.us$/, "");
  const d = h.replace(/\D/g, "");
  if (!h.includes("@") && d.length === 11 && d.startsWith("1")) return `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  if (!h.includes("@") && d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  return h;
}

function groupBy(rows) {
  const m = new Map();
  for (const r of rows) {
    if (r.v == null) continue;
    if (!m.has(r.o)) m.set(r.o, []);
    m.get(r.o).push(String(r.v));
  }
  return m;
}
