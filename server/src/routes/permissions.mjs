// Permission state for the Grant Access screen. The native app owns the real macOS prompts
// (window.ocNative); the daemon only knows Full Disk Access and which sources are blocked.
import { CONNECTORS } from "../registry.mjs";
import { hasFullDiskAccess } from "../sync.mjs";

export default function ({ on, store, sync, emit }) {
  const enabled = () => CONNECTORS.map((c) => ({ id: c.id, ...store.source(c.id) })).filter((s) => s.enabled);

  on("GET", "/api/permissions", () => ({
    fullDiskAccess: hasFullDiskAccess(),
    blocked: enabled().filter((s) => s.state === "needs_permission").map((s) => s.id),
    native: false,
  }));

  // Called by the app after a grant changes. Sources that were blocked or never synced get
  // queued; each sync re-detects first, so ones still blocked just skip.
  on("POST", "/api/permissions/recheck", async () => {
    const stale = enabled().filter((s) => s.state === "needs_permission" || !s.last_sync_at).map((s) => s.id);
    await sync.detectAll();
    for (const id of stale) sync.enqueue(id);
    emit("sources");
    return { fullDiskAccess: hasFullDiskAccess(), queued: stale };
  });
}
