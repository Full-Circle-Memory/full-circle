// Slack's message markup, as someone would read it.
const SKIP = new Set(["channel_join", "channel_leave", "channel_topic", "channel_purpose", "channel_name", "channel_archive", "channel_unarchive", "group_join", "group_leave", "group_topic", "group_purpose", "group_name", "bot_add", "bot_remove", "pinned_item", "unpinned_item", "reminder_add", "tombstone", "channel_convert_to_private", "channel_posting_permissions"]);
export const isMessage = (m) => m.type === "message" && !SKIP.has(m.subtype) && !m.hidden;

/** Ids mentioned in a message, so their names can be looked up first. */
export const mentioned = (text) => [...String(text || "").matchAll(/<@([UW][A-Z0-9]+)/g)].map((m) => m[1]);

export function plain(text, name = () => null) {
  return String(text || "")
    .replace(/<@([UW][A-Z0-9]+)(?:\|([^>]+))?>/g, (_, id, label) => `@${name(id) || label || "someone"}`)
    .replace(/<#[CG][A-Z0-9]+(?:\|([^>]*))?>/g, (_, label) => `#${label || "channel"}`)
    .replace(/<!subteam\^[A-Z0-9]+(?:\|@?([^>]+))?>/g, (_, label) => `@${label || "group"}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<!date\^[^|>]*\|([^>]*)>/g, "$1")
    .replace(/<((?:https?|mailto|tel)[^|>]*)\|([^>]+)>/g, (_, url, label) => (url.includes(label) ? label : `${label} (${url})`))
    .replace(/<((?:https?|mailto|tel)[^>]*)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

/** The words of a message. Files show by name only, their contents stay in Slack. */
export function wordsOf(m, name) {
  const files = (m.files || []).map((f) => f.name || f.title).filter(Boolean);
  const text = plain(m.text, name) || (m.attachments || []).map((a) => plain(a.fallback || a.text, name)).filter(Boolean)[0] || "";
  return [text, files.length && `(shared ${files.join(", ")})`].filter(Boolean).join(" ");
}
