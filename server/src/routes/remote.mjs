// The web connector: Claude and ChatGPT on the web reach this Mac at a public address. Off until the
// owner gives the Mac one (scripts/remote.mjs). Sign-in needs a code that only these routes hand out.
import { emit } from "../events.mjs";

export default function ({ on, store, remote, remoteView, httpError }) {
  if (!remote) return;
  /** { url } sets the public address and turns it on. { on } flips it. Off closes the port at once. */
  on("POST", "/api/remote", (p, q, body) => {
    if (body.url !== undefined) store.setSetting("remote_url", clean(body.url) || refuse());
    const url = store.getSetting("remote_url", null);
    if (!url) throw httpError(400, "This Mac has no public address yet");
    store.setSetting("public_url", body.on === false ? null : url);
    if (body.on === false) remote.oauth.dropPending();
    remote.apply();
    emit("settings");
    return remoteView();
  });
  /** A one-time code: whoever types it on the sign-in page is at this Mac. */
  on("POST", "/api/remote/code", () => {
    if (!store.getSetting("public_url", null)) throw httpError(400, "Turn the web connector on first");
    return remote.oauth.newOwnerCode();
  });
  const refuse = () => {
    throw httpError(400, "Use an https address on the standard port");
  };
}

/** https, no port, no query. Claude can't reach any port but 443. */
function clean(s) {
  try {
    const u = new URL(String(s));
    return u.protocol === "https:" && !u.port && !u.search && !u.hash && !u.username && !u.password ? u.href.replace(/\/+$/, "") : null;
  } catch {
    return null;
  }
}
