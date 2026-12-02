// The cellar's own sense: how many bottles are left, whether a wine is ready, and what it is called
// on a row. Pure: a bottle and today in, an answer out.

import type { Resolved } from "potyro";

export const STATES = ["last", "ready", "past", "wait", "open"] as const;
/** last: this is the final year of its window · ready · past its window · wait: too young · open: no window set. */
export type State = (typeof STATES)[number];

const year = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);

export const left = (b: Resolved): number => (typeof b.bottles === "number" && b.bottles > 0 ? Math.floor(b.bottles) : 0);

export const inCellar = (b: Resolved): boolean => left(b) > 0;

/** Where a bottle is in its drinking window, this year. */
export function state(b: Resolved, now: Date): State {
  const from = year(b.drinkFrom);
  const until = year(b.drinkUntil);
  const today = now.getFullYear();
  if (from === null && until === null) return "open";
  if (until !== null && today > until) return "past";
  if (from !== null && today < from) return "wait";
  return until !== null && today === until ? "last" : "ready";
}

/** Bottles to open before the others: the ones whose time is now, or was. */
export const drinkNow = (b: Resolved, now: Date): boolean => inCellar(b) && ["last", "ready", "past"].includes(state(b, now));

/** Soonest end of window first; a wine with no end after those that have one; then by name. */
export function byWindow(a: Resolved, b: Resolved): number {
  const end = (r: Resolved): number => year(r.drinkUntil) ?? Number.MAX_SAFE_INTEGER;
  return end(a) - end(b) || String(a.name ?? "").localeCompare(String(b.name ?? ""));
}

/** "Morgon 2023": the name a person says, with its year when it has one. */
export const title = (b: Resolved): string => [String(b.name ?? "").trim(), year(b.vintage)].filter(Boolean).join(" ");

/** "2026–2030", "from 2026", "until 2030", or nothing. */
export function windowText(b: Resolved): string | null {
  const from = year(b.drinkFrom);
  const until = year(b.drinkUntil);
  if (from !== null && until !== null) return from === until ? String(from) : `${from}–${until}`;
  if (from !== null) return `from ${from}`;
  return until !== null ? `until ${until}` : null;
}

/** The row's second line: who made it and where it is from. */
export const origin = (b: Resolved): string => [b.producer, b.region, b.country].map((v) => String(v ?? "").trim()).filter(Boolean).join(" · ");

/** The same wine again: same name, year and producer, however they were typed. */
export function sameWine(a: Resolved | Record<string, unknown>, b: Resolved | Record<string, unknown>): boolean {
  const key = (r: Record<string, unknown>): string => [r.name, r.vintage ?? "", r.producer ?? ""].map((v) => String(v).trim().toLocaleLowerCase()).join("|");
  return String(a.name ?? "").trim() !== "" && key(a) === key(b);
}

/**
 * When to say a wine's window is closing: a mid-January evening of its last year, while there is
 * still a bottle and that evening is still ahead.
 */
export function remindAt(b: Resolved, now: Date): Date | null {
  const until = year(b.drinkUntil);
  if (until === null || !inCellar(b)) return null;
  const at = new Date(until, 0, 15, 18, 0, 0);
  return at.getTime() > now.getTime() ? at : null;
}

/** ★★★★☆ for 4. */
export const stars = (n: unknown): string => (typeof n === "number" && n >= 1 && n <= 5 ? "★".repeat(Math.round(n)) + "☆".repeat(5 - Math.round(n)) : "");
