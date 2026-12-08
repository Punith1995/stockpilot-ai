/**
 * Strategy 8: MACD(12,26,9) trend pullback, daily, long only.
 *  Filters: NIFTY 50 above its 200 EMA; stock above its 200 EMA; 50 EMA rising over 10 days; MACD line above 0; NIFTY 200 member.
 *  Entry A (default): MACD crosses above its signal line with both above 0, after at least 3 days below the signal line.
 *  Entry B (optional): MACD line crosses above 0 while the close is above the 50 EMA.
 *  Both: volume at least 1.2 × the 20-day average. Crosses below 0 are never traded.
 *  Fill at the next open; skipped if that open is more than 1 ATR(14) above the signal close.
 *  Stop: the pullback low (lowest low since MACD fell below its signal line), no more than 2 × ATR(14) below the entry.
 *  Exit: sell half at +2R and move the stop to breakeven; sell the rest on a close below the 21 EMA
 *        (option: when MACD crosses below its signal line). No new entries within 3 trading days before results.
 *  Shares cash, position and sector limits with strategy 7 when both run in the same book.
 */
import { atr, avgPrior, crossedAbove, crossedBelow, ema, macd } from "../indicators.js";
import { membersOf, resultsSoon, swingStrategy, type SwingEnv } from "../strategy.js";
import type { Bars, Dataset, UniverseId } from "../types.js";
import { fmt, indexAboveMa } from "./common.js";

export const MACD_PULLBACK_DEFAULTS = {
  universe: "nifty200",
  entry: "A", // A, B or AB
  minBelowDays: 3,
  volMult: 1.2,
  volAvgDays: 20,
  stopAtr: 2,
  targetR: 2,
  partialFraction: 0.5,
  exit: "close21", // close21 or macdCross
  resultsBlackoutDays: 3,
  maxGapAtr: 1,
  ema50RisingDays: 10,
  pullbackLookback: 60,
};
type P = typeof MACD_PULLBACK_DEFAULTS;

interface S { e21: Float64Array; e50: Float64Array; e200: Float64Array; line: Float64Array; signal: Float64Array; atr: Float64Array; volAvg: Float64Array }

function filtersFail(s: S, env: SwingEnv<P>, marketOk: Uint8Array): string | null {
  const { b, i, ctx } = env;
  const p = ctx.params;
  if (!marketOk[ctx.d]) return "NIFTY 50 below its 200 EMA";
  if (!(b.c[i] > s.e200[i])) return "below 200 EMA";
  const k = p.ema50RisingDays;
  if (!(i >= k && s.e50[i] > s.e50[i - k])) return "50 EMA not rising";
  if (!(s.line[i] > 0)) return "MACD below 0";
  if (resultsSoon(ctx, env.symbol, p.resultsBlackoutDays)) return "results due soon";
  return null;
}

export function macdEntryA(s: Pick<S, "line" | "signal">, i: number, minBelowDays: number): boolean {
  if (!crossedAbove(s.line, s.signal, i) || !(s.line[i] > 0 && s.signal[i] > 0)) return false;
  for (let k = 1; k <= minBelowDays; k++) if (!(i - k >= 0 && s.line[i - k] < s.signal[i - k])) return false;
  return true;
}

export function macdEntryB(s: Pick<S, "line" | "e50">, b: Bars, i: number): boolean {
  return i >= 1 && s.line[i - 1] <= 0 && s.line[i] > 0 && b.c[i] > s.e50[i];
}

/** Lowest low since MACD last crossed below its signal line (within the lookback), or NaN. */
export function pullbackLow(s: Pick<S, "line" | "signal">, b: Bars, i: number, lookback: number): number {
  for (let m = i; m >= Math.max(1, i - lookback); m--) {
    if (crossedBelow(s.line, s.signal, m)) {
      let lo = Infinity;
      for (let j = m; j <= i; j++) lo = Math.min(lo, b.l[j]);
      return lo;
    }
  }
  return NaN;
}

export const macdTrendPullback = swingStrategy<P, S>({
  id: "macd-trend-pullback",
  name: "MACD trend pullback",
  summary: "Long when MACD turns back up through its signal line above zero after a 3-day pullback, in a confirmed uptrend, on 1.2× volume. Half off at 2R, rest on a close below the 21 EMA.",
  defaults: MACD_PULLBACK_DEFAULTS,
  choices: { universe: ["nifty50", "nifty200", "nifty500"], entry: ["A", "B", "AB"], exit: ["close21", "macdCross"] },
  scenarios: [
    { name: "Entry A, exit close < 21 EMA", params: { entry: "A", exit: "close21" } },
    { name: "Entry A, exit MACD cross", params: { entry: "A", exit: "macdCross" } },
    { name: "Entry B, exit close < 21 EMA", params: { entry: "B", exit: "close21" } },
    { name: "Entry B, exit MACD cross", params: { entry: "B", exit: "macdCross" } },
  ],
  requires: { results: "optional" },
  universes: (p) => [p.universe as UniverseId],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b: Bars, p: P): S {
    const m = macd(b.c, 12, 26, 9);
    return { e21: ema(b.c, 21), e50: ema(b.c, 50), e200: ema(b.c, 200), line: m.line, signal: m.signal, atr: atr(b.h, b.l, b.c, 14), volAvg: avgPrior(b.v, p.volAvgDays) };
  },
  prepareMarket: (data: Dataset) => indexAboveMa(data, 200, "ema"),
  candidates: (ctx) => membersOf(ctx, [ctx.params.universe as UniverseId]),
  entry(s, env, market) {
    const { b, i, ctx } = env;
    const p = ctx.params;
    if (i < 1 || filtersFail(s, env, market as Uint8Array)) return null;
    if (!(b.v[i] >= p.volMult * s.volAvg[i])) return null;
    const a = p.entry.includes("A") && macdEntryA(s, i, p.minBelowDays);
    const bb = !a && p.entry.includes("B") && macdEntryB(s, b, i);
    if (!a && !bb) return null;
    const low = pullbackLow(s, b, i, p.pullbackLookback);
    return {
      reason: a
        ? `MACD crossed above its signal line above zero (MACD ${fmt(s.line[i])}) after a pullback, ${fmt(b.v[i] / s.volAvg[i], 1)}× volume`
        : `MACD crossed above zero with the close above the 50 EMA, ${fmt(b.v[i] / s.volAvg[i], 1)}× volume`,
      tag: a ? "Entry A" : "Entry B",
      stop: { level: Number.isFinite(low) ? low : undefined, atr: s.atr[i], atrMult: p.stopAtr },
      target: { r: p.targetR, fraction: p.partialFraction, breakeven: true },
      maxEntryPrice: b.c[i] + p.maxGapAtr * s.atr[i],
      rank: s.line[i] / b.c[i],
    };
  },
  exit(s, env) {
    const { b, i, ctx } = env;
    if (ctx.params.exit === "macdCross") return crossedBelow(s.line, s.signal, i) ? { reason: "MACD crossed below its signal line" } : null;
    return b.c[i] < s.e21[i] ? { reason: "closed below the 21 EMA" } : null;
  },
});
