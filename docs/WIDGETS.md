# Widgets

The Overview has nine widgets. Each one has to be interesting to look at and tell you something you
didn't know. If it only repeats a number, it doesn't get in.

## The set

| Widget | Category | What it answers |
|---|---|---|
| Ask | All | Anything the rest of the page makes you wonder. |
| Open loops | Open loops | Who is waiting on you, and what did you say you'd do? |
| Day | Time | Where are you in your day, and what is left? One timeline. |
| Your week | Across everything | Where did seven days go, next to a usual week? |
| Health | Health | Are sleep, steps, workouts and weight moving together? One chart. |
| Finance | Finance | Do you keep more than you spend? One chart, bars and a line. |
| People | People | Who are you in touch with more or less than usual? |
| Topics | Topics and projects | What is taking your attention, and is it rising or fading? |
| Places | Places | Where were you, for how long? The trips sit under the map. |

Health and Finance show up on their own once a source for them is connected. The rest are on from
the start. Settings live in the Widgets panel, and old saved layouts are moved over: a deleted
widget is dropped, and one that joined another takes its place.

## What counts

Every widget asks one shared layer (`server/src/relevance.mjs`) before it shows or counts a thing.
The test is what you did yourself: a message you sent, a call you took, a meeting you were in, a
commit you made, a file you changed. Being written to doesn't count.

- Left out: spam and unknown calls, codes, newsletters, email and texts you never answered, group
  chats you don't write in, scheduled commits, sign-in pages, and files that apps made.
- Turned down: commits an AI wrote with you count for less than ones you made by hand. A project
  that is mostly scheduled commits falls down the list by itself, no name is hard coded.
- Nothing is deleted. Search still finds all of it, and the Widgets panel lists what was left out.
- Connected AIs get the same view from the `timeline` and `open_loops` tools. `timeline` with `all: true`
  brings everything back.

## Open loops

Seven kinds of loose end, said once each and ranked: texts and calls you didn't return, email from
real people, Slack messages to you, promises from recorded conversations, action items in meeting
notes, meetings with nobody followed up, and reminders. Late and due today come first, then what is
new, and people you talk with a lot rank higher. Ticking one off hides it here. Nothing is sent, and
nothing changes in the app it came from.

## Where the ideas came from

- **Lunch Money, Copilot:** monthly income and expense bars, with net on the same axis.
- **Oura:** a bar per night from bedtime to wake, against your own usual.
- **RescueTime, Feltron reports:** a week drawn as a timesheet you can recognize.
- **Strava:** compare with yourself, not with a goal someone else set.
- **Exist.io:** one honest sentence is worth more than ten numbers.
- **Gyroscope, Apple Fitness:** what to avoid here. Rings and scores say good or bad without why.

## Adding one

Ask first: which question does it answer, and would you look at it twice? Then check it doesn't fit
inside one of the nine. Every number goes through the relevance layer. Take shots with
`node scripts/sample-shots.mjs`, which uses invented data only.
