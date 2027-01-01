// "It works", said once, and only if the owner switched it on. When an AI has read from this Mac and a
// source has something in it, the app tells the website its version number. No ID, no names, no counts.
import { createRequire } from "node:module";

const VERSION = createRequire(import.meta.url)("../package.json").version;
const URL_ = process.env.OC_PING_URL || "https://fullcirclememory.com/ping";

export function createPing({ store, url = URL_, send = fetch }) {
  let busy = false;
  const aiConnected = () => !!store.prep("SELECT 1 FROM ais WHERE first_call_at IS NOT NULL AND client != 'chat' LIMIT 1").get();
  /** ask: show the one-time question on the home screen. Only after an AI connects, only while it's off, and never again once answered. */
  const status = () => {
    const on = !!store.getSetting("ping_on", false);
    const sent = !!store.getSetting("ping_sent", false);
    const asked = !!store.getSetting("ping_asked", false);
    return { on, sent, ask: !on && !sent && !asked && aiConnected() };
  };

  /** One AI connected (the built-in chat isn't one) and one source that is on and has items from this Mac. */
  const ready = () =>
    aiConnected() &&
    !!store.prep("SELECT 1 FROM sources s WHERE s.enabled = 1 AND EXISTS (SELECT 1 FROM items WHERE source = s.id AND device = ?) LIMIT 1").get(store.device.id);

  /** Sends if it should. A failed try is not remembered, so the next check tries again. */
  async function check() {
    const { on, sent } = status();
    if (busy || !on || sent || !ready()) return false;
    busy = true;
    try {
      const r = await send(`${url}?v=${VERSION}`, { method: "POST", signal: AbortSignal.timeout(10_000) });
      if (r.ok) store.setSetting("ping_sent", true);
      return r.ok;
    } catch {
      return false;
    } finally {
      busy = false;
    }
  }

  /** Saying yes also answers the question, so it is never asked again. */
  function set(on) {
    store.setSetting("ping_on", !!on);
    if (on) store.setSetting("ping_asked", true);
  }

  return { status, check, set, dismiss: () => store.setSetting("ping_asked", true) };
}
