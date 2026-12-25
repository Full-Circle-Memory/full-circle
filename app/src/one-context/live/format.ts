import { num } from "./api";

export const local = (d: string) => new Date(`${d}T00:00:00`);
export const fmt = (d: Date | string, o: Intl.DateTimeFormatOptions) => (typeof d === "string" ? local(d) : d).toLocaleDateString("en-US", o);
export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
/** "Dec 14 to 16", "Nov 30 to Dec 2", with the year when it isn't this one. */
export const dates = (from: string, to: string) => {
  const year = String(new Date().getFullYear());
  const o = (d: string): Intl.DateTimeFormatOptions => ({ month: "short", day: "numeric", year: d.startsWith(year) ? undefined : "numeric" });
  if (from === to) return fmt(from, o(from));
  if (from.slice(0, 7) === to.slice(0, 7)) return `${fmt(from, { month: "short", day: "numeric" })} to ${fmt(to, { day: "numeric" })}${from.startsWith(year) ? "" : `, ${from.slice(0, 4)}`}`;
  return `${fmt(from, from.slice(0, 4) === to.slice(0, 4) ? { month: "short", day: "numeric" } : o(from))} to ${fmt(to, o(to))}`;
};
export const hours = (min: number) => (min < 60 ? `${Math.round(min)}m` : `${Math.floor(min / 60)}h${Math.round(min % 60) ? ` ${Math.round(min % 60)}m` : ""}`);
/** "7:05 PM" from minutes since midnight, before it too. short: "7 PM" on the hour. */
export const clockName = (min: number, short = false) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${Math.floor(m / 60) % 12 || 12}${short && m % 60 === 0 ? "" : `:${String(m % 60).padStart(2, "0")}`} ${m < 720 ? "AM" : "PM"}`;
};
/** The day some days before or after another. */
export const step = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 864e5).toISOString().slice(0, 10);
