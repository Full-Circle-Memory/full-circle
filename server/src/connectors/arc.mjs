// Arc browsing history (every profile), grouped by site and day. Read-only.
import path from "node:path";
import { LIB } from "../util.mjs";
import { chromiumConnector } from "./_chromium.mjs";

export default chromiumConnector({
  id: "arc",
  name: "Arc",
  catalog: "arc",
  root: path.join(LIB, "Application Support/Arc/User Data"),
  order: 32,
});
