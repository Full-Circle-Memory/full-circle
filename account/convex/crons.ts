import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
// Drop spent challenges, links, device codes, pair requests, expired sessions and old rate-limit rows.
crons.daily("sweep", { hourUTC: 9, minuteUTC: 0 }, internal.db.sweep);
export default crons;
