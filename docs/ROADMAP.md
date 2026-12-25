# Roadmap

## Now: v1 on the Mac

Chat, Sources and Settings in one window. Your memory stays on your Mac.

## Next: v1 on your phone

A private web link to the same UI, served from your Mac through an encrypted relay.

- Same React UI, same server. The phone layout is the same screens at 390px wide:
  a bottom tab bar for Chat, Sources and Settings, the composer pinned to the bottom.
- The Mac stays the only place your memory lives. The phone shows answers and switches,
  it never gets a copy of the memory.
- The link is private to you: pair the phone once from Settings, end to end encrypted,
  revocable from the Mac.
- To design and build next: the relay, pairing, and what the phone may change (likely
  chat and source switches, not erase).

## More sources

- **Banks through Plaid.** Money comes in through one provider interface
  (`server/src/finance/provider.mjs`), and Lunch Money is the first provider. Plaid is
  another file next to it: accounts, transactions and recurring items in the same shape,
  so the widgets and AI tools don't change. It needs a small hosted piece to hold the
  Plaid secret and swap tokens, which is why it isn't in yet.
- **Oura and Whoop.** Health keeps one record a day, whoever sends it. Each ring or band
  is one more reader that fills in the same day (sleep, workouts, heart rate) from the
  person's own token. Decide which source wins when two cover the same night.
- **Health straight from the iPhone.** Apple Health has no Mac API. Until there is an
  iPhone app, it comes from an export or a folder an export app writes to.

## Later

- **Native mobile app.** After the web link proves people use their memory on the go.
- **Windows app.** Electron, reusing the server and the React UI. Sources change per
  platform (no Messages or Screen Time), so it starts with coding tools, browsers and files.
