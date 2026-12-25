# Contributing

Thanks for helping. Full Circle is small on purpose, so the bar is: does this make one memory
every AI reads simpler, safer or more useful?

## Setup

See "Build from source" in the [README](README.md). The daemon has zero npm dependencies and
runs on Node 24.

## Before you open a PR

- `cd server && npm test` passes.
- `cd app && npx vite build` passes.
- New connectors live in `server/src/connectors/` and read only. Full Circle never writes to
  your apps.
- Every AI read goes through `server/src/policy.mjs`. Don't add a path around it.
- Tests use fixtures. Never commit real messages, mail, notes, screenshots of real data, keys
  or personal paths. `scripts/sample-shots.mjs` makes screenshots from sample data.
- Secrets go in the Keychain or `.env` (gitignored), never in the repo. See `.env.example`.

## Style

- Plain JavaScript modules in `server/`, React + Tailwind in `app/`. Match the code around you.
- UI copy is short and plain. Say what it does for the person. No em dashes.

## License

By contributing you agree your work is licensed under [AGPL-3.0](LICENSE).
Work by others that ships here is listed in [THIRD-PARTY.md](THIRD-PARTY.md).
