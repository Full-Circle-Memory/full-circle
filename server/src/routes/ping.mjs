// The one-time "it works" note to the website. Off until the owner turns it on in Settings.
import { createPing } from "../ping.mjs";
import { emit } from "../events.mjs";

export default function ({ on, store }) {
  const ping = createPing({ store });
  on("GET", "/api/ping", () => ping.status());
  on("POST", "/api/ping", async (p, q, body) => {
    // {asked: true} is "No thanks" on the one-time question: it changes nothing else.
    if (body?.asked === true) ping.dismiss();
    if (body?.on !== undefined) ping.set(body.on === true);
    await ping.check();
    emit("settings");
    return ping.status();
  });
  if (process.env.OC_NO_SYNC !== "1") setInterval(ping.check, 10 * 60_000).unref();
}
