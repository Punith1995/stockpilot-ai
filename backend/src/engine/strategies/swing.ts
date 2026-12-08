/**
 * Swing strategies checked every day:
 *  4. Trend-template breakout
 *  5. RSI-2 pullback
 *  6. Post-earnings drift
 * (7 and 8 are in their own files.)
 */
import { atr, avgPrior, percentileRanks, rollingMax, rsi, rsScore, sma } from "../indicators.js";
import { membersOf, resultsSoon, swingStrategy } from "../strategy.js";
import type { Bars, Dataset, UniverseId } from "../types.js";
import { fmt } from "./common.js";

// ------------------------------------------------------------------ 4. Trend-template breakout

export const TREND_TEMPLATE_DEFAULTS = {
  universe: "nifty500",
  rsMin: 70,
  nearHighPct: 25,
  ma200RisingDays: 20,
  breakoutDays: 20,
  volMult: 1.5,
  volAvgDays: 50,
  stopAtr: 2,
  maxStopPct: 8,
  exitMa: 20,
  resultsBlackoutDays: 0,
};
type TP = typeof TREND_TEMPLATE_DEFAULTS;
interface TS { s50: Float64Array; s150: Float64Array; s200: Float64Array; hi52: Float64Array; priorHigh: Float64Array; volAvg: Float64Array; atr: Float64Array; exitMa: Float64Array }

/** RS percentile of every universe member on every calendar day (cross-sectional, so it needs the whole universe). */
export function rsPercentiles(data: Dataset, universe: UniverseId): Map<string, Float32Array> {
  const scores = new Map<string, Float64Array>();
  for (const [sym, b] of data.bars) scores.set(sym, rsScore(b.c));
  const out = new Map<string, Float32Array>();
  for (const sym of data.bars.keys()) out.set(sym, new Float32Array(data.days.length).fill(NaN));
  for (let d = 0; d < data.days.length; d++) {
    const members = [...data.universe.members(universe, data.days[d])].filter((s) => data.bars.has(s));
    const vals = members.map((s) => {
      const i = data.last.get(s)![d];
      return i >= 0 && data.bars.get(s)!.day[i] === data.days[d] ? scores.get(s)![i] : NaN;
    });
    const ranks = percentileRanks(vals);
    members.forEach((s, k) => { out.get(s)![d] = ranks[k]; });
  }
  return out;
}

export const trendTemplate = swingStrategy<TP, TS>({
  id: "trend-template",
  name: "Trend-template breakout",
  summary: "Daily: close above the 50, 150 and 200-day averages in that order, 200-day rising, within 25% of the 52-week high and RS percentile 70+. Buy a close above the prior 20-day high on 1.5× the 50-day volume. Stop 2 ATR (at most 8%); exit on a close below the 20-day average.",
  defaults: TREND_TEMPLATE_DEFAULTS,
  choices: { universe: ["nifty200", "nifty500"] },
  scenarios: [
    { name: "RS 80+", params: { rsMin: 80 } },
    { name: "RS 60+", params: { rsMin: 60 } },
    { name: "Volume 2×", params: { volMult: 2 } },
    { name: "Exit below 50-day", params: { exitMa: 50 } },
    { name: "Stop 1.5 ATR", params: { stopAtr: 1.5 } },
  ],
  requires: { results: "optional" },
  universes: (p) => [p.universe as UniverseId],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b: Bars, p: TP): TS {
    return {
      s50: sma(b.c, 50), s150: sma(b.c, 150), s200: sma(b.c, 200), hi52: rollingMax(b.h, 252),
      priorHigh: rollingMax(b.h, p.breakoutDays, false), volAvg: avgPrior(b.v, p.volAvgDays), atr: atr(b.h, b.l, b.c, 14), exitMa: sma(b.c, p.exitMa),
    };
  },
  prepareMarket: (data, p) => rsPercentiles(data, p.universe as UniverseId),
  candidates: (ctx) => membersOf(ctx, [ctx.params.universe as UniverseId]),
  entry(s, { b, i, ctx, symbol }, market) {
    const p = ctx.params;
    const c = b.c[i];
    const rs = (market as Map<string, Float32Array>).get(symbol)?.[ctx.d] ?? NaN;
    const setup = c > s.s50[i] && s.s50[i] > s.s150[i] && s.s150[i] > s.s200[i]
      && i >= p.ma200RisingDays && s.s200[i] > s.s200[i - p.ma200RisingDays]
      && c >= s.hi52[i] * (1 - p.nearHighPct / 100) && rs >= p.rsMin;
    if (!setup) return null;
    if (!(c > s.priorHigh[i] && b.v[i] >= p.volMult * s.volAvg[i])) return null;
    if (resultsSoon(ctx, symbol, p.resultsBlackoutDays)) return null;
    return {
      reason: `broke the ${p.breakoutDays}-day high ${fmt(s.priorHigh[i])} on ${fmt(b.v[i] / s.volAvg[i], 1)}× volume, RS ${fmt(rs, 0)}`,
      stop: { atr: s.atr[i], atrMult: p.stopAtr, maxPct: p.maxStopPct },
      rank: rs,
    };
  },
  exit(s, { b, i, ctx }) {
    return b.c[i] < s.exitMa[i] ? { reason: `closed below the ${ctx.params.exitMa}-day average` } : null;
  },
});

// ------------------------------------------------------------------ 5. RSI-2 pullback

export const RSI2_DEFAULTS = {
  universe: "nifty50",
  etfs: "NIFTYBEES,BANKBEES,JUNIORBEES", // index ETFs added to the universe
  trendMa: 200,
  entryRsi: 10,
  exitMa: 5,
  maxHoldDays: 10,
  stopAtr: 3,
};
type RP = typeof RSI2_DEFAULTS;
interface RS2 { rsi2: Float64Array; trend: Float64Array; exitMa: Float64Array; atr: Float64Array }

export const rsi2Pullback = swingStrategy<RP, RS2>({
  id: "rsi2-pullback",
  name: "RSI-2 pullback",
  summary: "Daily: index ETFs and NIFTY 50 stocks above their 200-day average. Buy when RSI(2) is below 10; sell on a close above the 5-day average or after 10 days. Emergency stop 3 ATR.",
  defaults: RSI2_DEFAULTS,
  choices: { universe: ["nifty50", "nifty200"] },
  scenarios: [
    { name: "RSI(2) below 5", params: { entryRsi: 5 } },
    { name: "RSI(2) below 15", params: { entryRsi: 15 } },
    { name: "Hold up to 5 days", params: { maxHoldDays: 5 } },
    { name: "Exit above 10-day average", params: { exitMa: 10 } },
  ],
  requires: {},
  universes: (p) => [p.universe as UniverseId, "etfs"],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b: Bars, p: RP): RS2 {
    return { rsi2: rsi(b.c, 2), trend: sma(b.c, p.trendMa), exitMa: sma(b.c, p.exitMa), atr: atr(b.h, b.l, b.c, 14) };
  },
  candidates(ctx) {
    const s = membersOf(ctx, [ctx.params.universe as UniverseId]);
    for (const e of String(ctx.params.etfs).split(",").map((x) => x.trim()).filter(Boolean)) if (ctx.data.bars.has(e)) s.add(e);
    return s;
  },
  entry(s, { b, i, ctx }) {
    const p = ctx.params;
    if (!(b.c[i] > s.trend[i] && s.rsi2[i] < p.entryRsi)) return null;
    return {
      reason: `RSI(2) ${fmt(s.rsi2[i], 1)} above the ${p.trendMa}-day average`,
      stop: { atr: s.atr[i], atrMult: p.stopAtr },
      maxHoldDays: p.maxHoldDays,
      rank: -s.rsi2[i],
    };
  },
  exit(s, { b, i, ctx }) {
    return b.c[i] > s.exitMa[i] ? { reason: `closed above the ${ctx.params.exitMa}-day average` } : null;
  },
});

// ------------------------------------------------------------------ 6. Post-earnings drift

export const PEAD_DEFAULTS = {
  universe: "nifty500",
  gapPct: 4,
  volMult: 2,
  volAvgDays: 50,
  closeTopFraction: 0.667,
  reactionDays: 2, // the results day or the next trading day (results often come after the close)
  entry: "next_open", // next_open or pullback
  pullbackDays: 5,
  holdDays: 40,
};
type PP = typeof PEAD_DEFAULTS;
interface PS { volAvg: Float64Array }

/** True when bar i is a qualifying results-reaction day. */
export function isGapDay(s: PS, b: Bars, i: number, p: PP, data: Dataset, symbol: string): boolean {
  if (i < 1 || !data.results) return false;
  const from = i - p.reactionDays >= 0 ? b.day[i - p.reactionDays] + 1 : b.day[0];
  if (!data.results.between(symbol, from, b.day[i]).length) return false;
  const range = b.h[i] - b.l[i];
  const pos = range > 0 ? (b.c[i] - b.l[i]) / range : 1;
  return b.o[i] >= b.c[i - 1] * (1 + p.gapPct / 100) && b.v[i] >= p.volMult * s.volAvg[i] && pos >= p.closeTopFraction;
}

export const postEarningsDrift = swingStrategy<PP, PS>({
  id: "post-earnings-drift",
  name: "Post-earnings drift",
  summary: "On a results day that gaps up 4%+ on 2× the 50-day volume and closes in the top third of its range, buy the next open (or the first pullback within 5 days). Stop below the gap-day low; hold 40 days.",
  defaults: PEAD_DEFAULTS,
  choices: { universe: ["nifty200", "nifty500"], entry: ["next_open", "pullback"] },
  scenarios: [
    { name: "Pullback entry", params: { entry: "pullback" } },
    { name: "Hold 20 days", params: { holdDays: 20 } },
    { name: "Hold 60 days", params: { holdDays: 60 } },
    { name: "Gap 6%+", params: { gapPct: 6 } },
  ],
  requires: { results: "required" },
  universes: (p) => [p.universe as UniverseId],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol: (b: Bars, p: PP): PS => ({ volAvg: avgPrior(b.v, p.volAvgDays) }),
  candidates: (ctx) => membersOf(ctx, [ctx.params.universe as UniverseId]),
  entry(s, { b, i, ctx, symbol }) {
    const p = ctx.params;
    if (p.entry === "next_open") {
      if (!isGapDay(s, b, i, p, ctx.data, symbol)) return null;
      return { reason: `results gap up ${fmt((b.o[i] / b.c[i - 1] - 1) * 100, 1)}% on ${fmt(b.v[i] / s.volAvg[i], 1)}× volume`, stop: { level: b.l[i] }, maxHoldDays: p.holdDays, rank: b.o[i] / b.c[i - 1] };
    }
    // pullback: the first down close within `pullbackDays` after a gap day, still above the gap-day low
    for (let g = i - 1; g >= Math.max(1, i - p.pullbackDays); g--) {
      if (!isGapDay(s, b, g, p, ctx.data, symbol)) continue;
      for (let k = g + 1; k < i; k++) if (b.c[k] < b.c[k - 1]) return null; // an earlier pullback already happened
      if (!(b.c[i] < b.c[i - 1] && b.l[i] > b.l[g])) return null;
      return { reason: `first pullback ${i - g} days after a results gap`, stop: { level: b.l[g] }, maxHoldDays: p.holdDays, rank: 0 };
    }
    return null;
  },
  exit: () => null, // the stop and the holding period handle exits
});
