// Windsurf (Codeium). Cascade keeps its chat history encrypted on disk (~/.codeium/windsurf/cascade),
// so there is nothing readable yet. Detect only, never fake sessions. Cline or Roo inside
// Windsurf are picked up by the Cline source.
import fs from "node:fs";
import { notInstalled, under } from "./_coding.mjs";

const installed = () =>
  [under("Library/Application Support/Windsurf"), under(".codeium/windsurf"), "/Applications/Windsurf.app"].some((p) => fs.existsSync(p));

export default {
  id: "windsurf",
  name: "Windsurf",
  catalog: "windsurf",
  kind: "Coding",
  unit: "sessions",
  coding: true,
  window: 365,
  order: 27,
  reads: ["Nothing yet: Windsurf stores its chats encrypted"],
  never: ["Never writes to Windsurf"],

  async detect() {
    if (!installed()) return notInstalled;
    return { state: "not_found", detail: "Windsurf keeps its chats encrypted, so there is nothing to read yet" };
  },

  async sync(ctx) {
    ctx.log("nothing readable");
  },
};
