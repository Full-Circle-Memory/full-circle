// Google Chrome browsing history (every profile), grouped by site and day. Read-only.
import path from "node:path";
import { LIB } from "../util.mjs";
import { chromiumConnector } from "./_chromium.mjs";

export default chromiumConnector({
  id: "chrome",
  name: "Chrome",
  catalog: "chrome",
  root: path.join(LIB, "Application Support/Google/Chrome"),
  order: 31,
});
