/**
 * Builds a Dataset: lines up every symbol's bars against the NSE trading calendar
 * (taken from the NIFTY 50 index bars) and attaches the reference data.
 */
import type { Bars, Dataset, FundamentalsTable, ResultsCalendar, Universe } from "../types.js";
import { calendarFromIndex } from "./calendar.js";

export interface DatasetInput {
  bars: Map<string, Bars>;
  index: Bars;
  universe: Universe;
  sectors?: Map<string, string>;
  etfs?: string[];
  fundamentals?: FundamentalsTable | null;
  results?: ResultsCalendar | null;
  warnings?: string[];
  liveDay?: number | null;
}

/** last[d] = index of the last bar on or before calendar day d, or -1. */
export function alignToCalendar(days: number[], b: Bars): Int32Array {
  const out = new Int32Array(days.length).fill(-1);
  let j = -1;
  for (let d = 0; d < days.length; d++) {
    while (j + 1 < b.length && b.day[j + 1] <= days[d]) j++;
    out[d] = j;
  }
  return out;
}

export function buildDataset(x: DatasetInput): Dataset {
  const days = calendarFromIndex(x.index);
  const last = new Map<string, Int32Array>();
  for (const [sym, b] of x.bars) last.set(sym, alignToCalendar(days, b));
  return {
    days,
    bars: x.bars,
    last,
    index: x.index,
    indexLast: alignToCalendar(days, x.index),
    universe: x.universe,
    sectors: x.sectors ?? new Map(),
    etfs: new Set(x.etfs ?? []),
    fundamentals: x.fundamentals ?? null,
    results: x.results ?? null,
    warnings: x.warnings ?? [],
    liveDay: x.liveDay ?? null,
  };
}

/** First calendar index on or after `day`. */
export function dayIndexOnOrAfter(days: number[], day: number): number {
  let lo = 0, hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid] < day) lo = mid + 1; else hi = mid;
  }
  return lo;
}
