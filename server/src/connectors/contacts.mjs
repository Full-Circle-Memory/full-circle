// Contacts from the local AddressBook databases (iCloud, Google, and on-Mac cards). Read-only.
import path from "node:path";
import { LIB, PermissionError, appleTime, fileSize, probe } from "../util.mjs";
import { addressBookFiles, readContacts } from "../contactbook.mjs";
import { chunked } from "./_chat.mjs";

const ROOT = path.join(LIB, "Application Support/AddressBook");

function birthday(v) {
  const ms = appleTime(v);
  if (!ms) return "";
  // Stored as midnight GMT on the date (year 1604 when unknown).
  const d = new Date(ms);
  const opts = { month: "long", day: "numeric", timeZone: "UTC" };
  if (d.getUTCFullYear() > 1700) opts.year = "numeric";
  return d.toLocaleDateString("en-US", opts);
}

export default {
  id: "contacts",
  name: "Contacts",
  catalog: "contacts",
  kind: "People",
  unit: "contacts",
  order: 12,
  reads: ["Names, companies, and job titles", "Phone numbers and email addresses", "Birthdays and contact notes"],
  never: ["Never adds, edits, or deletes contacts"],

  async detect() {
    const s = probe(ROOT);
    if (s === "denied") return { state: "needs_permission", detail: "Needs Full Disk Access" };
    const files = addressBookFiles();
    if (s === "missing" || !files.length) return { state: "not_found", detail: "No contacts on this Mac" };
    if (files.every((f) => probe(f) === "denied")) return { state: "needs_permission", detail: "Needs Full Disk Access" };
    return { state: "available", detail: `${files.length} address book${files.length === 1 ? "" : "s"}` };
  },

  async sync(ctx) {
    const files = addressBookFiles();
    if (files.length && files.every((f) => probe(f) === "denied")) throw new PermissionError();
    ctx.setSourceBytes(fileSize(...files.flatMap((f) => [f, f + "-wal"])));
    const people = readContacts();
    const items = people.map((p) => {
      const bday = birthday(p.birthday);
      const lines = [
        p.name,
        p.nick && `Nickname: ${p.nick}`,
        (p.job || p.org) && [p.job, p.org].filter(Boolean).join(" at "),
        p.phones.length && `Phone: ${p.phones.join(", ")}`,
        p.emails.length && `Email: ${p.emails.join(", ")}`,
        bday && `Birthday: ${bday}`,
        p.note && `Notes: ${p.note}`,
      ].filter(Boolean);
      return {
        ext_id: p.id,
        kind: "contact",
        title: p.name,
        body: lines.join("\n"),
        ts: appleTime(p.modified) || 978307200000,
        people: [p.name],
        meta: { org: p.org || null, job: p.job || null, phones: p.phones.length, emails: p.emails.length, birthday: bday || null },
      };
    });
    for (const part of chunked(items)) ctx.upsert(part);
  },
};
