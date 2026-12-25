// The time zone this Mac is set to, one row for each stretch in the same zone. macOS moves the
// clock when they land somewhere, so this is the plainest sign of where they are. The rest of
// where they were comes from sources that are already on. See ../track.mjs.
import { systemZone } from "../zone.mjs";

const MIN = 60_000;

export default {
  id: "location",
  name: "Location",
  catalog: "location",
  kind: "Location",
  unit: "time zones",
  order: 24,
  window: 3650,
  sensitive: true,
  reads: ["This Mac's time zone, and when it changes", "Cities from your photos, trips and flights, if those sources are on"],
  never: ["Never turns on Location Services", "Never looks a place up online"],

  async detect() {
    return { state: "available", detail: systemZone() };
  },

  async sync(ctx) {
    const zone = systemZone();
    const now = Date.now();
    const last = ctx.cursor && typeof ctx.cursor === "object" ? ctx.cursor : null;
    const same = last?.zone === zone;
    const cur = same ? { ...last, to: now } : { zone, from: now, to: now, was: last?.zone || null };
    ctx.upsert([row(cur)]);
    ctx.setCursor(cur);
  },
};

function row({ zone, from, to, was }) {
  return {
    ext_id: `zone:${Math.floor(from / MIN)}`,
    kind: "zone",
    title: zone,
    body: was ? `This Mac's clock moved from ${was} to ${zone}.` : `This Mac's clock is on ${zone}.`,
    ts: from,
    people: [],
    // `was` is only set when the zone really changed while we watched.
    meta: { zone, from, to, was },
  };
}
