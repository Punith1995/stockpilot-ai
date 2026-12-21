/**
 * Live prices from the last scan's levels. Pure functions: the route fetches the quotes from Kite and passes them in.
 *
 * A buy alert is compared with its buy level, stop and targets. The stop is checked first, as in the engine, so a
 * price that is below the stop never reads as a target. For a buy alert: below the stop or above a target means
 * skip it; within BUY_BAND above the buy level means it can be bought now; higher than that means the price has
 * already run away, so do not chase it. An open alert position gets its stop and targets checked the same way.
 */

import { barsFromCandles, dayToMs, mergeBars } from "./data/bars.js";
import type { LiveFull } from "../data/kite-historical.js";
import type { Bars } from "./types.js";

export type LiveAlert = "AT_BUY" | "ABOVE_BUY" | "STOP_HIT" | "TARGET_1" | "TARGET_2";

/** A buy alert counts as "at the buy level" while the live price is at most this far above the buy level. */
export const BUY_BAND = 0.01;

export interface LiveQuote { last: number; prevClose: number }
export interface LivePrice { last: number; prevClose: number; changePct: number }
export interface LiveAlertRow { key: string; symbol: string; kind: "BUY" | "POSITION"; last: number; changePct: number; alert: LiveAlert | null }

export interface LevelsIn { entry?: number | null; stop: number | null; target1: number | null; target2: number | null }

/**
 * Today's candle from a live quote, merged into the stock's bars (it replaces today's candle if there is one). Null while
 * today has no trade yet (Kite reports a zero open), so the scan then uses the last closed candle.
 */
export function withTodayCandle(bars: Bars | undefined, symbol: string, today: number, q: LiveFull): Bars | null {
  if (!(q.open > 0 && q.last > 0)) return null;
  const candle = barsFromCandles(symbol, [{ time: dayToMs(today), open: q.open, high: Math.max(q.high, q.last), low: Math.min(q.low, q.last), close: q.last, volume: q.volume }]);
  return bars ? mergeBars(bars, candle) : candle;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function livePrice(q: LiveQuote): LivePrice {
  return { last: round2(q.last), prevClose: round2(q.prevClose), changePct: round2((q.last / q.prevClose - 1) * 100) };
}

/** Where the live price stands against a buy alert or an open alert position. Null when nothing is worth flagging. */
export function liveAlert(last: number, lv: LevelsIn, kind: "BUY" | "POSITION"): LiveAlert | null {
  if (lv.stop != null && last <= lv.stop) return "STOP_HIT";
  if (lv.target2 != null && last >= lv.target2) return "TARGET_2";
  if (lv.target1 != null && last >= lv.target1) return "TARGET_1";
  if (kind === "BUY" && lv.entry != null) return last <= lv.entry * (1 + BUY_BAND) ? "AT_BUY" : "ABOVE_BUY";
  return null;
}

/** The scan's fresh buy alerts and open alert positions, each checked against the live quote for its stock. */
export function buildLiveAlerts(
  signals: { key: string; symbol: string; type: string; fresh: boolean; levels: { entry: number; stop: number | null; target1: number | null; target2: number | null } | null }[],
  positions: { strategyId: string; symbol: string; stop: number | null; target1: number | null; target2: number | null }[],
  quotes: Record<string, LiveQuote>,
): Record<string, LiveAlertRow> {
  const out: Record<string, LiveAlertRow> = {};
  for (const s of signals) {
    const q = quotes[s.symbol];
    if (s.type !== "BUY" || !s.fresh || !s.levels || !q) continue;
    const p = livePrice(q);
    out[s.key] = { key: s.key, symbol: s.symbol, kind: "BUY", last: p.last, changePct: p.changePct, alert: liveAlert(p.last, s.levels, "BUY") };
  }
  for (const pos of positions) {
    const q = quotes[pos.symbol];
    if (!q) continue;
    const p = livePrice(q);
    const key = `${pos.strategyId}|${pos.symbol}`;
    out[`pos:${key}`] = { key, symbol: pos.symbol, kind: "POSITION", last: p.last, changePct: p.changePct, alert: liveAlert(p.last, pos, "POSITION") };
  }
  return out;
}
