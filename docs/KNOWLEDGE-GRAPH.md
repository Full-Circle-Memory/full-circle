# Knowledge graph

Full Circle keeps tens of thousands of raw items. Raw search finds words. It does not know
that "Maya" is the user's partner, that "Harbor" is a project with six people on it, or that
health is a thin part of the picture. The knowledge graph is that layer: who and what matters,
how it connects, and a short read on each area of life.

The overview shows it. Any connected AI can search it through the MCP, next to raw search.

## What it holds

Everything lives in the same `context.db` on the user's Mac.

| Table | One row per | Key fields |
| --- | --- | --- |
| `kg_entities` | person, project, place, org, topic | `type`, `name`, `key` (type + normalized name, unique), `aliases`, `summary`, `areas` (JSON list), `mentions`, `first_ts`, `last_ts` |
| `kg_edges` | link between two entities | `src`, `dst`, `rel` (`with`, `family`, `partner`, `works_with`, `works_on`, `member_of`, `located_in`, `about`), `weight`, `last_ts` |
| `kg_mentions` | entity seen in an item | `entity_id`, `item_id`, `source`, `ts`. This is the evidence trail and the privacy gate. |
| `kg_item_areas` | item tagged to a life area | `item_id`, `area`, `source`, `ts` |
| `kg_items` | item the indexer has read | `item_id`, `updated_at` (the item's own, so an edited item is read again), `llm` (0 or 1) |
| `kg_areas` | life area | `id`, `summary`, `depth`, `sources` (JSON), `entities` (JSON), `evidence`, `latest`, `basis` (hash of what the summary was written from), `updated_at` |
| `kg_entities_fts` | FTS5 over name, aliases, summary | fast `find_entity` |

Life areas are fixed in v1: Work, Projects, Family, Partner, Friends and community, Health,
Faith and meaning, Money, Places and travel, Learning and interests.

## Pipeline

Runs inside the daemon, on a timer (every 30 minutes) and after a sync adds items. One run at
a time (a lock row in `settings`). Every step commits as it goes, so a crash or quit resumes
where it stopped.

1. **Read (free, no AI).** Pick items the indexer has not read, or that changed since, newest
   first. From each item, take what the data already says for sure: names in `people`,
   contacts, repos from git and coding sessions, places from calendar and photos. Add mentions,
   link people who show up in the same item, tag the item to areas by source and keywords
   (coding and git go to Work and Projects, a doctor or gym to Health, a bank or budget to
   Money). This pass covers every item in seconds and gives a real graph before any AI runs.
2. **Understand (AI, batched).** For text-rich items (notes, Bee conversations, messages,
   mail, calendar titles, coding prompts), pack up to 40 condensed items (title and the first
   400 characters) into one prompt, with the people already known so "Dad" lands on the
   right name. The AI returns, per item, the entities it names, the
   relations it states ("Rohan is my dad", "Sam co-teaches the class") and the life areas it
   touches, as JSON. Low-signal sources (browsing, screen time, recent files, call logs) skip
   this step. Newest items go first, so the last few months are understood within the first
   run and older history fills in over the next ones.
3. **Merge.** Normalize names, fold a first name into a full name when only one person
   matches, drop the user's own name, add edges, bump weights.
4. **Summarize (AI, small).** For each life area, gather its top entities, its sources and
   about 40 recent evidence lines. The AI writes two or three plain sentences on what an AI
   now understands about that part of the user's life. Only re-run when the basis changed
   (new top entities, 10% more evidence) or the summary is older than a day. The same pass
   writes a one-line summary for the top people and projects.
5. **Rate depth (no AI).** Each area gets a word, not a number:
   - **Deep:** lots of evidence, three or more sources, many named people or things.
   - **Solid:** a fair amount from at least two sources.
   - **Thin:** a little, or one source only.
   - **Stale:** the newest evidence is over 30 days old.
   - **Not yet:** nothing. The card says which app would fill it in.

## Who runs the AI

The indexer uses a runner, the same way chat does. Full Circle never holds an API key.

| Runner | What it is | Data leaves the Mac? |
| --- | --- | --- |
| `claude` | The user's own Claude Code CLI, on their login, smallest model (`haiku`), thinking off, no tools, empty sandbox, no session saved | Yes, to Anthropic, under the user's own account |
| `codex` | The user's own Codex CLI, same lock-down as chat | Yes, to OpenAI, under the user's own account |
| `ollama` | A local model through Ollama on `127.0.0.1` | No |
| `off` | Step 1 and step 5 only. No AI. | No |

## Privacy

- **Full Circle itself never sends data off the Mac.** No Full Circle server sees the graph,
  the summaries or the items. The graph is a few tables in the same local file, deleted by
  the same "Erase" in Settings.
- **The free version never sends data anywhere on its own.** The AI step is off until the
  user picks a runner. `ollama` keeps everything on the Mac. Picking `claude` or `codex`
  means the user's own AI reads condensed items to understand them, the same trust they gave
  that AI for chat. The setting says so in plain words.
- **The source switch still rules.** Every graph answer is filtered through `kg_mentions`:
  an entity only shows to an AI if it is backed by a source that is on. An area summary
  records which sources it was written from. If one of them is switched off, the summary is
  hidden until the next run rewrites it without that source.
- **Every graph read is logged** in the same activity log as raw reads, so "Who looked" stays
  honest.

## Cost

Measured on a Mac mini: about 32,000 items.

- Step 1: all items in a few seconds. Zero AI.
- Step 2: only text-rich items, about 30 items or 16,000 characters per call. Each run does
  up to 20 calls, newest items first, so about 600 items a run. A normal day adds a few
  hundred items, so a day's new items fit in one run and the rest goes to backfill.
- Step 4: 10 area calls plus 2 entity calls, and only when the basis changed or a day passed.
- On a flat-rate Claude or Codex plan this is a small slice of the daily allowance. With
  `haiku` and extended thinking off, a call takes about 10 to 20 seconds. At most 2 calls run
  at once.
- Results are cached by a hash of the prompt, so a crash mid-run never pays twice.

## MCP tools

Added next to `search`, `recent`, `timeline` and the rest. All go through the same source gate.

- `find_entity(query, type?)`: people, projects, places, orgs or topics by name or alias.
  Each comes with its summary, areas and top links. Cheaper than raw search when the question
  is "who is X" or "what is project Y".
- `neighbors(id, rel?, type?)`: what one entity is linked to, strongest first, with the ids of
  the items that back each link (pass them to `get` for the full text).
- `life_areas(area?)`: with no argument, every area with its depth and one-line summary.
  With an area, its summary, key people and things, sources and freshness.

## UI

The overview's "Topics lately" card reads the graph: topics and projects from the last 8 weeks,
as a word cloud. A word is bigger when it came up more, more recently and in more apps
(`server/src/topics.mjs`). With the AI pass off, the card shows the projects the free pass finds. Life areas stay
available to AIs through `life_areas`; the app no longer shows them.

## Not in v1

- Free-form areas (the user names their own).
- Editing the graph by hand ("that's not my brother").
- Embeddings. FTS over names and summaries is enough at this size.
- Cross-Mac merge of graphs. Each Mac builds its own from the items it holds, which already
  include paired Macs' shared items.
