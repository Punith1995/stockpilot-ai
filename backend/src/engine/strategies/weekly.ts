/**
 * Weekly candles built from daily candles, Monday to Friday. A week counts as complete only on its
 * Friday bar, or from the first bar of a later week (when Friday was a holiday). Strategies only
 * read complete weeks, so a weekly value never changes after it is first used. Weekend special
 * sessions (e.g. Muhurat trading) are left out of the weekly candles.
 */
import { ema } from "../indicators.js";
import type { Bars } from "../types.js";

/** Day of week of an IST day number: 0 Sunday … 5 Friday, 6 Saturday (day 0 was a Thursday). */
export const weekday = (day: number) => (day + 4) % 7;
/** Monday-start week number. */
export const weekId = (day: number) => Math.floor((day + 3) / 7);

export interface WeeklySeries {
  weekIds: number[]; // ascending, one per week that has weekday bars
  o: number[]; h: number[]; l: number[]; c: number[]; v: number[];
  lastDay: number[]; // day of the last weekday bar of each week
  /** For daily bar i: index into the weekly arrays of the latest complete week, or −1. */
  completeAt: Int32Array;
}

export function weeklySeries(b: Bars): WeeklySeries {
  const w: WeeklySeries = { weekIds: [], o: [], h: [], l: [], c: [], v: [], lastDay: [], completeAt: new Int32Array(b.length).fill(-1) };
  let k = -1;
  for (let i = 0; i < b.length; i++) {
    const day = b.day[i], wd = weekday(day);
    if (wd >= 1 && wd <= 5) {
      const id = weekId(day);
      if (k < 0 || w.weekIds[k] !== id) {
        k++;
        w.weekIds.push(id); w.o.push(b.o[i]); w.h.push(b.h[i]); w.l.push(b.l[i]); w.c.push(b.c[i]); w.v.push(b.v[i]); w.lastDay.push(day);
      } else {
        w.h[k] = Math.max(w.h[k], b.h[i]); w.l[k] = Math.min(w.l[k], b.l[i]); w.c[k] = b.c[i]; w.v[k] += b.v[i]; w.lastDay[k] = day;
      }
    }
    // the week of this bar is complete on its Friday; otherwise the previous week is the latest complete one
    const cur = weekId(day);
    if (k >= 0 && w.weekIds[k] === cur) w.completeAt[i] = wd === 5 || wd === 6 || wd === 0 ? k : k - 1;
    else w.completeAt[i] = k; // a weekend bar: the last weekday week is complete
  }
  return w;
}

/** Weekly EMA of complete weeks, and whether it is rising, per daily bar. NaN until warmed up. */
export function weeklyTrend(b: Bars, period: number): { close: Float64Array; ema: Float64Array; rising: Uint8Array } {
  const w = weeklySeries(b);
  const e = ema(Float64Array.from(w.c), period);
  const close = new Float64Array(b.length).fill(NaN), em = new Float64Array(b.length).fill(NaN), rising = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) {
    const k = w.completeAt[i];
    if (k < 1) continue;
    close[i] = w.c[k];
    em[i] = e[k];
    rising[i] = e[k] > e[k - 1] ? 1 : 0;
  }
  return { close, ema: em, rising };
}

/** Complete weekly candles only (for the weekly chart). time = the week's last bar day. */
export function completeWeeks(b: Bars): { day: number; o: number; h: number; l: number; c: number; v: number }[] {
  if (!b.length) return [];
  const w = weeklySeries(b);
  const last = w.completeAt[b.length - 1];
  const out = [];
  for (let k = 0; k <= last; k++) out.push({ day: w.lastDay[k], o: w.o[k], h: w.h[k], l: w.l[k], c: w.c[k], v: w.v[k] });
  return out;
}
