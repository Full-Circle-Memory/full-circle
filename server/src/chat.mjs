// Chat with your memory through the user's own Claude Code or Codex CLI, the way T3 Code drives
// them: spawn the CLI per turn, read its streaming JSON, resume its own session next turn.
// Full Circle never talks to an AI provider. The CLI does, on the user's own login.
//
// Every turn is locked down: the Full Circle MCP server is the only tool source, no built-in
// tools (no shell, no file reads or writes, no web), no user MCP servers, hooks or plugins, and
// the working folder is an empty sandbox.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { systemZone } from "./zone.mjs";

export const CLIS = {
  claude: { id: "claude", name: "Claude", bin: "claude", install: "https://claude.com/product/claude-code" },
  codex: { id: "codex", name: "Codex", bin: "codex", install: "https://developers.openai.com/codex/cli" },
};

/** The MCP server name both CLIs see. Claude prefixes its tools with mcp__one-context__. */
export const SERVER_NAME = "one-context";
export const CLAUDE_TOOLS = ["search", "recent", "get", "timeline", "people", "where_was_i", "sessions", "session", "life_areas", "find_entity", "neighbors", "finance_summary", "health_summary", "search_slack", "open_loops", "list_sources"].map((t) => `mcp__${SERVER_NAME}__${t}`);
/** Claude Code's built-in tools, all denied by name as a second lock behind --tools "". */
export const CLAUDE_BUILTINS = ["Bash", "BashOutput", "KillShell", "Edit", "MultiEdit", "Write", "NotebookEdit", "Read", "Glob", "Grep", "LS", "WebFetch", "WebSearch", "Task", "Agent", "TodoWrite", "Skill", "SlashCommand"];
/** Codex features that reach outside the chat: shell, apps, plugins, browsers, images on disk. */
export const CODEX_DISABLED = ["shell_tool", "unified_exec", "apps", "plugins", "remote_plugin", "browser_use", "browser_use_external", "in_app_browser", "computer_use", "view_image", "tool_suggest", "skill_mcp_dependency_install"];

/** Where these CLIs usually live. A Mac app starts with a bare PATH, so look past it. */
export function candidateDirs({ env = process.env, home = os.homedir(), readdir = safeReaddir } = {}) {
  const dirs = (env.PATH || "").split(":").filter(Boolean);
  dirs.push(
    path.join(home, ".local/bin"),
    path.join(home, ".claude/local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".npm-global/bin"),
    path.join(home, ".npm/bin"),
    path.join(home, ".bun/bin"),
    path.join(home, ".volta/bin"),
    path.join(home, "Library/pnpm"),
    path.join(home, ".yarn/bin"),
  );
  // nvm: newest Node first.
  const nvm = path.join(env.NVM_DIR || path.join(home, ".nvm"), "versions/node");
  const versions = readdir(nvm).sort(byVersionDesc);
  for (const v of versions) dirs.push(path.join(nvm, v, "bin"));
  return [...new Set(dirs)];
}

/** Absolute path of a CLI, or null. */
export function findCli(id, opts = {}) {
  const c = CLIS[id];
  if (!c) return null;
  const isExec = opts.isExec || isExecutable;
  for (const d of candidateDirs(opts)) {
    const p = path.join(d, c.bin);
    if (isExec(p)) return p;
  }
  return null;
}

export function detectClis(opts = {}) {
  return Object.values(CLIS).map((c) => {
    const p = findCli(c.id, opts);
    return { id: c.id, name: c.name, found: !!p, path: p, install: c.install };
  });
}

/** What the chat is for, given to the CLI as its system prompt. */
export function systemPrompt({ now = new Date(), zone = systemZone() } = {}) {
  return [
    "You are the chat inside Full Circle. The user is talking to their own memory: their messages, mail, calendar, notes, files, conversations and work from their Mac.",
    `Answer only from the ${SERVER_NAME} tools. Look things up before you answer, and use more than one tool when it helps: timeline for a day, where_was_i for where they were and what time it was there, search for a topic, find_entity and neighbors for who someone is and how things connect, life_areas for the big picture, people for a person, sessions for coding work.`,
    "You cannot run commands, open files or browse the web. Do not offer to.",
    "Write for someone who is not technical. Short, plain sentences. No tool names, ids or file paths in the answer. Use a short list when there are several things.",
    "If nothing turns up, say so in one line and suggest what to ask instead.",
    `Where the user is now it is ${now.toLocaleString("en-US", { timeZone: zone, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" })}, time zone ${zone}. Give times on the clock where they were at the time, and name the place when it isn't where they are now.`,
  ].join("\n");
}

/** Claude Code args. The prompt goes in on stdin, so nothing the user types can become a flag. */
export function claudeArgs({ session, mcpConfig, model, zone } = {}) {
  const a = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
  a.push("--mcp-config", mcpConfig, "--strict-mcp-config");
  a.push("--tools", "");
  a.push("--allowedTools", ...CLAUDE_TOOLS);
  a.push("--disallowedTools", ...CLAUDE_BUILTINS);
  a.push("--permission-mode", "dontAsk");
  a.push("--setting-sources", "");
  a.push("--system-prompt", systemPrompt({ zone }));
  if (model) a.push("--model", model);
  if (session) a.push("--resume", session);
  return a;
}

/** The MCP config file Claude reads. The token rides a header, never the command line. */
export function claudeMcpConfig({ port, token }) {
  return { mcpServers: { [SERVER_NAME]: { type: "http", url: `http://127.0.0.1:${port}/mcp`, headers: { Authorization: `Bearer ${token}` } } } };
}

/** Codex args. The token comes from an env var the CLI reads, never the command line. */
export function codexArgs({ session, port, model, zone } = {}) {
  const key = SERVER_NAME.replace(/-/g, "_");
  const cfg = [
    `mcp_servers.${key}.url="http://127.0.0.1:${port}/mcp"`,
    `mcp_servers.${key}.bearer_token_env_var="OC_CHAT_TOKEN"`,
    `mcp_servers.${key}.default_tools_approval_mode="approve"`,
    `sandbox_mode="read-only"`,
    `approval_policy="never"`,
    `web_search="disabled"`,
    `developer_instructions=${JSON.stringify(systemPrompt({ zone }))}`,
  ];
  const a = ["exec"];
  if (session) a.push("resume", session);
  a.push("--json", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules");
  if (!session) a.push("--sandbox", "read-only");
  for (const f of CODEX_DISABLED) a.push("--disable", f);
  for (const c of cfg) a.push("-c", c);
  if (model) a.push("-m", model);
  a.push("-"); // read the prompt from stdin
  return a;
}

/* ----------------------------------------------------------- stream parsing */

/** One Claude stream-json line → zero or more chat events. */
export function parseClaude(o) {
  if (!o || typeof o !== "object") return [];
  if (o.type === "system" && o.subtype === "init") return [{ type: "session", id: o.session_id }];
  if (o.type === "stream_event") {
    const e = o.event || {};
    if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && !o.parent_tool_use_id) return [{ type: "delta", text: e.delta.text }];
    if (e.type === "content_block_start" && e.content_block?.type === "tool_use") return [{ type: "tool", name: toolName(e.content_block.name) }];
    if (e.type === "message_start") return [{ type: "message" }];
    return [];
  }
  if (o.type === "result") {
    if (o.is_error || (o.subtype && o.subtype !== "success")) return [{ type: "error", message: String(o.result || o.subtype || "failed") }];
    return [{ type: "done", text: typeof o.result === "string" ? o.result : undefined, session: o.session_id }];
  }
  return [];
}

/** One Codex --json line → zero or more chat events. */
export function parseCodex(o) {
  if (!o || typeof o !== "object") return [];
  if (o.type === "thread.started") return [{ type: "session", id: o.thread_id }];
  const it = o.item || {};
  if (o.type === "item.started" && it.type === "mcp_tool_call") return [{ type: "tool", name: toolName(it.tool) }];
  // "commentary" is the AI narrating its plan between tool calls. Only the answer is shown.
  if (o.type === "item.completed" && it.type === "agent_message" && it.text && it.phase !== "commentary") return [{ type: "message" }, { type: "delta", text: it.text }];
  if (o.type === "turn.completed") return [{ type: "done" }];
  if (o.type === "turn.failed") return [{ type: "error", message: String(o.error?.message || "failed") }];
  if (o.type === "error") return [{ type: "error", message: String(o.message || "failed") }];
  return [];
}

const toolName = (n) => String(n || "").replace(/^mcp__[^_]+(?:-[^_]+)*__/, "");

/** CLI errors in plain words. Never jargon, never the raw stack. */
export function friendlyError(cli, text) {
  const name = CLIS[cli]?.name || "Your AI";
  const t = String(text || "");
  if (/log ?in|logged in|auth|credential|401|unauthori[sz]ed|api key|sign in/i.test(t)) return `${name} isn't signed in on this Mac. Open Terminal, type ${CLIS[cli]?.bin || cli}, and sign in. Then ask again.`;
  if (/rate limit|usage limit|quota|429|limit reached|too many/i.test(t)) return `${name} hit its usage limit. Try again later, or switch to the other AI.`;
  if (/ENOENT|not found|no such file/i.test(t)) return `${name} couldn't start. It may have moved or been removed.`;
  if (/network|ENOTFOUND|ECONNRE|timed? ?out|offline/i.test(t)) return `${name} couldn't reach the internet. Check your connection and try again.`;
  return `${name} stopped before it answered. Try again.`;
}

/**
 * Run one chat turn. Calls onEvent with { type: session | message | delta | tool | done | error }.
 * Returns { stop, done } where done resolves when the CLI exits.
 */
export function runTurn({ cli, bin, prompt, session, sandbox, port, token, zone, onEvent, env = process.env, spawnFn = spawn }) {
  fs.mkdirSync(sandbox, { recursive: true, mode: 0o700 });
  const runDir = fs.mkdtempSync(path.join(sandbox, ".run-"));
  let args;
  const childEnv = cleanEnv(env, bin);
  if (cli === "claude") {
    const file = path.join(runDir, "mcp.json");
    fs.writeFileSync(file, JSON.stringify(claudeMcpConfig({ port, token })), { mode: 0o600 });
    args = claudeArgs({ session, mcpConfig: file, zone });
  } else {
    childEnv.OC_CHAT_TOKEN = token;
    args = codexArgs({ session, port, zone });
  }
  const child = spawnFn(bin, args, { cwd: sandbox, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
  const parse = cli === "claude" ? parseClaude : parseCodex;
  let buf = "";
  let err = "";
  let finished = false;
  let stopped = false;
  const emitOnce = (e) => {
    if (finished && (e.type === "done" || e.type === "error")) return;
    if (e.type === "done" || e.type === "error") finished = true;
    onEvent(e);
  };
  child.stdout.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      for (const e of parse(o)) emitOnce(e);
    }
  });
  child.stderr.on("data", (c) => (err = (err + c).slice(-4000)));
  child.stdin.on("error", () => {});
  child.stdin.end(prompt);
  const done = new Promise((resolve) => {
    const finish = (code) => {
      fs.rmSync(runDir, { recursive: true, force: true });
      if (stopped) emitOnce({ type: "done", stopped: true });
      else if (code !== 0) emitOnce({ type: "error", message: err || `exit ${code}` });
      else emitOnce({ type: "done" });
      resolve();
    };
    child.on("error", (e) => {
      err = e.message;
      finish(1);
    });
    child.on("close", finish);
  });
  // A turn that hangs is stopped after 5 minutes.
  const timer = setTimeout(() => stop(), 5 * 60_000);
  done.then(() => clearTimeout(timer));
  function stop() {
    if (finished) return;
    stopped = true;
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 3000).unref();
  }
  return { stop, done, args };
}

/** The user's env minus anything that would make the CLI think it runs inside another agent. */
export function cleanEnv(env, bin) {
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (/^(OC_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|CLAUDE_CODE_SSE_PORT$|CODEX_SANDBOX|MCP_)/.test(k)) continue;
    out[k] = v;
  }
  // nvm installs are node scripts: put their own node first on PATH.
  out.PATH = [path.dirname(bin), out.PATH || "/usr/bin:/bin:/usr/sbin:/sbin", "/opt/homebrew/bin", "/usr/local/bin"].join(":");
  return out;
}

function safeReaddir(d) {
  try {
    return fs.readdirSync(d);
  } catch {
    return [];
  }
}
function isExecutable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
function byVersionDesc(a, b) {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  return 0;
}
