/**
 * Long-term technicals from weekly candles: last-year performance, worst drop in the year, and weekly trend.
 * These describe what happened and where the trend is now. They do not forecast future returns.
 */
import type { Candle } from "../domain/candles.js";
import { computeFrame, lastClosedIndex, uptrendAt } from "./evaluate.js";
import { rsi } from "../indicators/index.js";

export interface LongTerm {
  ret52w: number | null; // percent change over the last 52 weekly candles
  maxDrawdown52w: number | null; // worst percent fall from a previous high within the year (negative)
  weeklyUptrend: boolean;
  weeklyMacdUp: boolean;
  weeklyRsi: number | null;
  techScore: number; // 0 to 5 checks passed
}

export const LONG_TERM_MAX = 5;

export function longTermMetrics(weekly: Candle[]): LongTerm | null {
  const i = lastClosedIndex(weekly);
  if (i < 30) return null; // need enough weeks for the weekly indicators to settle
  const year = weekly.slice(Math.max(0, i - 51), i + 1);
  const first = year[0].close, last = year[year.length - 1].close;
  const ret52w = first > 0 ? ((last - first) / first) * 100 : null;

  let peak = -Infinity, worst = 0;
  for (const c of year) {
    peak = Math.max(peak, c.close);
    if (peak > 0) worst = Math.min(worst, (c.close - peak) / peak * 100);
  }

  const f = computeFrame(weekly);
  const up = uptrendAt(f, i);
  const macdUp = f.macdLine[i] != null && f.macdSignal[i] != null && f.macdLine[i]! > f.macdSignal[i]! && (f.macdHist[i] ?? 0) > 0;
  const r = rsi(weekly.map((c) => c.close), 14)[i];

  const checks = [
    up,
    macdUp,
    r != null && r >= 50 && r <= 75,
    ret52w != null && ret52w > 0,
    worst > -25,
  ];
  return {
    ret52w: ret52w == null ? null : Math.round(ret52w * 10) / 10,
    maxDrawdown52w: Math.round(worst * 10) / 10,
    weeklyUptrend: up,
    weeklyMacdUp: macdUp,
    weeklyRsi: r == null ? null : Math.round(r * 10) / 10,
    techScore: checks.filter(Boolean).length,
  };
}
