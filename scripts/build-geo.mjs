// Rebuilds server/src/geo/*.tsv, the offline list the location source uses to name a place.
// Get the two inputs first, then: node scripts/build-geo.mjs cities15000.txt airports.csv
//   https://download.geonames.org/export/dump/cities15000.zip   (GeoNames, CC BY 4.0)
//   https://davidmegginson.github.io/ourairports-data/airports.csv   (OurAirports, public domain)
import fs from "node:fs";
import path from "node:path";

const [cities, airports] = process.argv.slice(2);
const out = path.join(import.meta.dirname, "../server/src/geo");
const n2 = (v) => Number(v).toFixed(2);

const c = fs
  .readFileSync(cities, "utf8")
  .split("\n")
  .map((l) => l.split("\t"))
  .filter((f) => f.length > 17 && Number(f[14]) >= 20000 && !["PPLX", "PPLH", "PPLQ"].includes(f[7]))
  .sort((a, b) => b[14] - a[14])
  .map((f) => [f[1].replace(/^New York City$/, "New York"), f[8], n2(f[4]), n2(f[5]), f[14], f[17]].join("\t"));
fs.writeFileSync(path.join(out, "cities.tsv"), `# GeoNames, geonames.org, CC BY 4.0. name, country, lat, lon, people, time zone\n${c.join("\n")}\n`);

const csv = (l) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1].replace(/^"|"$/g, "").replaceAll('""', '"'));
const [head, ...rows] = fs.readFileSync(airports, "utf8").split("\n");
const at = Object.fromEntries(csv(head).map((k, i) => [k, i]));
const a = rows
  .map(csv)
  .filter((f) => /^(large|medium)_airport$/.test(f[at.type]) && f[at.scheduled_service] === "yes" && /^[A-Z]{3}$/.test(f[at.iata_code]) && f[at.municipality])
  .sort((x, y) => (x[at.iata_code] < y[at.iata_code] ? -1 : 1))
  .map((f) => [f[at.iata_code], f[at.municipality].replace(/\s*\(.*\)|\/.*$|,.*$/g, "").trim(), f[at.iso_country], n2(f[at.latitude_deg]), n2(f[at.longitude_deg])].join("\t"));
fs.writeFileSync(path.join(out, "airports.tsv"), `# OurAirports, public domain. code, city, country, lat, lon\n${a.join("\n")}\n`);
console.log(c.length, "cities,", a.length, "airports");
