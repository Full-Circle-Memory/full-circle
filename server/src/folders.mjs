// The folders someone picked for a source: read, add, drop. One list per source, kept in its config.
import path from "node:path";
import { HOME, probe } from "./util.mjs";

const expand = (p) => String(p || "").replace(/^~(?=$|\/)/, HOME);
const clean = (p) => path.normalize(expand(p)).replace(/(.)\/+$/, "$1");
/** True when a file or folder sits in this folder. "/a/Doc" doesn't hold "/a/Documents". */
export const inside = (p, folder) => p === folder || p.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

/** Every folder picked. The first builds kept one, as `folder` or a plain string. */
export function foldersOf(config) {
  const c = config || {};
  const list = [...(Array.isArray(c.folders) ? c.folders : [c.folders]), c.folder];
  return [...new Set(list.filter((f) => typeof f === "string" && f.trim()).map(clean))];
}
/** The folders to walk. One inside another is already covered. */
export const roots = (config) => foldersOf(config).filter((f, i, all) => !all.some((o) => o !== f && inside(f, o)));

const LIBRARY = path.join(HOME, "Library");
/** Whether these folders bring a file in. Picking your whole home doesn't bring app caches and logs along. */
export const covers = (folders, p) => folders.some((f) => inside(p, f) && (!inside(p, LIBRARY) || inside(f, LIBRARY)));
/** The folder to step over inside this one, if any. */
export const skipIn = (folder) => (inside(folder, LIBRARY) ? null : LIBRARY);

/** The config with this list of folders, and the single-folder setting gone. */
export function withFolders(config, folders) {
  const { folder, ...rest } = config || {};
  return { ...rest, folders: foldersOf({ folders }) };
}

/** Moves the single-folder setting to the list, once. */
export function migrateFolders(store, id) {
  const c = store.source(id).config;
  if (c.folder || typeof c.folders === "string") store.updateSource(id, { config: withFolders(c, foldersOf(c)) });
}

const pathOf = "json_extract(meta, '$.path')";
/** Deletes what came from folders that are no longer picked, and forgets those files so a re-pick reads them again. */
export function forgetOutside(store, id) {
  const keep = roots(store.source(id).config);
  const gone = [];
  for (const r of store.prep(`SELECT id, ${pathOf} p FROM items WHERE source = ? AND device = ? AND ${pathOf} IS NOT NULL`).iterate(id, store.deviceId))
    if (!covers(keep, r.p)) gone.push(r.id);
  store.tx(() => {
    for (const i of gone) store.prep("DELETE FROM items WHERE id = ?").run(i);
  });
  const cursor = JSON.parse(store.source(id).cursor || "null");
  if (cursor?.files) {
    const files = Object.fromEntries(Object.entries(cursor.files).filter(([p]) => covers(keep, p)));
    store.updateSource(id, { cursor: JSON.stringify({ ...cursor, files }) });
  }
  return gone.length;
}

/** The list for the source's page: [{ path, name, where, state: ok | missing | denied, count }]. */
export function folderList(store, id, suggested = []) {
  const paths = store.prep(`SELECT ${pathOf} p FROM items WHERE source = ? AND device = ?`).all(id, store.deviceId).map((r) => r.p || "");
  return foldersOf(store.source(id).config).map((f) => {
    const s = probe(f);
    return { path: f, name: suggested.find((x) => x.path === f)?.name || path.basename(f) || f, where: path.dirname(f).replace(HOME, "~"), state: s === "ok" || s === "denied" ? s : "missing", count: paths.filter((p) => inside(p, f)).length };
  });
}
