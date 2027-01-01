// "Give us feedback", asked on the home screen only after real use, at most twice. A note goes to
// the website with the app version, the words typed and an email only if they gave one. Nothing else.
import { createRequire } from "node:module";

const VERSION = createRequire(import.meta.url)("../package.json").version;
const URL_ = process.env.OC_FEEDBACK_URL || "https://fullcirclememory.com/feedback";
const DAY = 864e5;
export const RULES = { connectedDays: 7, useDays: 3, snoozeDays: 14, maxAsks: 2 };

export function createFeedback({ store, url = URL_, send = fetch, now = Date.now }) {
  let busy = false;

  /** Real use: an AI (not the built-in chat) first connected a week ago and has read from this Mac on 3+ days. */
  function used() {
    const first = store.prep("SELECT MIN(first_call_at) AS t FROM ais WHERE first_call_at IS NOT NULL AND client != 'chat'").get()?.t;
    if (!first || now() - first < RULES.connectedDays * DAY) return false;
    const days = store
      .prep("SELECT COUNT(DISTINCT date(a.ts / 1000, 'unixepoch', 'localtime')) AS n FROM activity a JOIN ais i ON i.id = a.ai_id WHERE i.client != 'chat'")
      .get()?.n;
    return days >= RULES.useDays;
  }

  const status = () => {
    const done = !!store.getSetting("feedback_done", false);
    const asks = store.getSetting("feedback_asks", 0);
    const snooze = store.getSetting("feedback_snooze_until", 0);
    return { ask: !done && asks < RULES.maxAsks && now() >= snooze && used() };
  };

  /** "Not now": ask again in two weeks, and never more than twice in all. */
  function later() {
    store.setSetting("feedback_asks", store.getSetting("feedback_asks", 0) + 1);
    store.setSetting("feedback_snooze_until", now() + RULES.snoozeDays * DAY);
  }

  /** Sending ends the asks at once. The note waits on this Mac until the website has it. */
  function submit(text, email) {
    text = String(text ?? "").trim().slice(0, 4000);
    email = String(email ?? "").trim().slice(0, 200);
    if (!text) return false;
    store.setSetting("feedback_done", true);
    store.setSetting("feedback_pending", [...store.getSetting("feedback_pending", []), { text, email }]);
    return true;
  }

  /** Sends what is waiting. A note that fails to arrive stays for the next try. */
  async function flush() {
    if (busy) return 0;
    busy = true;
    let sent = 0;
    try {
      for (const note of store.getSetting("feedback_pending", [])) {
        try {
          const r = await send(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ v: VERSION, text: note.text, email: note.email || "" }),
            signal: AbortSignal.timeout(10_000),
          });
          // The website turned it down for good (a 4xx): drop it so it can't block the notes after it.
          if (!r.ok && !(r.status >= 400 && r.status < 500)) break;
        } catch {
          break;
        }
        sent++;
        store.setSetting("feedback_pending", store.getSetting("feedback_pending", []).slice(1));
      }
    } finally {
      busy = false;
    }
    return sent;
  }

  return { status, later, submit, flush };
}
