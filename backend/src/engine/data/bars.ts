/**
 * Column-based daily bars: building, merging, slicing and the unadjusted-gap check.
 */
import type { Candle } from "../../domain/candles.js";
import { DAY_MS, IST_OFFSET_MS } from "../../domain/candles.js";
import type { Bars } from "../types.js";

export const istDay = (ms: number): number => Math.floor((ms + IST_OFFSET_MS) / DAY_MS);
export const dayToMs = (day: number): number => day * DAY_MS - IST_OFFSET_MS; // 00:00 IST of that day
export const dayToIso = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const isoToDay = (iso: string): number => {
  const ms = Date.parse(`${iso.trim()}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new Error(`Bad date: ${iso}`);
  return Math.floor(ms / DAY_MS);
};

/** Builds bars from candles: one bar per IST day (the last one wins), invalid rows dropped. */
export function barsFromCandles(symbol: string, candles: Candle[]): Bars {
  const byDay = new Map<number, Candle>();
  for (const c of candles) {
    if (![c.open, c.high, c.low, c.close].every((x) => Number.isFinite(x) && x > 0)) continue;
    byDay.set(istDay(c.time), c);
  }
  const days = [...byDay.keys()].sort((a, b) => a - b);
  const b = emptyBars(symbol, days.length);
  days.forEach((d, i) => {
    const c = byDay.get(d)!;
    b.day[i] = d; b.o[i] = c.open; b.h[i] = c.high; b.l[i] = c.low; b.c[i] = c.close; b.v[i] = Number.isFinite(c.volume) ? c.volume : 0;
  });
  return b;
}

export function emptyBars(symbol: string, n: number): Bars {
  return { symbol, day: new Int32Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n), length: n };
}

export function barsToCandles(b: Bars): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < b.length; i++) out.push({ time: dayToMs(b.day[i]), open: b.o[i], high: b.h[i], low: b.l[i], close: b.c[i], volume: b.v[i] });
  return out;
}

/** Newer bars replace older ones on the same day. */
export function mergeBars(oldBars: Bars | undefined, fresh: Bars): Bars {
  if (!oldBars || oldBars.length === 0) return fresh;
  return barsFromCandles(fresh.symbol, [...barsToCandles(oldBars), ...barsToCandles(fresh)]);
}

/** Bars up to and including `day`. */
export function barsUntil(b: Bars, day: number): Bars {
  let n = 0;
  while (n < b.length && b.day[n] <= day) n++;
  return sliceBars(b, 0, n);
}

export function sliceBars(b: Bars, from: number, to: number): Bars {
  const n = Math.max(0, to - from);
  return { symbol: b.symbol, day: b.day.slice(from, to), o: b.o.slice(from, to), h: b.h.slice(from, to), l: b.l.slice(from, to), c: b.c.slice(from, to), v: b.v.slice(from, to), length: n };
}

/**
 * One-day moves larger than `pct` (open or close against the previous close). Kite adjusts daily history
 * for splits and bonuses, but such jumps can mean an adjustment was missed, so they are reported.
 */
export function suspectGaps(b: Bars, pct: number): { day: number; movePct: number }[] {
  const out: { day: number; movePct: number }[] = [];
  for (let i = 1; i < b.length; i++) {
    const prev = b.c[i - 1];
    const move = Math.max(Math.abs(b.o[i] / prev - 1), Math.abs(b.c[i] / prev - 1)) * 100;
    if (move > pct) out.push({ day: b.day[i], movePct: Math.round(move * 10) / 10 });
  }
  return out;
}
