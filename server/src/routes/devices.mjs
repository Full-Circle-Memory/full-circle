// Devices page: this Mac, paired Macs, Macs on the tailnet, pairing and unpairing.
export default function ({ on, peers, httpError }) {
  if (!peers?.status) return;
  const wrap = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      throw httpError(e.status || 500, e.message);
    }
  };
  on("GET", "/api/devices", (p, q) => peers.status({ discover: q.get("discover") !== "0" }));
  on("PUT", "/api/devices/self", (p, q, body) => wrap(() => ({ self: peers.rename(body.name) })));
  on("POST", "/api/devices/code", () => peers.newCode());
  on("POST", "/api/devices/pair", (p, q, body) => wrap(() => peers.pairWith(body)));
  on("POST", "/api/devices/discover", () => peers.discover(true).then((discovered) => ({ discovered })));
  on("POST", "/api/devices/:id/sync", ({ id }) => wrap(async () => ({ pulled: await peers.pull(id) })));
  on("DELETE", "/api/devices/:id", ({ id }, q) => wrap(() => peers.unpair(id, { purge: q.get("purge") === "1" })));
}
