/**
 * Long-term technicals from weekly candles: weekly trend and strength only.
 * Past one-year returns are deliberately not used for ranking. These describe where the trend is now;
 * they do not forecast future returns.
 */
import type { Candle } from "../domain/candles.js";
import { computeFrame, lastClosedIndex, uptrendAt } from "./evaluate.js";
import { adx, rsi, supertrend } from "../indicators/index.js";

export interface LongTerm {
  weeklyUptrend: boolean; // weekly EMA 9 above EMA 21 and close above EMA 21
  weeklySupertrendUp: boolean; // weekly Supertrend (10, 3) bullish
  weeklyMacdUp: boolean; // weekly MACD above its signal line with positive histogram
  weeklyRsi: number | null;
  weeklyAdx: number | null;
  techScore: number; // 0 to 5 checks passed: uptrend, MACD up, RSI 50 to 75, ADX above 20 with +DI above -DI, Supertrend up
}

export const LONG_TERM_MAX = 5;

export function longTermMetrics(weekly: Candle[]): LongTerm | null {
  const i = lastClosedIndex(weekly);
  if (i < 30) return null; // need enough weeks for the weekly indicators to settle

  const f = computeFrame(weekly);
  const up = uptrendAt(f, i);
  const macdUp = f.macdLine[i] != null && f.macdSignal[i] != null && f.macdLine[i]! > f.macdSignal[i]! && (f.macdHist[i] ?? 0) > 0;
  const r = rsi(weekly.map((c) => c.close), 14)[i];
  const { adx: adxS, plusDI, minusDI } = adx(weekly.slice(0, i + 1), 14);
  const a = adxS[i];
  const trendStrength = a != null && a > 20 && plusDI[i] != null && minusDI[i] != null && plusDI[i]! > minusDI[i]!;
  const superUp = supertrend(weekly, 10, 3).dir[i] === 1;

  const checks = [
    up,
    macdUp,
    r != null && r >= 50 && r <= 75,
    trendStrength,
    superUp,
  ];
  return {
    weeklyUptrend: up,
    weeklySupertrendUp: superUp,
    weeklyMacdUp: macdUp,
    weeklyRsi: r == null ? null : Math.round(r * 10) / 10,
    weeklyAdx: a == null ? null : Math.round(a * 10) / 10,
    techScore: checks.filter(Boolean).length,
  };
}
