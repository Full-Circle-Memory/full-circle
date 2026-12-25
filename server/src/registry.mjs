// Loads every connector in ./connectors. A connector is one file that default-exports:
// { id, name, catalog, kind, unit, sensitive?, permission?, setup?, reads: string[], detect(ctx), sync(ctx) }
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "connectors");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".mjs") && !f.startsWith("_"));
export const CONNECTORS = (await Promise.all(files.map((f) => import(pathToFileURL(path.join(dir, f)).href).then((m) => m.default))))
  .filter(Boolean)
  .sort((a, b) => (a.order ?? 50) - (b.order ?? 50) || a.name.localeCompare(b.name));

const byId = new Map(CONNECTORS.map((c) => [c.id, c]));
export const connector = (id) => byId.get(id);
