// Optional account: sign in through the browser (device flow), settings backup, pair Macs on one account.
// Everything here is additive. Signed out, the app behaves exactly as before.
import { createAccount } from "../account.mjs";

export default function ({ on, store, peers, policy, emit, httpError }) {
  const account = createAccount({ store, peers, policy, emit, log: (...a) => console.log(new Date().toISOString().slice(11, 19), "[account]", ...a) });
  account.start();
  const wrap = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      throw httpError(e.status || 500, e.message);
    }
  };
  on("GET", "/api/account", () => wrap(() => account.status()));
  on("POST", "/api/account/signin", () => wrap(() => account.signIn()));
  on("POST", "/api/account/poll", () => wrap(() => account.poll()));
  on("POST", "/api/account/open", () => wrap(() => account.reopen()));
  on("POST", "/api/account/cancel", () => account.cancel());
  on("POST", "/api/account/signout", () => wrap(() => account.signOut()));
  on("POST", "/api/account/delete", (p, q, body) => wrap(() => account.deleteAccount(body.confirm)));
  on("POST", "/api/account/backup", () => wrap(() => account.backup()));
  on("POST", "/api/account/restore", (p, q, body) => wrap(() => account.restore({ recoveryKey: body.recoveryKey })));
  on("POST", "/api/account/pair", (p, q, body) => wrap(() => account.pair(body.deviceId)));
}
