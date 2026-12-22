/**
 * Live 1-hour EMA 9/21 cross (live alerts only: the backtests run on daily candles and do not use this).
 *
 * BUY alert when the 9-period EMA crossed above the 21-period EMA on the latest hourly candle or the one before
 * it, and is still above it. SELL (short) alert for the mirror cross. The alert shows on the candle of the cross
 * and on the next candle only. Alerts only: nothing is bought or sold.
 */
import { crossedAbove, crossedBelow, ema } from "./indicators.js";
import type { Candle } from "../domain/candles.js";

export const HOURLY_FAST = 9;
export const HOURLY_SLOW = 21;
export const HOURLY_WINDOW = 2; // the cross counts on the latest candle or 1 candle before it

export interface HourlyCross {
  alert: "BUY" | "SELL" | null;
  ago: number | null; // 0 = the latest candle, 1 = the candle before; null when there is no cross
  fast: number | null;
  slow: number | null;
  lastCandleTime: number | null;
}

/** Looks at the closes of hourly candles (oldest first). The last candle may still be forming. */
export function hourlyEmaCross(candles: Candle[]): HourlyCross {
  const none: HourlyCross = { alert: null, ago: null, fast: null, slow: null, lastCandleTime: null };
  const n = candles.length;
  if (n < HOURLY_SLOW + HOURLY_WINDOW) return none;
  const close = Float64Array.from(candles.map((c) => c.close));
  const fast = ema(close, HOURLY_FAST), slow = ema(close, HOURLY_SLOW);
  const i = n - 1;
  const base = { fast: fast[i], slow: slow[i], lastCandleTime: candles[i].time };
  if (fast[i] > slow[i]) {
    for (let k = 0; k < HOURLY_WINDOW && i - k >= 1; k++) if (crossedAbove(fast, slow, i - k)) return { alert: "BUY", ago: k, ...base };
  }
  if (fast[i] < slow[i]) {
    for (let k = 0; k < HOURLY_WINDOW && i - k >= 1; k++) if (crossedBelow(fast, slow, i - k)) return { alert: "SELL", ago: k, ...base };
  }
  return { ...none, ...base };
}
