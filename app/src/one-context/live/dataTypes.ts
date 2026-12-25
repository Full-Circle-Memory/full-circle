import type { LiveSource } from "./api";

/** The types of data Full Circle keeps, in chart and sidebar order. The server places each source (server/src/types.mjs). */
const DATA_TYPES = [
  { id: "msg", name: "Messages", color: "#2a78d6" },
  { id: "mail", name: "Email", color: "#eb6834" },
  { id: "meet", name: "Calendar & meetings", color: "#1baf7a" },
  { id: "docs", name: "Notes & docs", color: "#eda100" },
  { id: "code", name: "Code", color: "#e87ba4" },
  { id: "ai", name: "AI chats", color: "#008300" },
  { id: "web", name: "Browsing & reading", color: "#4a3aa7" },
  { id: "life", name: "Health, money & places", color: "#e34948" },
  { id: "files", name: "Files", color: "#a3a3a3" },
] as const;

const dataType = (id: string) => DATA_TYPES.find((t) => t.id === id) || DATA_TYPES[DATA_TYPES.length - 1];
/** Sources by type of data, in order, leaving out types with none. */
export const byType = (list: LiveSource[]) =>
  DATA_TYPES.map((t) => ({ ...t, sources: list.filter((s) => dataType(s.type).id === t.id) })).filter((t) => t.sources.length);
