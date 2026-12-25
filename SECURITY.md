# Security

The threat model, every finding and how each one is handled live in
[docs/SECURITY.md](docs/SECURITY.md).

## Report a vulnerability

Please report privately through GitHub: the repo's Security tab, then "Report a vulnerability".
Don't open a public issue for anything that could expose someone's data.

Include what you found, how to reproduce it and what it exposes. We reply within a week and
credit you in the fix unless you ask us not to.

In scope: the daemon (`server/`), the MCP endpoints, Mac to Mac sync, the Mac app
(`native/macos/`), the UI (`app/`) and the account service (`account/`).
