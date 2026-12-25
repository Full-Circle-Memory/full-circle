# Brand icons

Official icons only. No redraws, no emoji. Each file is the brand's own artwork,
pulled 2026-12-20.

| File | Brand | Source |
|---|---|---|
| `bee.png` | Bee | Bee's own app icon (apple-touch-icon / webclip) from https://www.bee.computer, `cdn.prod.website-files.com/.../69dd7236d0d093258455af18_webclip.png` |
| `google-calendar.svg` | Google Calendar | Google's 2020 product icon, Wikimedia Commons `File:Google_Calendar_icon_(2020).svg` |
| `gmail.svg` | Gmail | Google's 2020 product icon, Wikimedia Commons `File:Gmail_icon_(2020).svg` |
| `apple-notes.png` | Apple Notes | App icon from `/System/Applications/Notes.app` (`AppIcon.icns`), macOS 26 |
| `imessage.png` | iMessage | App icon from `/System/Applications/Messages.app` (`AppIcon.icns`), macOS 26 |
| `finder.png` | Files (Finder) | App icon from `/System/Library/CoreServices/Finder.app` (`Finder.icns`), macOS 26 |
| `claude.png` | Claude | App icon from the Claude desktop app, `/Applications/Claude.app` (`electron.icns`) |
| `chatgpt.png` | ChatGPT | App icon from the ChatGPT desktop app, `/Applications/ChatGPT.app` (`electron.icns`) |
| `claude-mark.svg` | Claude | Mono mark from simple-icons (`simple-icons/icons/claude.svg`, CC0 package, trademark Anthropic) |
| `openai-mark.svg` | OpenAI / ChatGPT | Mono mark from simple-icons (`simple-icons/icons/openai.svg`, trademark OpenAI) |

macOS app icons were converted with `sips` to 512px PNG, then square-cropped to the
icon tile (macOS ships them with transparent padding) and saved at 256px.

Trademarks belong to their owners. Fine for mockups and ads that show real
integrations. Before paid ads run, check each brand's guidelines on showing their
logo in third-party marketing (Google and Apple both have rules on this).

## Coding agents (catalog/, added 2026-12-21)

| File | Brand | Source |
|---|---|---|
| `catalog/codex.png` | Codex | App icon from the Codex desktop app (`/Applications/ChatGPT.app`, bundle `com.openai.codex`, `app.icns`), trimmed to the icon shape |
| `catalog/cursor.png` | Cursor | App icon from `/Applications/Cursor.app` (`.icns`), trimmed to the tile |
| `catalog/gemini.png` | Gemini CLI | Google Gemini iOS app artwork via the App Store search API (`scripts/fetch-icons.py`) |
| `catalog/aider.png` | Aider | Aider's own apple-touch-icon, `https://aider.chat/assets/icons/apple-touch-icon.png` |
| `catalog/windsurf.png` | Windsurf | simple-icons `windsurf.svg` (v16.41), white mark on the brand color `#0B100F` |
| `catalog/cline.png` | Cline / Roo | simple-icons `cline.svg` (v16.41), white mark on the brand color `#18181B` |
| `catalog/opencode.png` | opencode | simple-icons `opencode.svg` (v16.41), white mark on the brand color `#000000` |

Icons were resized to 256px with ImageMagick; the simple-icons marks were rendered with
`rsvg-convert` at 140px and centered on a 256px tile.

## Location (catalog/, added 2026-12-23)

`catalog/location.png`: app icon from `/System/Applications/Maps.app` (`AppIcon.icns`), macOS 26, 256px.

## Connected sources (catalog/, added 2026-12-23)

- `catalog/slack.png`, `catalog/spark.png`: app icons from `/Applications/Slack.app` and the Spark desktop app (`.icns`), cropped to the tile, 256px.
- `catalog/applehealth.png`, `catalog/lunchmoney.png`: app artwork from the App Store, 256px.
