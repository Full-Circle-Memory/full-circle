// Coding sessions: parse synthetic agent logs, resume from a byte offset, skip automated runs,
// and keep the privacy matrix per agent. Everything runs on a fake home dir.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "oc-home-"));
process.env.OC_HOME = HOME;
const { openStore } = await import("../src/store.mjs");
const { createSync } = await import("../src/sync.mjs");
const { createPolicy } = await import("../src/policy.mjs");
const { parseAider } = await import("../src/connectors/aider.mjs");

const store = openStore(fs.mkdtempSync(path.join(os.tmpdir(), "oc-data-")));
const sync = createSync(store, { log: () => {} });
const T = Date.parse("2026-12-20T10:00:00Z");
const iso = (min) => new Date(T + min * 60_000).toISOString();
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";

const ccDir = path.join(HOME, ".claude/projects/-Users-me-Code-acme-app");
fs.mkdirSync(ccDir, { recursive: true });
const cc = path.join(ccDir, "s1.jsonl");
const base = { cwd: "/Users/me/Code/acme/app", gitBranch: "feat/login", sessionId: "s1", entrypoint: "cli" };
const asst = (min, id, content, usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 1 }) => ({
  ...base, type: "assistant", timestamp: iso(min), message: { id, model: "claude-test", content, usage },
});
fs.writeFileSync(
  cc,
  jl([
    { ...base, type: "user", timestamp: iso(0), message: { content: "<command-name>/clear</command-name>" } },
    { ...base, type: "user", timestamp: iso(1), message: { content: "<system-reminder>ctx</system-reminder>Add a login form" } },
    asst(2, "m1", [{ type: "tool_use", name: "Edit", input: { file_path: "/Users/me/Code/acme/app/login.tsx" } }]),
    asst(2, "m1", [{ type: "text", text: "Done, the form is in." }]), // same API message, usage counted once
    { ...base, type: "user", timestamp: iso(3), message: { content: [{ type: "tool_result", content: "SECRET TOOL OUTPUT" }] } },
    { ...base, type: "user", isSidechain: true, timestamp: iso(3), message: { content: "sidechain prompt" } },
  ]),
);
fs.writeFileSync(path.join(ccDir, "auto.jsonl"), jl([{ ...base, entrypoint: "sdk-cli", type: "user", timestamp: iso(0), message: { content: "agent run" } }]));

const cxDir = path.join(HOME, ".codex/sessions/2026/12/20");
fs.mkdirSync(cxDir, { recursive: true });
const cxId = "019f0000-1111-7222-8333-444455556666";
fs.writeFileSync(
  path.join(cxDir, `rollout-2026-12-20T10-00-00-${cxId}.jsonl`),
  jl([
    { timestamp: iso(0), type: "session_meta", payload: { id: cxId, cwd: "/Users/me/Code/acme/api", originator: "codex_cli_rs", git: { branch: "main" } } },
    { timestamp: iso(0), type: "turn_context", payload: { model: "gpt-test", cwd: "/Users/me/Code/acme/api" } },
    { timestamp: iso(1), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<recommended_plugins>x</recommended_plugins>" }] } },
    { timestamp: iso(1), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Fix the rate limiter" }] } },
    { timestamp: iso(2), type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Update File: src/limit.ts\n@@\n" } },
    { timestamp: iso(3), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 500, cached_input_tokens: 400, output_tokens: 20 } } } },
    { timestamp: iso(4), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixed it." }] } },
  ]),
);
fs.writeFileSync(
  path.join(cxDir, "rollout-2026-12-20T11-00-00-019f0000-9999-7222-8333-444455556666.jsonl"),
  jl([{ timestamp: iso(0), type: "session_meta", payload: { id: "exec1", cwd: "/x", originator: "codex_exec" } }]),
);

const items = (source) => store.prep("SELECT * FROM items WHERE source = ? ORDER BY id").all(source).map((r) => ({ ...r, meta: JSON.parse(r.meta) }));

test("Claude Code: one item per session with normalized meta", async () => {
  await sync.enqueue("claudecode", true);
  const list = items("claudecode");
  assert.equal(list.length, 1, "automated sdk-cli session is skipped");
  const it = list[0];
  assert.equal(it.kind, "coding-session");
  assert.equal(it.ext_id, "cc:s1");
  assert.equal(it.title, "Add a login form");
  const m = it.meta;
  assert.equal(m.agent, "claudecode");
  assert.equal(m.repo, "/Users/me/Code/acme/app");
  assert.equal(m.project, "acme/app");
  assert.equal(m.branch, "feat/login");
  assert.equal(m.model, "claude-test");
  assert.equal(m.turns, 1);
  assert.deepEqual(m.tools, { Edit: 1 });
  assert.deepEqual(m.files, ["/Users/me/Code/acme/app/login.tsx"]);
  assert.deepEqual(m.tokens, { input: 10, output: 5, cacheRead: 100, cacheWrite: 1 });
  assert.match(it.body, /^You: Add a login form\n\nClaude: Done, the form is in\.$/);
  assert.doesNotMatch(it.body, /SECRET TOOL OUTPUT|sidechain|clear/);
});

test("Claude Code: appended lines resume from the stored offset", async () => {
  const before = JSON.parse(store.source("claudecode").cursor).files[cc];
  assert.equal(before.off, fs.statSync(cc).size);
  fs.appendFileSync(cc, jl([{ ...base, type: "user", timestamp: iso(5), message: { content: "Now add tests" } }, asst(6, "m2", [{ type: "text", text: "Tests added." }])]));
  await sync.enqueue("claudecode", true);
  const m = items("claudecode")[0].meta;
  assert.equal(m.turns, 2);
  // Tokens only grow by the new message: a re-parse from 0 merged into the cache would double them.
  assert.deepEqual(m.tokens, { input: 20, output: 10, cacheRead: 200, cacheWrite: 2 });
  assert.equal(m.minutes, 5);
  const after = JSON.parse(store.source("claudecode").cursor).files[cc];
  assert.equal(after.off, fs.statSync(cc).size);
});

test("Claude Code: a rewritten (smaller) file is parsed from scratch", async () => {
  fs.writeFileSync(cc, jl([{ ...base, type: "user", timestamp: iso(0), message: { content: "Short session" } }]));
  await sync.enqueue("claudecode", true);
  const it = items("claudecode")[0];
  assert.equal(it.title, "Short session");
  assert.equal(it.meta.turns, 1);
  assert.equal(it.meta.tokens, null);
});

test("Codex: own source, migration drops old claudecode copies", async () => {
  store.upsertItems("claudecode", [{ ext_id: `codex:${cxId}`, kind: "codex-session", title: "old", body: "", ts: T }]);
  await sync.enqueue("codex", true);
  assert.equal(items("claudecode").filter((i) => i.ext_id.startsWith("codex:")).length, 0);
  const list = items("codex");
  assert.equal(list.length, 1, "codex_exec run is skipped");
  const m = list[0].meta;
  assert.equal(list[0].title, "Fix the rate limiter");
  assert.equal(m.branch, "main");
  assert.equal(m.model, "gpt-test");
  assert.deepEqual(m.tools, { apply_patch: 1 });
  assert.deepEqual(m.files, ["src/limit.ts"]);
  assert.deepEqual(m.tokens, { input: 100, output: 20, cacheRead: 400, cacheWrite: 0 });
  assert.match(list[0].body, /Codex: Fixed it\./);
});

test("Aider: one session per started block, > lines skipped", () => {
  const md = "# aider chat started at 2026-12-01 09:00:00\n\n> Main model: sonnet-x with diff edit format\n> Added app.py to the chat.\n\n#### make it fast\n\nSure, done.\n\n> Applied edit to app.py\n\n# aider chat started at 2026-12-02 09:00:00\n\n#### second\n\nok\n";
  const [a, b] = parseAider(md, "/r/repo", 0);
  assert.equal(a.title, "make it fast");
  assert.equal(a.model, "sonnet-x");
  assert.deepEqual(a.files, ["/r/repo/app.py"]);
  assert.match(a.head.join("\n"), /Aider: Sure, done\./);
  assert.equal(b.title, "second");
});

test("missing agents say not installed, never fake data", async () => {
  for (const id of ["cursor", "opencode", "windsurf", "cline"]) {
    const r = await sync.detect((await import("../src/registry.mjs")).connector(id));
    assert.equal(r.state, "not_found", id);
  }
});

test("policy: sessions follow each agent's switch, blocked reads are logged", async () => {
  store.prep("INSERT INTO ais(id, name, client, token, created_at) VALUES('c', 'Coder', 'claudecode', 'tok-c', ?)").run(Date.now());
  const policy = createPolicy(store);
  store.updateSource("codex", { enabled: 0 });
  assert.equal(policy.levelFor("c", "codex"), "off");
  assert.equal(policy.levelFor("c", "claudecode"), "full");
  const ai = store.prep("SELECT * FROM ais WHERE id = 'c'").get();
  const text = (await policy.sessions(ai, { since: "3650d" })).content[0].text;
  assert.match(text, /Short session/);
  assert.match(text, /on Mac|on /);
  assert.doesNotMatch(text, /rate limiter/);
  // Regression: a newer blocked Codex session must not crowd out the shared one at limit 1.
  store.prep("UPDATE items SET ts = ? WHERE source = 'codex'").run(Date.now() + 1000);
  assert.match((await policy.sessions(ai, { since: "3650d", limit: 1 })).content[0].text, /Short session|Claude Code/);
  const blocked = store.activity({ ai: "c" }).find((r) => r.source === "codex");
  assert.equal(blocked.blocked, 1);
  const cx = items("codex")[0];
  assert.match((await policy.session(ai, { id: cx.id })).content[0].text, /switched off/);
  assert.match((await policy.session(ai, { id: items("claudecode")[0].id })).content[0].text, /Claude Code in \/Users\/me\/Code\/acme\/app/);
});
