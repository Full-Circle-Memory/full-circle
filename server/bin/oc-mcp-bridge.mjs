#!/usr/bin/env node
// stdio ⇄ HTTP bridge so apps that only speak stdio MCP (Claude Desktop's config file) can reach
// Full Circle. Usage: node oc-mcp-bridge.mjs http://127.0.0.1:47615/mcp/<token>
import readline from "node:readline";

const url = process.argv[2];
if (!url) {
  process.stderr.write("usage: oc-mcp-bridge <mcp url>\n");
  process.exit(2);
}
// The URL carries this AI's token, so it may only ever go to the local daemon.
let target;
try {
  target = new URL(url);
} catch {}
if (!target || target.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(target.hostname) || !target.pathname.startsWith("/mcp/")) {
  process.stderr.write("oc-mcp-bridge: the URL must be http://127.0.0.1:<port>/mcp/<token>\n");
  process.exit(2);
}
const rl = readline.createInterface({ input: process.stdin });
const write = (o) => process.stdout.write(JSON.stringify(o) + "\n");

rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: line,
    });
    if (r.status === 202) return;
    const text = await r.text();
    if (text) process.stdout.write(text.trim() + "\n");
  } catch (e) {
    if (msg.id !== undefined)
      write({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: `Full Circle is not running (${e.message}). Open the Full Circle app.` } });
  }
});
