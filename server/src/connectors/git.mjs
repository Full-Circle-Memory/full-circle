// Your own commits across local git repos. One item per repo per day. Read-only git commands only.
import fs from "node:fs";
import path from "node:path";
import { HOME, run, which, probe, dayKey, dayLabel, timeLabel, startOfDay, dirSize } from "../util.mjs";
import { upsertChunked } from "./_common.mjs";

const DEFAULT_ROOTS = [path.join(HOME, "Code")];
const SKIP = new Set(["node_modules", "Library", ".Trash", "vendor", "Pods", "build", "dist"]);
const git = () => which("git") || "/usr/bin/git";
const expand = (p) => String(p || "").replace(/^~(?=$|\/)/, HOME);

function roots(ctx) {
  const extra = Array.isArray(ctx.config?.roots) ? ctx.config.roots.map(expand) : [];
  return [...new Set([...DEFAULT_ROOTS, ...extra])].filter((r) => probe(r) === "ok");
}

/** Repos at depth 0..2 under each root. Only real .git dirs (worktrees and submodules repeat history). */
function findRepos(rootList) {
  const out = new Set();
  const visit = (dir, depth) => {
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (ents.some((e) => e.name === ".git" && e.isDirectory())) {
      out.add(dir);
      return;
    }
    if (depth >= 2) return;
    for (const e of ents) if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name)) visit(path.join(dir, e.name), depth + 1);
  };
  for (const r of rootList) visit(r, 0);
  return [...out];
}

async function cfg(args) {
  try {
    return (await run(git(), args, { timeout: 10_000 })).trim().toLowerCase();
  } catch {
    return "";
  }
}

const RS = "\x1e",
  US = "\x1f";
/** Cursors from before AI commits were marked read the whole window again. */
const VERSION = 2;
const AI = /claude|codex|copilot|cursor|devin|gemini|openai|anthropic|\baider\b|\bamp\b|\[bot\]|\bbot\b/i;

async function commits(repo, sinceMs) {
  const out = await run(
    git(),
    ["-C", repo, "log", "--all", "--no-merges", `--since=${new Date(sinceMs).toISOString()}`, `--format=${RS}%H${US}%ae${US}%an${US}%at${US}%(trailers:key=Co-Authored-By,valueonly,separator=%x2C)${US}%s`, "--shortstat"],
    { timeout: 60_000 },
  );
  const list = [];
  for (const rec of out.split(RS)) {
    if (!rec.trim()) continue;
    const [head, ...rest] = rec.split("\n");
    const [hash, email, name, at, helpers, subject] = head.split(US);
    const stat = rest.join(" ").trim();
    const m = (re) => Number((stat.match(re) || [])[1] || 0);
    list.push({ hash, email: (email || "").toLowerCase(), name, ts: Number(at) * 1000, subject: subject || "", ai: AI.test(`${name} ${helpers}`), files: m(/(\d+) files? changed/), add: m(/(\d+) insertions?/), del: m(/(\d+) deletions?/) });
  }
  return list;
}

export default {
  id: "git",
  name: "Git commits",
  catalog: "github",
  kind: "Code",
  unit: "repo-days",
  window: 180,
  order: 40,
  reads: ["Commits you authored in repos under ~/Code", "Commit messages and change sizes", "Whether an AI helped write a commit", "Grouped by repo and day"],
  never: ["Never reads file contents or diffs", "Never pushes, pulls, or changes a repo"],

  async detect(ctx) {
    if (!fs.existsSync(git())) return { state: "not_found", detail: "Git isn't installed" };
    const rs = roots(ctx);
    if (!rs.length) return { state: "not_found", detail: "No ~/Code folder. Add a folder with your repos" };
    const repos = findRepos(rs);
    if (!repos.length) return { state: "not_found", detail: "No git repos found" };
    return { state: "available", detail: `${repos.length} repos` };
  },

  async sync(ctx) {
    const prev = (ctx.cursor?.v === VERSION && ctx.cursor.repos) || {};
    const next = {};
    const globalEmail = await cfg(["config", "--global", "user.email"]);
    const repos = findRepos(roots(ctx));
    let bytes = 0,
      total = 0,
      skipped = 0;
    for (const repo of repos) {
      const emails = new Set([globalEmail, ...(ctx.config?.emails || []).map((e) => String(e).toLowerCase())].filter(Boolean));
      const local = await cfg(["-C", repo, "config", "user.email"]);
      if (local) emails.add(local);
      const last = prev[repo] || 0;
      const from = last ? Math.max(ctx.since, startOfDay(last)) : ctx.since;
      let list;
      try {
        list = (await commits(repo, from)).filter((c) => emails.has(c.email) && c.ts >= from);
      } catch {
        skipped++;
        continue;
      }
      next[repo] = list.reduce((m, c) => Math.max(m, c.ts), last);
      if (!list.length) continue;
      bytes += dirSize(path.join(repo, ".git"), 5000);
      const name = path.basename(repo);
      const byDay = new Map();
      for (const c of list) {
        const k = dayKey(c.ts);
        if (!byDay.has(k)) byDay.set(k, []);
        byDay.get(k).push(c);
      }
      const items = [];
      for (const [day, cs] of byDay) {
        cs.sort((a, b) => a.ts - b.ts);
        const add = cs.reduce((a, c) => a + c.add, 0),
          del = cs.reduce((a, c) => a + c.del, 0);
        const lastTs = cs[cs.length - 1].ts;
        items.push({
          ext_id: `${repo}:${day}`,
          kind: "commits",
          title: `${name} · ${cs.length} commit${cs.length === 1 ? "" : "s"}`,
          body: [
            `${cs.length} commit${cs.length === 1 ? "" : "s"} to ${name} on ${dayLabel(lastTs)} (+${add} −${del})`,
            ...cs.map((c) => `${timeLabel(c.ts)}  ${c.hash.slice(0, 7)}  ${c.subject}  (${c.files} file${c.files === 1 ? "" : "s"}, +${c.add} −${c.del})`),
          ].join("\n"),
          ts: lastTs,
          people: [],
          meta: { repo: name, path: repo, day, commits: cs.length, additions: add, deletions: del, ai: cs.filter((c) => c.ai).map((c) => c.hash.slice(0, 7)) },
        });
      }
      upsertChunked(ctx, items);
      total += list.length;
    }
    ctx.setCursor({ v: VERSION, repos: next });
    ctx.setSourceBytes(bytes);
    ctx.log(`${repos.length} repos, ${total} commits${skipped ? `, ${skipped} repos skipped` : ""}`);
  },
};
