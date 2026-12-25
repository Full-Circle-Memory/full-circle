// What type of data each source holds. One place decides it, so the overview chart and the
// sidebar always agree. The app owns the labels and colors (live/types.ts), in this same order.
export const TYPES = ["msg", "mail", "meet", "docs", "code", "ai", "web", "life", "files"];

const BY_ID = {
  imessage: "msg", whatsapp: "msg", calls: "msg", contacts: "msg", slack: "msg",
  mail: "mail", spark: "mail",
  calendar: "meet", bee: "meet",
  notes: "docs", obsidian: "docs", reminders: "docs",
  git: "code", cursor: "code", aider: "code", cline: "code", opencode: "code", windsurf: "code",
  claudecode: "ai", codex: "ai", gemini: "ai", chatgpt: "ai",
  arc: "web", chrome: "web", safari: "web", books: "web", podcasts: "web",
  screentime: "life", photos: "life", location: "life", health: "life", lunchmoney: "life",
  files: "files", recentfiles: "files", voicememos: "files",
};
// A connector added later lands by its kind until it gets a line above.
const BY_KIND = {
  Messages: "msg", Calls: "msg", People: "msg", Email: "mail", Calendar: "meet", Ambient: "meet", Notes: "docs", Tasks: "docs",
  Code: "code", Coding: "code", "AI chats": "ai", Browsing: "web", Reading: "web", Listening: "web", Activity: "life", Photos: "life", Health: "life", Money: "life",
};

export const typeOf = (id, kind) => BY_ID[id] || BY_KIND[kind] || "files";
/** True when a source was placed on purpose, by id or kind, instead of falling to Files. */
export const isMapped = (id, kind) => !!(BY_ID[id] || BY_KIND[kind]);
