// Names a place without asking anyone: coordinates, airport codes and city names looked up in the
// lists in ./geo. Nothing here goes online, so where they were never leaves this Mac.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "geo");
const rows = (file) => fs.readFileSync(path.join(dir, file), "utf8").split("\n").filter((l) => l && l[0] !== "#").map((l) => l.split("\t"));
const plain = (s) => String(s || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

let data = null;
function load() {
  if (data) return data;
  const cities = rows("cities.tsv").map(([city, cc, lat, lon, people, zone]) => ({ city, cc, lat: +lat, lon: +lon, people: +people, zone }));
  const names = new Map(); // biggest city of that name: the list is sorted by size
  const cells = new Map();
  const zones = new Map();
  for (const c of cities) {
    const k = plain(c.city);
    if (!names.has(k)) names.set(k, c);
    if (!zones.has(c.zone)) zones.set(c.zone, c.cc);
    const cell = `${Math.floor(c.lat)},${Math.floor(c.lon)}`;
    (cells.get(cell) || cells.set(cell, []).get(cell)).push(c);
  }
  data = { names, cells, zones, airports: new Map(), ports: [] };
  for (const [code, city, cc, lat, lon] of rows("airports.tsv")) {
    const a = { city, cc, lat: +lat, lon: +lon, zone: near(+lat, +lon, cc)?.zone };
    if (!a.zone) continue;
    data.airports.set(code, a);
    data.ports.push(a);
  }
  return data;
}

export function distance(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** The city people would say they were in: close by, and a big one reaches further than a suburb. */
function near(lat, lon, cc = null) {
  const { cells } = load();
  for (const reach of [1, 4]) {
    let best = null;
    for (let y = -reach; y <= reach; y++)
      for (let x = -reach; x <= reach; x++)
        for (const c of cells.get(`${Math.floor(lat) + y},${((Math.floor(lon) + x + 540) % 360) - 180}`) || []) {
          if (cc && c.cc !== cc) continue;
          const score = Math.max(5, distance({ lat, lon }, c)) / Math.sqrt(c.people);
          if (!best || score < best.score) best = { c, score };
        }
    if (best) return best.c;
  }
  return null;
}

/** { city, cc, lat, lon, zone } for a point on the map, or null far from anywhere. */
export function placeAt(lat, lon) {
  const { ports } = load();
  const port = ports.find((a) => Math.abs(a.lat - lat) < 0.05 && Math.abs(a.lon - lon) < 0.06);
  const c = port || near(lat, lon);
  return c && { city: c.city, cc: c.cc, zone: c.zone, lat, lon };
}

const asPlace = (c) => c && { city: c.city, cc: c.cc, zone: c.zone, lat: c.lat, lon: c.lon };
export const airport = (code) => asPlace(load().airports.get(code));

/** A city by name, when it is big enough that the name alone means it. */
export function cityNamed(name, min = 100_000) {
  const c = load().names.get(plain(name).replace(/^(new york) city$/, "$1"));
  return c && c.people >= min ? asPlace(c) : null;
}

/** The city in an address, read from the end: "12 Rua Augusta, Baixa, Lisbon". */
export function cityIn(address) {
  for (const part of String(address || "").split(/[,\n]/).reverse()) {
    const c = cityNamed(part.replace(/\b\d[\d-]*\b/g, " "));
    if (c) return c;
  }
  return null;
}

/** The city a title is about: "Trip to Abu Dhabi", "Lisbon house swap". */
export function cityInTitle(title) {
  const words = String(title || "").split(/[^\p{L}'’.-]+/u).filter(Boolean);
  const from = words.findLastIndex((w) => /^(to|in)$/i.test(w)) + 1;
  for (const [start, min] of from ? [[from, 50_000], [0, 300_000]] : [[0, 300_000]])
    for (let i = start; i < (min === 50_000 ? start + 1 : words.length); i++)
      for (let n = 3; n > 0; n--) {
        const w = words.slice(i, i + n);
        const c = w.length === n && /^\p{Lu}/u.test(w[0]) && cityNamed(w.join(" "), min);
        if (c) return c;
      }
  return null;
}

const region = new Intl.DisplayNames(["en"], { type: "region" });
export const countryName = (cc) => (cc ? region.of(cc) : null);
/** The country a time zone belongs to, or null for zones that aren't a place. */
export const countryOfZone = (zone) => load().zones.get(zone) || null;
