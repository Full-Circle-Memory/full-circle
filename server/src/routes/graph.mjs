// The knowledge graph for the overview: topics lately, plus the indexer's status and the user's pick of who does the understanding (off, their own Claude or Codex, or a local model).
const RUNNERS = new Set(["off", "claude", "codex", "ollama"]);

export default function ({ on, store, graph, httpError }) {
  if (!graph) return;
  on("GET", "/api/graph", () => ({ status: graph.status(), topics: graph.topics() }));
  on("POST", "/api/graph/run", () => {
    graph.run({ force: true }).catch(() => {});
    return { ok: true };
  });
  on("PUT", "/api/graph/runner", (p, q, body) => {
    if (!RUNNERS.has(body.runner)) throw httpError(400, "Pick off, claude, codex or ollama");
    store.setSetting("kg_runner", body.runner);
    if (body.runner !== "off") graph.run({ force: true }).catch(() => {});
    return { ok: true, status: graph.status() };
  });
}
