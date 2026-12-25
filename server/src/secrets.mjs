// Where Full Circle keeps its own secrets, and the one-time move out of plaintext.
//   mcp:<aiId>     per-AI MCP token. SQLite keeps only its SHA-256 hash (ais.token = "sha256:...").
//   slack:<team>   the user token for a Slack workspace, pasted by the person.
//   lunchmoney     the Lunch Money token, pasted by the person.
//   peer:<devId>   shared sync token with a paired Mac. SQLite keeps only its hash (devices.token).
// Full Circle holds no AI provider key. Older builds kept an OpenAI key (Keychain "astra:openai",
// before that <dataDir>/astra.key); migrateSecrets removes both.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deleteSecret, getSecret, setSecret } from "./keychain.mjs";
import { hashToken, isHashed } from "./security.mjs";
import { CONNECTORS } from "./registry.mjs";
import { secretFor } from "./slack/api.mjs";

/** Legacy: the OpenAI key older builds kept. Only ever deleted now. */
export const LEGACY_AI_KEY = "astra:openai";
export const mcpKey = (aiId) => `mcp:${aiId}`;
export const peerKey = (devId) => `peer:${devId}`;

export const newMcpToken = () => `oc_${crypto.randomBytes(24).toString("base64url")}`;

/** Save a fresh MCP token for an AI: plaintext in the Keychain, hash in SQLite. */
export function storeMcpToken(store, aiId, token) {
  setSecret(mcpKey(aiId), token);
  store.prep("UPDATE ais SET token = ? WHERE id = ?").run(hashToken(token), aiId);
}

/** The AI's MCP token for the Connection tab, or null when it can't be recovered. */
export function mcpTokenFor(ai) {
  if (!ai) return null;
  if (!isHashed(ai.token)) return ai.token; // not migrated yet (Keychain was unavailable)
  return getSecret(mcpKey(ai.id));
}

/** The shared token for a paired Mac, for calls we make to it. */
export function peerTokenFor(peer) {
  if (!peer?.token) return null;
  if (!isHashed(peer.token)) return peer.token;
  return getSecret(peerKey(peer.id));
}

export function storePeerToken(store, devId, token) {
  setSecret(peerKey(devId), token);
  return hashToken(token);
}

/**
 * Move plaintext secrets out of SQLite and the data folder. Safe to run on every start.
 * A row only gets hashed after the Keychain write succeeds (setSecret throws on failure), so a Keychain failure
 * never breaks an already-paired AI or Mac: we just try again next start.
 */
export function migrateSecrets(store, { dataDir, log = () => {} } = {}) {
  const out = { ais: 0, peers: 0, legacy: false };
  for (const a of store.prep("SELECT id, token FROM ais").all()) {
    if (isHashed(a.token)) continue;
    try {
      setSecret(mcpKey(a.id), a.token);
      store.prep("UPDATE ais SET token = ? WHERE id = ?").run(hashToken(a.token), a.id);
      out.ais++;
    } catch (e) {
      log(`could not move an AI token to the Keychain, keeping it for now: ${e.message}`);
    }
  }
  for (const p of store.prep("SELECT id, token FROM devices WHERE self = 0 AND token IS NOT NULL").all()) {
    if (isHashed(p.token)) continue;
    try {
      setSecret(peerKey(p.id), p.token);
      store.prep("UPDATE devices SET token = ? WHERE id = ?").run(hashToken(p.token), p.id);
      out.peers++;
    } catch (e) {
      log(`could not move a peer token to the Keychain, keeping it for now: ${e.message}`);
    }
  }
  // Older builds sent data to an AI provider. Drop its key, spend ledger and cached answers.
  if (getSecret(LEGACY_AI_KEY)) {
    deleteSecret(LEGACY_AI_KEY);
    out.legacy = true;
  }
  if (dataDir) {
    for (const f of ["astra.key", "astra-ledger.json"]) {
      const file = path.join(dataDir, f);
      if (!fs.existsSync(file)) continue;
      try {
        fs.rmSync(file, { force: true });
        out.legacy = true;
      } catch (e) {
        log(`could not remove ${f}: ${e.message}`);
      }
    }
  }
  if (!store.getSetting("legacy_ai_removed", false)) {
    store.prep("DELETE FROM cache WHERE key LIKE 'astra:%' OR key LIKE 'upload:%'").run();
    for (const k of ["astra_enabled", "astra_daily_cap"]) store.prep("DELETE FROM settings WHERE key = ?").run(k);
    store.setSetting("legacy_ai_removed", true);
  }
  if (out.ais || out.peers) log(`moved secrets to the Keychain: ${out.ais} AI tokens, ${out.peers} peer tokens`);
  if (out.legacy) log("removed the AI provider key and ledger older builds kept");
  return out;
}

/** Remove every secret Full Circle owns (not account secrets, which belong to the account module). */
export function deleteAllSecrets(store) {
  for (const a of store.prep("SELECT id FROM ais").all()) deleteSecret(mcpKey(a.id));
  for (const p of store.prep("SELECT id FROM devices WHERE self = 0").all()) deleteSecret(peerKey(p.id));
  for (const w of store.source("slack").config.workspaces || []) deleteSecret(secretFor(w.team));
  for (const c of CONNECTORS) if (c.provider) deleteSecret(c.provider.secret);
  deleteSecret(LEGACY_AI_KEY);
}
