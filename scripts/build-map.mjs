// Rebuilds app/src/one-context/live/world.json, the offline map behind the Places widget.
// Get the three inputs first, then: node scripts/build-map.mjs countries-50m.json states.json lakes.json
//   https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json
//   https://github.com/nvkelso/natural-earth-vector, geojson/ne_50m_admin_1_states_provinces_lines.geojson and ne_50m_lakes.geojson
// All three are Natural Earth, public domain.
import fs from "node:fs";
import path from "node:path";

const [topo, states, lakes] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const PER = 100; // steps in a degree, about a kilometer each
const CLOSE = 0.012; // degrees a point can be off before it is kept

/** Leave out points that sit on the line between their neighbors. */
function thin(pts) {
  const keep = new Set([0, pts.length - 1]);
  const todo = [[0, pts.length - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const [[x, y], [x2, y2]] = [pts[a], pts[b]];
    const len = Math.hypot(x2 - x, y2 - y);
    let far = CLOSE;
    let at = 0;
    for (let i = a + 1; i < b; i++) {
      const d = len ? Math.abs((x2 - x) * (y - pts[i][1]) - (x - pts[i][0]) * (y2 - y)) / len : Math.hypot(pts[i][0] - x, pts[i][1] - y);
      if (d > far) [far, at] = [d, i];
    }
    if (at) {
      keep.add(at);
      todo.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep.has(i));
}
/** Steps from point to point as letters: small steps take one, bigger ones more (Google's polyline format). */
function pack(pts) {
  let out = "";
  const last = [0, 0];
  for (const p of pts)
    for (const k of [0, 1]) {
      const v = Math.round(p[k] * PER);
      let n = (v - last[k]) << 1;
      last[k] = v;
      if (n < 0) n = ~n;
      for (; n >= 32; n >>= 5) out += String.fromCharCode((32 | (n & 31)) + 63);
      out += String.fromCharCode(n + 63);
    }
  return out;
}
/** Past the date line the longitude jumps from 180 to -180. Keep counting instead, so the line doesn't cross the whole map. */
const across = (r) => {
  let turn = 0;
  return r.map(([x, y], i) => {
    if (i && Math.abs(x - r[i - 1][0]) > 180) turn += x < r[i - 1][0] ? 360 : -360;
    return [x + turn, y];
  });
};
const area = (r) => Math.abs(r.reduce((a, [x, y], i) => a + x * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * y, 0) / 2);
const south = (r) => r.every(([, y]) => y < -60);
const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);

const { scale, translate } = topo.transform;
const arcs = topo.arcs.map((a) => {
  let x = 0;
  let y = 0;
  return a.map(([dx, dy]) => [(x += dx) * scale[0] + translate[0], (y += dy) * scale[1] + translate[1]]);
});
const ring = (ids) => ids.flatMap((i, n) => (i < 0 ? arcs[~i].toReversed() : arcs[i]).slice(n ? 1 : 0));
const shapes = (o) => o.geometries.flatMap((g) => (g.type === "Polygon" ? [g.arcs] : g.type === "MultiPolygon" ? g.arcs : []));

const land = shapes(topo.objects.land).flat().map(ring).map(across).filter((r) => area(r) > 0.004 && !south(r));
const used = new Map();
for (const s of topo.objects.countries.geometries) for (const i of new Set((s.arcs || []).flat(3).map((i) => (i < 0 ? ~i : i)))) used.set(i, (used.get(i) || 0) + 1);
const borders = [...used].filter(([, n]) => n > 1).map(([i]) => across(arcs[i]));
const inner = states.features.flatMap((f) => (f.geometry?.type === "LineString" ? [f.geometry.coordinates] : f.geometry?.coordinates || []));
const water = lakes.features.flatMap((f) => polys(f.geometry).map((p) => p[0])).filter((r) => area(r) > 0.4);

const lists = { land, water, borders, states: inner };
const json = Object.fromEntries(Object.entries(lists).map(([k, l]) => [k, l.map((r) => pack(thin(r)))]));
const file = path.join(import.meta.dirname, "../app/src/one-context/live/world.json");
fs.writeFileSync(file, JSON.stringify({ from: "Natural Earth, naturalearthdata.com, public domain", per: PER, ...json }));
console.log(Object.entries(json).map(([k, l]) => `${k} ${l.length}`).join(", "), `${Math.round(fs.statSync(file).size / 1024)} KB`);
