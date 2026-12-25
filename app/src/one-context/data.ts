import bee from "@shared/icons/bee.png";
import gcal from "@shared/icons/google-calendar.svg";
import gmail from "@shared/icons/gmail.svg";
import notes from "@shared/icons/apple-notes.png";
import imessage from "@shared/icons/imessage.png";
import finder from "@shared/icons/finder.png";
import claude from "@shared/icons/claude.png";
import chatgpt from "@shared/icons/chatgpt.png";

/** Brand icon files. `bare` logos have no tile of their own and get one. */
export const ICONS = {
  bee: { src: bee, bare: false },
  gcal: { src: gcal, bare: true },
  gmail: { src: gmail, bare: true },
  notes: { src: notes, bare: false },
  imsg: { src: imessage, bare: false },
  files: { src: finder, bare: false },
  claude: { src: claude, bare: false },
  chatgpt: { src: chatgpt, bare: false },
} as const;
export type IconId = keyof typeof ICONS;

/* ------------------------------------------------------------- catalog */

const CATALOG_ICONS = import.meta.glob("../../../shared/icons/catalog/*.png", { eager: true, import: "default" }) as Record<string, string>;

/** Icons for the sources that exist. `own` uses a brand icon above, else the App Store icon. */
export interface CatalogItem {
  id: string;
  name: string;
  src?: string;
  own?: IconId;
}
const OWN: Record<string, IconId> = { bee: "bee", imsg: "imsg", notes: "notes", files: "files" };
const IDS = "aider applecalendar applehealth applemail arc bee books calls chatgpt chrome claudecode cline codex contacts cursor files gemini github imsg location lunchmoney notes obsidian opencode photos podcasts recentfiles reminders safari screentime slack spark voicememos whatsapp windsurf".split(" ");
export const CATALOG: CatalogItem[] = IDS.map((id) => ({ id, name: id, own: OWN[id], src: CATALOG_ICONS[`../../../shared/icons/catalog/${id}.png`] }));
