// Aider chat logs: .aider.chat.history.md in repos under ~/Code (and similar), three levels
// deep. Each "# aider chat started at" block is one session. Lines starting "####" are your
// prompts, "> " lines are Aider's own output (skipped), the rest is the model's reply.
import path from "node:path";
import fs from "node:fs";
import { addFile, addPrompt, addReply, addTool, newAgg, stamp, syncByMtime, toItem, under, walkAll } from "./_coding.mjs";

const NAME = ".aider.chat.history.md";
const ROOTS = () => ["Code", "Projects", "Developer", "src", "dev", "repos"].map((d) => under(d));

function files() {
  const out = [];
  for (const r of ROOTS()) for (const f of walkAll(r, { match: (n) => n === NAME, maxDepth: 3 })) out.push(f);
  return out;
}

const START = /^# aider chat started at (.+)$/m;

export function parseAider(text, repo, mtimeMs) {
  const blocks = text.split(/^(?=# aider chat started at )/m).filter((b) => START.test(b));
  return blocks.map((b, i) => {
    const started = Date.parse(b.match(START)[1].trim().replace(" ", "T")) || 0;
    const a = newAgg();
    a.sessionId = `${b.match(START)[1].trim()}`;
    stamp(a, started);
    let prompt = [],
      reply = [];
    const flush = () => {
      if (prompt.length) addPrompt(a, prompt.join("\n"), started);
      if (reply.join("").trim()) addReply(a, "Aider", reply.join("\n").trim(), started);
      prompt = [];
      reply = [];
    };
    for (const line of b.split("\n").slice(1)) {
      if (line.startsWith("#### ")) {
        if (reply.length) flush();
        prompt.push(line.slice(5));
      } else if (line.startsWith("> ") || line === ">") {
        const m = line.match(/^> (?:Main model|Model): (\S+)/);
        if (m) a.model = m[1];
        const f = line.match(/^> (?:Added (.+?) to the chat|Applied edit to (.+))\.?$/);
        if (f) addFile(a, path.resolve(repo, (f[1] || f[2]).trim()));
        if (/^> Applied edit to /.test(line)) addTool(a, "edit");
      } else {
        if (prompt.length && !reply.length) {
          addPrompt(a, prompt.join("\n"), started);
          prompt = [];
        }
        reply.push(line);
      }
    }
    flush();
    // Only the newest block can still be running; give it the file's mtime as its end.
    if (i === blocks.length - 1 && mtimeMs > started && mtimeMs - started < 12 * 3600e3) stamp(a, mtimeMs);
    return a;
  });
}

export default {
  id: "aider",
  name: "Aider",
  catalog: "aider",
  kind: "Coding",
  unit: "sessions",
  coding: true,
  window: 365,
  order: 24,
  reads: ["Your prompts and Aider's replies from .aider.chat.history.md in your repos", "Files added to each chat"],
  never: ["Never reads your code", "Never writes to your repos"],

  async detect() {
    const n = files().length;
    return n ? { state: "available", detail: `${n} repos with Aider history` } : { state: "not_found", detail: "No Aider history in your code folders" };
  },

  async sync(ctx) {
    await syncByMtime(ctx, {
      files: files(),
      build(f, m) {
        const repo = path.dirname(f);
        return parseAider(fs.readFileSync(f, "utf8"), repo, m)
          .filter((a) => a.turns)
          .map((a) => toItem(a, { agent: "aider", agentName: "Aider", ext_id: `aider:${repo}:${a.sessionId}`, repo }));
      },
    });
  },
};
