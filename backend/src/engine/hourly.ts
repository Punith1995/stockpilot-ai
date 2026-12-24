/**
 * Live 1-hour EMA 9/21 cross (live alerts only: the backtests run on daily candles and do not use this).
 *
 * BUY alert when the 9-period EMA crossed above the 21-period EMA on the latest hourly candle or the one before
 * it, and is still above it. SELL (short) alert for the mirror cross. The alert shows on the candle of the cross
 * and on the next candle only. Alerts only: nothing is bought or sold.
 */
import { atr, crossedAbove, crossedBelow, ema } from "./indicators.js";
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

/** Stop and targets for a BUY alert, the same ATR rule as the daily EMA strategies (1.5 ATR stop, 1.5R and 3R). */
export interface HourlyLevels {
  entry: number; // the latest closed candle's close; the buy is taken at the next candle's open
  stop: number;
  stopPct: number; // how far the stop is below the entry, in %
  target1: number; // sell half here
  target2: number; // the rest here
}

export interface HourlyCross {
  alert: "BUY" | "SELL" | null;
  ago: number | null; // 0 = the latest candle, 1 = the candle before; null when there is no cross
  fast: number | null;
  slow: number | null;
  lastCandleTime: number | null;
  levels: HourlyLevels | null; // only for BUY
}

/** Levels from the ATR(14) of the closed hourly candles; null when there are not enough candles yet. */
export function hourlyLevels(candles: Candle[]): HourlyLevels | null {
  const h = Float64Array.from(candles.map((c) => c.high)), l = Float64Array.from(candles.map((c) => c.low));
  const c = Float64Array.from(candles.map((x) => x.close));
  const a = atr(h, l, c, 14)[candles.length - 1];
  if (!Number.isFinite(a) || a <= 0) return null;
  const entry = c[c.length - 1];
  const risk = 1.5 * a;
  const round = (v: number) => Math.round(v * 100) / 100;
  return { entry: round(entry), stop: round(entry - risk), stopPct: Math.round((risk / entry) * 1000) / 10, target1: round(entry + 1.5 * risk), target2: round(entry + 3 * risk) };
}

/** Looks at the closes of the closed hourly candles (oldest first). */
export function hourlyEmaCross(allCandles: Candle[], now: number = Date.now()): HourlyCross {
  const candles = closedCandles(allCandles, now);
  const none: HourlyCross = { alert: null, ago: null, fast: null, slow: null, lastCandleTime: null, levels: null };
  const n = candles.length;
  if (n < HOURLY_SLOW + HOURLY_WINDOW) return none;
  const close = Float64Array.from(candles.map((c) => c.close));
  const fast = ema(close, HOURLY_FAST), slow = ema(close, HOURLY_SLOW);
  const i = n - 1;
  const base = { fast: fast[i], slow: slow[i], lastCandleTime: candles[i].time };
  if (fast[i] > slow[i]) {
    for (let k = 0; k < HOURLY_WINDOW && i - k >= 1; k++) if (crossedAbove(fast, slow, i - k)) return { alert: "BUY", ago: k, ...base, levels: hourlyLevels(candles) };
  }
  if (fast[i] < slow[i]) {
    for (let k = 0; k < HOURLY_WINDOW && i - k >= 1; k++) if (crossedBelow(fast, slow, i - k)) return { alert: "SELL", ago: k, ...base, levels: null };
  }
  return { ...none, ...base };
}

export const HOURLY_STRATEGY_ID = "ema-hourly-9-21";

export interface HourlyMarker { time: number; action: "BUY" | "SELL"; strategyId: string; reason: string }
export interface HourlySeries {
  candles: Candle[];
  ema9: (number | null)[];
  ema21: (number | null)[];
  markers: HourlyMarker[];
}

/**
 * The closed hourly candles with the EMA 9 and EMA 21 lines, and a BUY or SELL marker on every candle where the
 * lines cross. Same rule as the alerts, so the chart and the alerts always agree. Used by the 1-hour chart.
 */
export function hourlyEmaSeries(allCandles: Candle[], now: number = Date.now()): HourlySeries {
  const candles = closedCandles(allCandles, now);
  const close = Float64Array.from(candles.map((c) => c.close));
  const fast = ema(close, HOURLY_FAST), slow = ema(close, HOURLY_SLOW);
  const markers: HourlyMarker[] = [];
  for (let i = HOURLY_SLOW; i < candles.length; i++) {
    const at = new Date(candles[i].time + 19_800_000).toISOString().slice(0, 16).replace("T", " ");
    if (crossedAbove(fast, slow, i)) markers.push({ time: candles[i].time, action: "BUY", strategyId: HOURLY_STRATEGY_ID, reason: `9 EMA crossed above 21 EMA at ${at} IST` });
    else if (crossedBelow(fast, slow, i)) markers.push({ time: candles[i].time, action: "SELL", strategyId: HOURLY_STRATEGY_ID, reason: `9 EMA crossed below 21 EMA at ${at} IST` });
  }
  const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
  return { candles, ema9: Array.from(fast, round), ema21: Array.from(slow, round), markers };
}
