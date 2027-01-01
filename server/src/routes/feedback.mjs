// "Give us feedback" on the home screen: when to ask, "Not now", and sending the note.
import { createFeedback } from "../feedback.mjs";

export default function ({ on, store, emit, httpError }) {
  const feedback = createFeedback({ store });
  on("GET", "/api/feedback", () => feedback.status());
  on("POST", "/api/feedback", async (p, q, body) => {
    if (body?.later === true) feedback.later();
    else if (!feedback.submit(body?.text, body?.email)) throw httpError(400, "Write a few words first");
    void feedback.flush();
    emit("settings");
    return feedback.status();
  });
  if (process.env.OC_NO_SYNC !== "1") setInterval(feedback.flush, 10 * 60_000).unref();
}
