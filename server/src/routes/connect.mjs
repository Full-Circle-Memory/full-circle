// Connecting a source with a token the person made: money providers and Slack workspaces. The token
// is checked first, then kept in the macOS Keychain. The app never gets it back.
import { deleteSecret, setSecret } from "../keychain.mjs";
import { connector } from "../registry.mjs";
import { checkToken, createAppUrl, secretFor } from "../slack/api.mjs";
import { run } from "../util.mjs";

const clean = (t) => String(t || "").trim();

export default function ({ on, store, sync, emit, httpError }) {
  const tokenSource = (id) => {
    const c = connector(id);
    if (!c?.provider) throw httpError(404, "This source doesn't use a token");
    return c;
  };
  const ready = async (id, config) => {
    store.updateSource(id, { config, enabled: 1, last_error: null });
    sync.enqueue(id, true);
    emit("sources");
  };

  on("POST", "/api/sources/:id/connect", async ({ id }, q, body) => {
    const { provider } = tokenSource(id);
    const token = clean(body.token);
    if (!token) throw httpError(400, "Paste your token first");
    let account;
    try {
      account = await provider.check(token);
    } catch (e) {
      throw httpError(400, e.message);
    }
    setSecret(provider.secret, token);
    await ready(id, { ...store.source(id).config, account });
    return { account };
  });
  // Turning it off keeps what was read. Disconnecting takes the token and everything it brought in.
  on("POST", "/api/sources/:id/disconnect", ({ id }) => {
    const { provider } = tokenSource(id);
    deleteSecret(provider.secret);
    const { account, ...config } = store.source(id).config;
    store.deleteSourceItems(id);
    store.updateSource(id, { config, enabled: 0, cursor: null, last_sync_at: null, last_error: null });
    sync.detectAll();
    emit("sources");
    return { ok: true };
  });

  const workspaces = () => store.source("slack").config.workspaces || [];
  on("POST", "/api/slack/new-app", async () => {
    await run("/usr/bin/open", [createAppUrl()]);
    return { ok: true };
  });
  on("POST", "/api/slack/workspaces", async (p, q, body) => {
    const token = clean(body.token);
    if (!token) throw httpError(400, "Paste your token first");
    let w;
    try {
      w = await checkToken(token);
    } catch (e) {
      throw httpError(400, e.message);
    }
    setSecret(secretFor(w.team), token);
    await ready("slack", { ...store.source("slack").config, workspaces: [...workspaces().filter((x) => x.team !== w.team), w] });
    return { workspace: w };
  });
  on("DELETE", "/api/slack/workspaces/:team", ({ team }) => {
    const rest = workspaces().filter((x) => x.team !== team);
    if (rest.length === workspaces().length) throw httpError(404, "No such workspace");
    deleteSecret(secretFor(team));
    store.prep("DELETE FROM items WHERE source = 'slack' AND device = ? AND json_extract(meta, '$.team') = ?").run(store.deviceId, team);
    const cursor = JSON.parse(store.source("slack").cursor || "null") || {};
    delete cursor[team];
    store.updateSource("slack", { config: { ...store.source("slack").config, workspaces: rest }, cursor: JSON.stringify(cursor), last_error: null });
    sync.detectAll();
    emit("sources");
    return { ok: true };
  });
}
