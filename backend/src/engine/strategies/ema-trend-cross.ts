/**
 * Strategy 7: EMA 9/21 trend cross, daily, long only.
 *  Filters: NIFTY 50 above its 200 EMA; stock above its 200 EMA; 50 EMA rising over 10 days; ADX(14) above adxMin; NIFTY 200 member.
 *  Entry A: 9 EMA crosses above 21 EMA, close above both, volume at least 1.5 × the 20-day average.
 *  Entry B (optional): within 10 days after a cross, price touches the 21 EMA and then closes back above the 9 EMA.
 *  Fill at the next open; skipped if that open is more than 1 ATR(14) above the signal close.
 *  Stop: the 10-day swing low, but no more than 2 × ATR(14) below the entry.
 *  Exit: sell half at +2R and move the stop to breakeven; sell the rest when the 9 EMA crosses below the 21 EMA
 *        (option: on a close below the 21 EMA). No new entries within 3 trading days before results.
 */
import { adx, atr, avgPrior, crossedAbove, crossedBelow, ema, rollingMin } from "../indicators.js";
import { membersOf, resultsSoon, swingStrategy, type SwingEnv } from "../strategy.js";
import type { Bars, Dataset, UniverseId } from "../types.js";
import { fmt, indexAboveMa } from "./common.js";

export const EMA_TREND_DEFAULTS = {
  universe: "nifty200",
  entry: "A", // A, B or AB
  adxMin: 20,
  volMult: 1.5,
  volAvgDays: 20,
  entryBWindow: 10,
  swingLowDays: 10,
  stopAtr: 2,
  targetR: 2,
  partialFraction: 0.5,
  exit: "cross", // cross or close21
  resultsBlackoutDays: 3,
  maxGapAtr: 1,
  ema50RisingDays: 10,
};
type P = typeof EMA_TREND_DEFAULTS;

interface S { e9: Float64Array; e21: Float64Array; e50: Float64Array; e200: Float64Array; adx: Float64Array; atr: Float64Array; volAvg: Float64Array; swingLow: Float64Array }

/** Shared filters. Returns the reason it fails, or null when all pass. */
function filtersFail(s: S, env: SwingEnv<P>, marketOk: Uint8Array): string | null {
  const { b, i, ctx } = env;
  const p = ctx.params;
  if (!marketOk[ctx.d]) return "NIFTY 50 below its 200 EMA";
  if (!(b.c[i] > s.e200[i])) return "below 200 EMA";
  const k = p.ema50RisingDays;
  if (!(i >= k && s.e50[i] > s.e50[i - k])) return "50 EMA not rising";
  if (!(s.adx[i] > p.adxMin)) return `ADX not above ${p.adxMin}`;
  if (resultsSoon(ctx, env.symbol, p.resultsBlackoutDays)) return "results due soon";
  return null;
}

function entryA(s: S, b: Bars, i: number, p: P): boolean {
  return crossedAbove(s.e9, s.e21, i) && b.c[i] > s.e9[i] && b.c[i] > s.e21[i] && b.v[i] >= p.volMult * s.volAvg[i];
}

/** A 21 EMA touch after a recent cross, then the first close back above the 9 EMA. */
function entryB(s: S, b: Bars, i: number, p: P): boolean {
  if (!(s.e9[i] > s.e21[i] && b.c[i] > s.e9[i])) return false;
  let cross = -1;
  for (let k = i - 1; k >= Math.max(1, i - p.entryBWindow); k--) {
    if (crossedAbove(s.e9, s.e21, k)) { cross = k; break; }
  }
  if (cross < 0) return false;
  for (let k = cross + 1; k <= i; k++) if (crossedBelow(s.e9, s.e21, k)) return false; // the trend broke since
  let touch = -1;
  for (let j = i; j > cross; j--) if (b.l[j] <= s.e21[j]) { touch = j; break; }
  if (touch < 0) return false;
  return touch === i || b.c[i - 1] <= s.e9[i - 1]; // first close back above the 9 EMA
}

export const emaTrendCross = swingStrategy<P, S>({
  id: "ema-trend-cross",
  name: "EMA 9/21 trend cross",
  summary: "Long when the 9 EMA crosses above the 21 EMA in a confirmed uptrend (NIFTY 50 and stock above 200 EMA, rising 50 EMA, ADX above 20) on 1.5× volume. Half off at 2R, rest on the 9/21 cross down.",
  defaults: EMA_TREND_DEFAULTS,
  choices: { universe: ["nifty50", "nifty200", "nifty500"], entry: ["A", "B", "AB"], exit: ["cross", "close21"] },
  scenarios: [
    { name: "Entry A", params: { entry: "A" } },
    { name: "Entry B", params: { entry: "B" } },
    { name: "Entry A + B", params: { entry: "AB" } },
    { name: "ADX 15", params: { adxMin: 15 } },
    { name: "ADX 20", params: { adxMin: 20 } },
    { name: "ADX 25", params: { adxMin: 25 } },
    { name: "Exit on close below 21 EMA", params: { exit: "close21" } },
  ],
  requires: { results: "optional" },
  universes: (p) => [p.universe as UniverseId],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b: Bars, p: P): S {
    const hl = adx(b.h, b.l, b.c, 14);
    return {
      e9: ema(b.c, 9), e21: ema(b.c, 21), e50: ema(b.c, 50), e200: ema(b.c, 200),
      adx: hl.adx, atr: atr(b.h, b.l, b.c, 14), volAvg: avgPrior(b.v, p.volAvgDays), swingLow: rollingMin(b.l, p.swingLowDays),
    };
  },
  prepareMarket: (data: Dataset) => indexAboveMa(data, 200, "ema"),
  candidates: (ctx) => membersOf(ctx, [ctx.params.universe as UniverseId]),
  entry(s, env, market) {
    const { b, i, ctx } = env;
    const p = ctx.params;
    if (i < 1 || filtersFail(s, env, market as Uint8Array)) return null;
    const a = p.entry.includes("A") && entryA(s, b, i, p);
    const bb = !a && p.entry.includes("B") && entryB(s, b, i, p);
    if (!a && !bb) return null;
    const tag = a ? "Entry A" : "Entry B";
    return {
      reason: a
        ? `9 EMA crossed above 21 EMA on ${fmt(b.v[i] / s.volAvg[i], 1)}× volume, ADX ${fmt(s.adx[i], 0)}`
        : `Touched the 21 EMA after a cross, closed back above the 9 EMA, ADX ${fmt(s.adx[i], 0)}`,
      tag,
      stop: { level: s.swingLow[i], atr: s.atr[i], atrMult: p.stopAtr },
      target: { r: p.targetR, fraction: p.partialFraction, breakeven: true },
      maxEntryPrice: b.c[i] + p.maxGapAtr * s.atr[i],
      rank: s.adx[i],
    };
  },
  exit(s, env) {
    const { b, i, ctx } = env;
    if (ctx.params.exit === "close21") return b.c[i] < s.e21[i] ? { reason: "closed below the 21 EMA" } : null;
    return crossedBelow(s.e9, s.e21, i) ? { reason: "9 EMA crossed below the 21 EMA" } : null;
  },
});
