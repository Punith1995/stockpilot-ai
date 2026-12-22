/**
 * Live 1-hour EMA 9/21 cross (live alerts only: the backtests run on daily candles and do not use this).
 *
 * BUY alert when the 9-period EMA crossed above the 21-period EMA on the latest hourly candle or the one before
 * it, and is still above it. SELL (short) alert for the mirror cross. The alert shows on the candle of the cross
 * and on the next candle only. Alerts only: nothing is bought or sold.
 */
import { crossedAbove, crossedBelow, ema } from "./indicators.js";
import { dayToMs, istDay } from "./data/bars.js";
import type { Candle } from "../domain/candles.js";

const HOUR_MS = 60 * 60_000;
const SESSION_CLOSE_MIN = 15 * 60 + 30; // 15:30 IST

/** A candle is closed when its hour has ended, or at the 15:30 close for the last candle of the day. */
export function isClosedCandle(c: Candle, now: number): boolean {
  const sessionClose = dayToMs(istDay(c.time)) + SESSION_CLOSE_MIN * 60_000;
  return now >= Math.min(c.time + HOUR_MS, sessionClose);
}

/** Only the closed candles: a candle still forming is never used for an alert. */
export const closedCandles = (candles: Candle[], now: number = Date.now()): Candle[] => candles.filter((c) => isClosedCandle(c, now));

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

/** Looks at the closes of the closed hourly candles (oldest first). */
export function hourlyEmaCross(allCandles: Candle[], now: number = Date.now()): HourlyCross {
  const candles = closedCandles(allCandles, now);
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
