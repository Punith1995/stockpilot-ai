/**
 * NSE trading calendar. Past trading days come from the NIFTY 50 index bars (a day the index
 * traded is a trading day). Future days are weekdays minus the holidays listed in engine.json.
 */
import { DAY_MS, IST_OFFSET_MS } from "../../domain/candles.js";
import type { Bars } from "../types.js";
import { isoToDay } from "./bars.js";

export function calendarFromIndex(index: Bars): number[] {
  return Array.from(index.day);
}

/** Weekday of an IST day number: 0 Sunday … 6 Saturday. 1970-01-01 was a Thursday. */
export const weekday = (day: number): number => (day + 4) % 7;

/** IST calendar month key, e.g. 202612, and month-day "MM-DD". */
export function monthKey(day: number): number {
  const d = new Date(day * DAY_MS);
  return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1;
}
export function monthDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(5, 10);
}

/** The next `n` trading days after `day`: known calendar days first, then weekdays that are not holidays. */
export function nextTradingDays(calendar: number[], day: number, n: number, holidays: string[] = []): number[] {
  const hol = new Set(holidays.map(isoToDay));
  const out: number[] = [];
  for (const d of calendar) if (d > day && out.length < n) out.push(d);
  let d = out.length ? out[out.length - 1] : day;
  const lastKnown = calendar.length ? calendar[calendar.length - 1] : -Infinity;
  while (out.length < n) {
    d++;
    if (d <= lastKnown) continue;
    const w = weekday(d);
    if (w !== 0 && w !== 6 && !hol.has(d)) out.push(d);
  }
  return out;
}

/** True after 15:45 IST, when today's daily candle can be treated as closed. */
export function marketClosedFor(nowMs: number, day: number): boolean {
  const istDay = Math.floor((nowMs + IST_OFFSET_MS) / DAY_MS);
  if (istDay > day) return true;
  if (istDay < day) return false;
  const minutes = Math.floor(((nowMs + IST_OFFSET_MS) % DAY_MS) / 60_000);
  return minutes >= 15 * 60 + 45;
}
