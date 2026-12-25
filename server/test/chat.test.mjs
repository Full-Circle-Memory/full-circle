// Chat engine: finding the user's CLIs, the locked-down spawn args, and stream parsing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CLAUDE_BUILTINS,
  CLAUDE_TOOLS,
  CODEX_DISABLED,
  candidateDirs,
  claudeArgs,
  claudeMcpConfig,
  codexArgs,
  detectClis,
  findCli,
  friendlyError,
  parseClaude,
  parseCodex,
  runTurn,
} from "../src/chat.mjs";

const after = (a, flag) => a[a.indexOf(flag) + 1];
/** Every value that follows `flag`, up to the next flag. */
const valuesOf = (a, flag) => {
  const i = a.indexOf(flag);
  const out = [];
  for (let j = i + 1; j < a.length && !a[j].startsWith("--"); j++) out.push(a[j]);
  return out;
};

/* ------------------------------------------------------------- detection */

test("detection looks past a bare app PATH: ~/.local/bin, Homebrew, npm-global, nvm newest first", () => {
  const home = "/Users/x";
  const dirs = candidateDirs({ env: { PATH: "/usr/bin:/bin" }, home, readdir: (d) => (d.endsWith(".nvm/versions/node") ? ["v18.2.0", "v24.16.0", "v20.11.1"] : []) });
  for (const d of ["/usr/bin", "/Users/x/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", "/Users/x/.npm-global/bin"]) assert.ok(dirs.includes(d), d);
  const nvm = dirs.filter((d) => d.includes(".nvm"));
  assert.deepEqual(nvm, ["/Users/x/.nvm/versions/node/v24.16.0/bin", "/Users/x/.nvm/versions/node/v20.11.1/bin", "/Users/x/.nvm/versions/node/v18.2.0/bin"]);
  assert.equal(new Set(dirs).size, dirs.length, "no duplicates");
});

test("findCli returns the first executable match and null when missing", () => {
  const home = "/Users/x";
  const present = new Set(["/Users/x/.nvm/versions/node/v24.16.0/bin/codex", "/opt/homebrew/bin/claude"]);
  const opts = { env: { PATH: "/usr/bin" }, home, readdir: (d) => (d.includes(".nvm") ? ["v24.16.0"] : []), isExec: (p) => present.has(p) };
  assert.equal(findCli("claude", opts), "/opt/homebrew/bin/claude");
  assert.equal(findCli("codex", opts), "/Users/x/.nvm/versions/node/v24.16.0/bin/codex");
  assert.equal(findCli("nope", opts), null);
  const none = detectClis({ ...opts, isExec: () => false });
  assert.deepEqual(none.map((c) => [c.id, c.found]), [["claude", false], ["codex", false]]);
  assert.ok(none.every((c) => c.install.startsWith("https://")));
});

test("findCli finds a real executable on disk", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-cli-"));
  const bin = path.join(dir, "claude");
  fs.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "codex"), "not executable", { mode: 0o644 });
  const opts = { env: { PATH: dir }, home: "/nonexistent" };
  assert.equal(findCli("claude", opts), bin);
  assert.notEqual(findCli("codex", opts), path.join(dir, "codex"), "a file without the exec bit is skipped");
});

/* ------------------------------------------------------ claude lockdown */

test("claude args: no built-in tools, only Full Circle, no user MCP servers or settings", () => {
  const a = claudeArgs({ mcpConfig: "/tmp/mcp.json" });
  assert.ok(a.includes("-p"));
  assert.equal(after(a, "--output-format"), "stream-json");
  assert.ok(a.includes("--strict-mcp-config"), "ignores the user's MCP servers");
  assert.equal(after(a, "--mcp-config"), "/tmp/mcp.json");
  assert.equal(after(a, "--tools"), "", "built-in tools list is empty");
  assert.equal(after(a, "--setting-sources"), "", "no user hooks, plugins or permissions");
  assert.equal(after(a, "--permission-mode"), "dontAsk", "anything not pre-allowed is denied");
  assert.ok(!a.includes("bypassPermissions") && !a.includes("--dangerously-skip-permissions"));
  const allowed = valuesOf(a, "--allowedTools");
  assert.deepEqual(allowed, CLAUDE_TOOLS);
  assert.ok(allowed.every((t) => t.startsWith("mcp__one-context__")));
  const denied = valuesOf(a, "--disallowedTools");
  for (const t of ["Bash", "Write", "Edit", "MultiEdit", "NotebookEdit", "Read", "WebFetch", "WebSearch", "Task"]) assert.ok(denied.includes(t), `${t} denied`);
  assert.deepEqual(denied, CLAUDE_BUILTINS);
  assert.ok(!a.includes("--resume"));
  assert.equal(after(claudeArgs({ mcpConfig: "x", session: "abc" }), "--resume"), "abc");
});

test("claude MCP config: loopback only, token in a header, not the URL", () => {
  const c = claudeMcpConfig({ port: 47615, token: "oc_secret" });
  const s = c.mcpServers["one-context"];
  assert.equal(Object.keys(c.mcpServers).length, 1);
  assert.equal(s.url, "http://127.0.0.1:47615/mcp");
  assert.ok(!s.url.includes("oc_secret"));
  assert.equal(s.headers.Authorization, "Bearer oc_secret");
});

/* ------------------------------------------------------- codex lockdown */

test("codex args: read-only, no shell, no user config, token from env, prompt on stdin", () => {
  const a = codexArgs({ port: 47615 });
  assert.equal(a[0], "exec");
  assert.equal(after(a, "--sandbox"), "read-only");
  assert.ok(a.includes("--ignore-user-config"), "user MCP servers are not loaded");
  assert.ok(a.includes("--ignore-rules"));
  assert.ok(!a.includes("--dangerously-bypass-approvals-and-sandbox"));
  assert.ok(!a.includes("workspace-write") && !a.includes("danger-full-access"));
  const disabled = a.flatMap((x, i) => (x === "--disable" ? [a[i + 1]] : []));
  for (const f of ["shell_tool", "unified_exec", "apps", "plugins", "browser_use", "computer_use", "view_image"]) assert.ok(disabled.includes(f), `${f} off`);
  assert.deepEqual(disabled, CODEX_DISABLED);
  const cfg = a.flatMap((x, i) => (x === "-c" ? [a[i + 1]] : []));
  assert.ok(cfg.includes('sandbox_mode="read-only"'));
  assert.ok(cfg.includes('web_search="disabled"'));
  assert.ok(cfg.includes('mcp_servers.one_context.url="http://127.0.0.1:47615/mcp"'));
  assert.ok(cfg.includes('mcp_servers.one_context.bearer_token_env_var="OC_CHAT_TOKEN"'));
  assert.equal(cfg.filter((c) => c.startsWith("mcp_servers.")).every((c) => c.startsWith("mcp_servers.one_context.")), true, "one MCP server only");
  assert.ok(!a.join(" ").includes("oc_"), "no token on the command line");
  assert.equal(a.at(-1), "-");
  const r = codexArgs({ port: 1, session: "t1" });
  assert.deepEqual(r.slice(0, 3), ["exec", "resume", "t1"]);
  assert.ok(r.includes('sandbox_mode="read-only"'));
});

/* --------------------------------------------------------------- parsing */

test("claude stream: session, text deltas, tool calls, result", () => {
  assert.deepEqual(parseClaude({ type: "system", subtype: "init", session_id: "s1" }), [{ type: "session", id: "s1" }]);
  assert.deepEqual(parseClaude({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } }, parent_tool_use_id: null }), [{ type: "delta", text: "Hi" }]);
  assert.deepEqual(parseClaude({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "mcp__one-context__timeline" } } }), [{ type: "tool", name: "timeline" }]);
  assert.deepEqual(parseClaude({ type: "result", subtype: "success", result: "Done", session_id: "s1" }), [{ type: "done", text: "Done", session: "s1" }]);
  assert.equal(parseClaude({ type: "result", subtype: "error_during_execution", is_error: true })[0].type, "error");
  assert.deepEqual(parseClaude({ type: "rate_limit_event" }), []);
});

test("codex stream: thread id, tool call, final answer, commentary hidden", () => {
  assert.deepEqual(parseCodex({ type: "thread.started", thread_id: "t1" }), [{ type: "session", id: "t1" }]);
  assert.deepEqual(parseCodex({ type: "item.started", item: { type: "mcp_tool_call", server: "one_context", tool: "search" } }), [{ type: "tool", name: "search" }]);
  assert.deepEqual(parseCodex({ type: "item.completed", item: { type: "agent_message", text: "Let me look.", phase: "commentary" } }), []);
  assert.deepEqual(parseCodex({ type: "item.completed", item: { type: "agent_message", text: "You met Sam.", phase: "final_answer" } }), [{ type: "message" }, { type: "delta", text: "You met Sam." }]);
  assert.deepEqual(parseCodex({ type: "turn.completed" }), [{ type: "done" }]);
  assert.equal(parseCodex({ type: "turn.failed", error: { message: "x" } })[0].type, "error");
});

test("errors read as plain words", () => {
  assert.match(friendlyError("claude", "Invalid API key · Please run /login"), /isn't signed in/);
  assert.match(friendlyError("codex", "429 rate limit"), /usage limit/);
  assert.match(friendlyError("claude", "segfault"), /stopped before it answered/);
  for (const m of ["auth", "429", "boom"]) assert.ok(!/MCP|token|index/i.test(friendlyError("claude", m)));
});

/* --------------------------------------------------------------- runTurn */

function fakeSpawn(lines, code = 0) {
  const calls = [];
  const fn = (bin, args, opts) => {
    calls.push({ bin, args, opts });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    let input = "";
    child.stdin = { on() {}, end: (s) => (input = s) };
    child.kill = () => {};
    setImmediate(() => {
      calls.at(-1).input = input;
      for (const l of lines) child.stdout.emit("data", JSON.stringify(l) + "\n");
      child.emit("close", code);
    });
    return child;
  };
  return { fn, calls };
}

test("runTurn: empty sandbox cwd, prompt on stdin, token only in a 0600 file or env, cleaned up", async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "oc-sb-"));
  const { fn, calls } = fakeSpawn([{ type: "system", subtype: "init", session_id: "s9" }, { type: "result", subtype: "success", result: "ok" }]);
  const events = [];
  let seenFile = null;
  const spawnFn = (bin, args, opts) => {
    const f = args[args.indexOf("--mcp-config") + 1];
    seenFile = { mode: fs.statSync(f).mode & 0o777, body: fs.readFileSync(f, "utf8") };
    return fn(bin, args, opts);
  };
  const t = runTurn({ cli: "claude", bin: "/bin/claude", prompt: "--help me", sandbox, port: 1, token: "oc_tok", onEvent: (e) => events.push(e), env: { PATH: "/usr/bin", CLAUDECODE: "1", OC_DATA_DIR: "/x", HOME: "/h" }, spawnFn });
  await t.done;
  const c = calls[0];
  assert.equal(c.opts.cwd, sandbox);
  assert.equal(c.input, "--help me", "prompt goes to stdin, never argv");
  assert.ok(!c.args.includes("--help me"));
  assert.ok(!c.args.join(" ").includes("oc_tok"));
  assert.equal(seenFile.mode, 0o600);
  assert.ok(seenFile.body.includes("Bearer oc_tok"));
  assert.equal(c.opts.env.CLAUDECODE, undefined);
  assert.equal(c.opts.env.OC_DATA_DIR, undefined);
  assert.ok(c.opts.env.PATH.startsWith("/bin:"), "the CLI's own folder comes first, for nvm's node");
  assert.deepEqual(fs.readdirSync(sandbox), [], "per-run config removed");
  assert.deepEqual(events.map((e) => e.type), ["session", "done"]);

  const cx = fakeSpawn([{ type: "turn.completed" }]);
  await runTurn({ cli: "codex", bin: "/b/codex", prompt: "hi", sandbox, port: 1, token: "oc_tok", onEvent() {}, env: { PATH: "/usr/bin" }, spawnFn: cx.fn }).done;
  assert.equal(cx.calls[0].opts.env.OC_CHAT_TOKEN, "oc_tok");
  assert.ok(!cx.calls[0].args.join(" ").includes("oc_tok"));
});

test("runTurn: a failing CLI reports one error", async () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "oc-sb-"));
  const { fn } = fakeSpawn([], 1);
  const events = [];
  await runTurn({ cli: "codex", bin: "/b/codex", prompt: "hi", sandbox, port: 1, token: "t", onEvent: (e) => events.push(e), env: {}, spawnFn: fn }).done;
  assert.deepEqual(events.map((e) => e.type), ["error"]);
});

test("switching AI mid-chat hands the new AI the chat so far", async () => {
  const { withHistory } = await import("../src/routes/chat.mjs");
  const p = withHistory([{ role: "user", text: "Which project?" }, { role: "assistant", text: "Full  Circle,\n70 commits." }], "And before that?");
  assert.match(p, /Me: Which project\?\nYou: Full Circle, 70 commits\.\n\nMy new question: And before that\?$/);
  assert.equal(withHistory([], "Hi"), "Hi");
  assert.ok(withHistory([{ role: "user", text: "x".repeat(9000) }], "q").length < 6100);
});
