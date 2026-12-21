/**
 * Strategy 3: EMA 20/50 crossover (swing, about 2 weeks to 3 months).
 *
 * BUY alert when, on completed daily candles, the 20 EMA crossed above the 50 EMA today or 1 candle ago
 * and is still above it, with the close above the 20 EMA, RSI(14) at 50 or more and enough liquidity.
 * One alert per cross: on the first candle where the cross and the conditions line up.
 * Optional (off unless switched on): close above the 200-day SMA, stronger than NIFTY 50 over 6 months,
 * volume above its average.
 *
 * Sell conditions:
 *  - Stop: 2 ATR below the entry (a stop more than 8% away rejects the trade).
 *  - Target 1: entry + 2 × the risk: sell half; the stop then moves to the entry (breakeven).
 *  - Target 2: entry + 3 × the risk: sell the rest.
 *  - Trend over: the 20 EMA crosses back below the 50 EMA, or the close falls below the 50 EMA: sell all.
 *  - Optional: a trailing stop after target 1, and a maximum holding period.
 */
import { adx, atr, avgPrior, crossedAbove, crossedBelow, ema, rsi, sma } from "../indicators.js";
import { membersOf, swingStrategy, type Evaluation, type StrategyCtx } from "../strategy.js";
import type { Bars, Check } from "../types.js";
import { fmt, marketCtx, relStrength, ret, tradedValueCr } from "./market.js";

export const EMA_CROSS_DEFAULTS = {
  mode: "crossover", // "crossover": the 20 EMA crossed above the 50 EMA; "trend": EMA trend confirmation (state, first candle only)
  window: 2, // crossover: the cross counts today or 1 candle ago
  closeAboveFast: true, // the close above the 20 EMA on the alert candle
  rsiMin: 50, // RSI(14) at least this; 0 = off
  rsiMax: 100, // RSI(14) at most this (the trend version uses 55 to 70)
  adxMin: 0, // ADX(14) above this; 0 = off (trend version: 20)
  slowRisingDays: 0, // trend version: the 50 EMA rising over this many days; 0 = off (10)
  niftyTrend: false, // NIFTY 50 above its 50-day SMA (trend version: on)
  trendFilter: "none", // "above200": also the close above the 200-day SMA
  leadersOnly: false, // also stronger than NIFTY 50 over 6 months
  volMult: 0, // volume at least this × the 20-day average; 0 = off
  minTradedValueCr: 5,
  stopAtr: 2,
  maxStopPct: 8,
  target1R: 2, // target 1 = entry + 2 × risk: sell half
  partialFraction: 0.5,
  target2R: 3, // target 2 = entry + 3 × risk: sell the rest; 0 = no second target
  trailAtr: 0, // after target 1: stop at the highest close since entry minus this many ATR; 0 = off
  exitOnCrossDown: true, // sell all when the 20 EMA crosses back below the 50 EMA
  exitBelowSlow: true, // sell all on a close below the 50 EMA
  maxHoldDays: 0, // 0 = no limit
  nearPct: 0.5, // WATCH when the 20 EMA is this close below the 50 EMA and rising towards it
};
type XP = typeof EMA_CROSS_DEFAULTS;

interface XS { e20: Float64Array; e50: Float64Array; s200: Float64Array; atr: Float64Array; rsi: Float64Array; adx14: Float64Array; volAvg: Float64Array; tv: Float64Array }

/** Candles since the 20 EMA crossed above the 50 EMA (0 = today), within the window and still above; else −1. */
export function crossAgo(fast: Float64Array, slow: Float64Array, i: number, window: number): number {
  if (!(fast[i] > slow[i])) return -1;
  for (let k = 0; k < window && i - k >= 1; k++) if (crossedAbove(fast, slow, i - k)) return k;
  return -1;
}

const agoText = (k: number) => (k === 0 ? "today" : k === 1 ? "1 candle ago" : `${k} candles ago`);

/** Calendar index of a bar's day (a stock's previous candle may be on an earlier calendar day than ctx.d − 1). */
function dayIndexOf(ctx: StrategyCtx, day: number): number {
  let lo = 0, hi = ctx.d;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.data.days[m] <= day) lo = m; else hi = m - 1; }
  return lo;
}

/** Every condition for candle i. */
function conditions(s: XS, p: XP, b: Bars, i: number, ctx: StrategyCtx) {
  const c = b.c[i], a = s.atr[i];
  const trend = p.mode === "trend";
  const ago = trend ? (s.e20[i] > s.e50[i] ? 0 : -1) : crossAgo(s.e20, s.e50, i, Math.max(1, p.window));
  const cross: Check = trend ? { label: `20 EMA above the 50 EMA (${fmt(s.e20[i])} vs ${fmt(s.e50[i])})`, pass: s.e20[i] > s.e50[i], kind: "trigger" } : { label: ago >= 0 ? `20 EMA crossed above the 50 EMA ${agoText(ago)} (${fmt(s.e20[i])} vs ${fmt(s.e50[i])})` : `No 20/50 EMA cross in the last ${p.window} candle${p.window === 1 ? "" : "s"} (20 EMA ${fmt(s.e20[i])}, 50 EMA ${fmt(s.e50[i])})`, pass: ago >= 0, kind: "trigger" };
  const filters: Check[] = [];
  if (p.closeAboveFast) filters.push({ label: `Close above the 20 EMA (${fmt(c)} vs ${fmt(s.e20[i])})`, pass: c > s.e20[i], kind: "setup" });
  if (p.rsiMin > 0 || p.rsiMax < 100) filters.push({ label: p.rsiMax < 100 ? `RSI(14) ${fmt(s.rsi[i], 1)} between ${p.rsiMin} and ${p.rsiMax}` : `RSI(14) ${fmt(s.rsi[i], 1)} at ${p.rsiMin} or more`, pass: s.rsi[i] >= p.rsiMin && s.rsi[i] <= p.rsiMax, kind: "setup" });
  if (p.slowRisingDays > 0) {
    const up = i >= p.slowRisingDays && s.e50[i] > s.e50[i - p.slowRisingDays];
    filters.push({ label: `50 EMA rising over ${p.slowRisingDays} days (${fmt(s.e50[i])} vs ${fmt(s.e50[i - p.slowRisingDays] ?? NaN)})`, pass: up, kind: "setup" });
  }
  if (p.adxMin > 0) filters.push({ label: `ADX(14) ${fmt(s.adx14[i], 1)} above ${p.adxMin}`, pass: s.adx14[i] > p.adxMin, kind: "setup" });
  if (p.niftyTrend) filters.push({ label: `NIFTY 50 above its 50-day SMA`, pass: marketCtx(ctx.data).indexAboveSma(ctx.d, 50), kind: "setup" });
  if (p.trendFilter === "above200") filters.push({ label: `Close above the 200-day SMA (${fmt(s.s200[i])})`, pass: c > s.s200[i], kind: "setup" });
  if (p.leadersOnly) {
    const d = b.day[i] === ctx.day ? ctx.d : dayIndexOf(ctx, b.day[i]);
    const rs = relStrength(ret(b.c, i, 126), marketCtx(ctx.data).indexRet(d, 126));
    filters.push({ label: `Stronger than NIFTY 50 over 6 months (${Number.isFinite(rs) ? `${rs >= 0 ? "+" : "−"}${Math.abs(rs * 100).toFixed(1)}%` : "—"})`, pass: rs > 0, kind: "setup" });
  }
  if (p.volMult > 0) filters.push({ label: `Volume ${fmt(b.v[i] / s.volAvg[i], 1)}× the 20-day average (needs ${p.volMult}×)`, pass: b.v[i] >= p.volMult * s.volAvg[i], kind: "trigger" });
  filters.push({ label: `Traded value ₹${fmt(s.tv[i], 1)} cr a day (needs ₹${p.minTradedValueCr} cr)`, pass: s.tv[i] >= p.minTradedValueCr, kind: "setup" });
  const stopPct = ((p.stopAtr * a) / c) * 100;
  const risk: Check = { label: `Stop ${p.stopAtr} ATR = ${fmt(stopPct, 1)}% below the close (limit ${p.maxStopPct}%)`, pass: stopPct > 0 && stopPct <= p.maxStopPct, kind: "risk" };
  return { ago, cross, filters, risk, all: [cross, ...filters, risk] };
}

const fires = (s: XS, p: XP, b: Bars, i: number, ctx: StrategyCtx) => i >= 1 && conditions(s, p, b, i, ctx).all.every((k) => k.pass);

export const emaCross = swingStrategy<XP, XS>({
  id: "ema-original",
  name: "EMA 20/50 crossover – Original",
  summary: "Buy alert when the 20 EMA crosses above the 50 EMA, today or 1 candle ago, with the close above the 20 EMA and RSI at 50 or more. One alert per cross. Sell: stop 2 ATR below entry (max 8%); target 1 at 2× the risk (sell half, stop to breakeven), target 2 at 3× the risk (sell the rest); sell everything when the 20 EMA crosses back below the 50 EMA or the close falls below the 50 EMA.",
  defaults: EMA_CROSS_DEFAULTS,
  choices: { trendFilter: ["none", "above200"], mode: ["crossover", "trend"] },
  scenarios: [
    { name: "Cross today only", params: { window: 1 } },
    { name: "Also above the 200-day SMA", params: { trendFilter: "above200" } },
    { name: "Only stocks stronger than NIFTY 50", params: { leadersOnly: true } },
    { name: "Volume above 1.5×", params: { volMult: 1.5 } },
    { name: "Targets 1.5R and 3R", params: { target1R: 1.5 } },
    { name: "Targets 2R and 4R", params: { target2R: 4 } },
    { name: "Trail the rest (2 ATR), no target 2", params: { target2R: 0, trailAtr: 2 } },
    { name: "Stop 1.5 ATR", params: { stopAtr: 1.5 } },
    { name: "No 50 EMA close exit", params: { exitBelowSlow: false } },
    { name: "Hold up to 30 days", params: { maxHoldDays: 30 } },
  ],
  requires: {},
  universes: () => ["selected"],
  usesRegimeFilter: () => true,
  alertWindow: (p) => Math.max(1, p.window),
}, {
  prepareSymbol(b: Bars): XS {
    return { e20: ema(b.c, 20), e50: ema(b.c, 50), s200: sma(b.c, 200), atr: atr(b.h, b.l, b.c, 14), rsi: rsi(b.c, 14), adx14: adx(b.h, b.l, b.c, 14).adx, volAvg: avgPrior(b.v, 20), tv: tradedValueCr(b, 20) };
  },
  candidates: (ctx) => membersOf(ctx, ["selected"]),
  evaluate(s, { b, i, ctx }): Evaluation {
    const p = ctx.params;
    const k = conditions(s, p, b, i, ctx);
    const c = b.c[i], a = s.atr[i];
    const score = Math.round(((s.e20[i] - s.e50[i]) / s.e50[i]) * 10000) / 100;
    const failed = k.all.filter((x) => !x.pass);
    if (!failed.length) {
      if (fires(s, p, b, i - 1, ctx)) return { checks: k.all, entry: null, watch: null, score }; // one alert per cross
      const risk = p.stopAtr * a;
      const t1 = c + p.target1R * risk, t2 = p.target2R > 0 ? c + p.target2R * risk : null;
      return {
        checks: k.all, watch: null, score,
        entry: {
          reason: `${p.mode === "trend" ? "EMA trend confirmed: 20 EMA above the 50 EMA, 50 EMA rising" : `20 EMA crossed above the 50 EMA ${agoText(k.ago)}`}; sell half near ${fmt(t1)} (target 1)${t2 != null ? `, the rest near ${fmt(t2)} (target 2)` : ""}, stop ${fmt(c - risk)} (levels from the next open)`,
          stop: { atr: a, atrMult: p.stopAtr },
          target: { r: p.target1R, fraction: p.partialFraction, breakeven: true, ...(p.target2R > 0 ? { secondR: p.target2R } : {}) },
          maxHoldDays: p.maxHoldDays > 0 ? p.maxHoldDays : undefined,
          tag: p.mode === "trend" ? "EMA trend" : "20/50 cross", rank: score, checks: k.all,
        },
      };
    }
    if (failed.every((x) => x.kind === "risk")) return { checks: k.all, entry: null, score, watch: `cross rejected: ${failed[0].label.toLowerCase()}` };
    if (p.mode !== "trend" && !k.cross.pass && i >= 1 && s.e20[i] < s.e50[i] && s.e20[i] - s.e20[i - 1] > s.e50[i] - s.e50[i - 1]) {
      const gap = ((s.e50[i] - s.e20[i]) / s.e50[i]) * 100;
      if (gap <= p.nearPct) return { checks: k.all, entry: null, score, watch: `20 EMA is ${fmt(gap, 2)}% below the 50 EMA and closing in: a cross may come in the next candles` };
    }
    return { checks: k.all, entry: null, watch: null, score };
  },
  exit(s, { b, i, ctx }) {
    const p = ctx.params;
    if (p.exitOnCrossDown && crossedBelow(s.e20, s.e50, i)) return { reason: "20 EMA crossed below the 50 EMA" };
    if (p.exitBelowSlow && b.c[i] < s.e50[i]) return { reason: `closed below the 50 EMA (${fmt(s.e50[i])})` };
    return null;
  },
  trail(s, { b, i, ctx }, pos) {
    const p = ctx.params;
    if (p.trailAtr <= 0 || !pos.target?.done) return null; // trail the rest only after target 1
    let hc = -Infinity;
    for (let j = i; j >= 0 && b.day[j] >= pos.entryDay; j--) hc = Math.max(hc, b.c[j]);
    return hc - p.trailAtr * s.atr[i];
  },
});

/** The improved version: the same stop, target and exit code, entered on the EMA trend instead of the cross. */
export const emaTrendImproved = {
  ...emaCross,
  id: "ema-improved",
  name: "EMA trend confirmation – Improved",
  summary: "Buy when the 20 EMA is above the 50 EMA, the 50 EMA is rising over 10 days, the close is above the 20 EMA, RSI(14) is between 55 and 70, ADX(14) is above 20, volume is at least 1.3× the 20-day average, traded value is at least ₹5 crore and NIFTY 50 is above its 50-day SMA. One alert, on the first candle where all of these hold. Stop 2 ATR (max 8%); half at 2R, the rest at 3R; sell when the 20 EMA crosses below the 50 EMA or the close falls below the 50 EMA.",
  defaults: { ...EMA_CROSS_DEFAULTS, mode: "trend", rsiMin: 55, rsiMax: 70, adxMin: 20, slowRisingDays: 10, volMult: 1.3, niftyTrend: true },
};
