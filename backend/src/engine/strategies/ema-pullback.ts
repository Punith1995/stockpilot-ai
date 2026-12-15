/**
 * Strategy 3: EMA trend + pullback continuation (swing, about 1 week to 3 months).
 *
 * Weekly trend (complete weeks only): weekly close above the weekly 20 EMA, and that EMA rising.
 * Daily trend: 20 EMA above 50 EMA, 50 EMA rising, close above the 200-day SMA, RSI(14) above 50,
 * enough liquidity, and (default) a leader: stronger than NIFTY 50 over 6 months, the quality that
 * makes the momentum strategy work.
 * Entry A, crossover: the 9 EMA crosses above the 21 EMA, RSI(14) between 50 and 70, volume above
 * the 20-day average (× volMult).
 * Entry B, pullback: price came back to the 20 (or 21) EMA within the tolerance in the last few
 * candles, then today a bullish reversal candle (green, closes above the previous close and in the
 * upper half of its range) closes back above that EMA, with RSI above 50 and the volume check.
 * Stop (documented rule): the higher of entry − 2 × ATR(14) and the last confirmed swing low, so
 * less money is at risk; a swing low less than 1 ATR below the close is ignored as too tight.
 * Trades whose stop is more than maxRiskPct below the entry are rejected.
 * Targets: half at 2R (the stop then moves to breakeven), the rest at 3R or on the trailing stop
 * (highest high since entry − 2 ATR, after target 1).
 * Exits: the 9 EMA falls below the 21 EMA, a close below the 50 EMA while the 20 EMA is falling,
 * a bearish weekly trend (weekly close below its 20 EMA), or the stop.
 */
import { atr, avgPrior, crossedAbove, crossedBelow, ema, rsi, sma } from "../indicators.js";
import { judge, membersOf, swingStrategy } from "../strategy.js";
import type { Bars, Check } from "../types.js";
import { fmt, marketCtx, relStrength, ret, tradedValueCr } from "./market.js";
import { weeklyTrend } from "./weekly.js";

export const EMA_PULLBACK_DEFAULTS = {
  entryMethod: "both", // "crossover", "pullback" or "both"
  weeklyEma: 20,
  ema50RisingDays: 5,
  rsiMin: 50,
  rsiMax: 70,
  volMult: 1, // volume must be above volMult × the 20-day average
  pullbackEma: "ema20", // or "ema21"
  tolMode: "atr", // "atr" or "pct"
  tolAtr: 0.5,
  tolPct: 1.5,
  pullbackBars: 3, // the touch may be today or in the previous 2 candles
  minTradedValueCr: 5,
  leadersOnly: true, // stronger than NIFTY 50 over 6 months
  stopAtr: 2,
  swingLowBars: 15,
  maxRiskPct: 8,
  target1R: 2,
  target2R: 3,
  partialFraction: 0.5,
  trailAtr: 2,
};
type EP = typeof EMA_PULLBACK_DEFAULTS;

interface ES {
  e9: Float64Array; e20: Float64Array; e21: Float64Array; e50: Float64Array; s200: Float64Array; rsi: Float64Array; atr: Float64Array;
  volAvg: Float64Array; tv: Float64Array; wClose: Float64Array; wEma: Float64Array; wRising: Uint8Array;
}

/** Most recent confirmed swing low (a low under the two lows each side of it) within `bars` candles before i. */
export function lastSwingLow(b: Bars, i: number, bars: number): number | null {
  for (let j = i - 2; j >= Math.max(2, i - bars); j--) {
    if (b.l[j] < b.l[j - 1] && b.l[j] < b.l[j - 2] && b.l[j] < b.l[j + 1] && b.l[j] < b.l[j + 2]) return b.l[j];
  }
  return null;
}

export const emaPullback = swingStrategy<EP, ES>({
  id: "ema-pullback",
  name: "EMA trend pullback",
  summary: "Daily, in leaders (stronger than NIFTY 50) in a weekly uptrend (weekly close above a rising weekly 20 EMA) with the 20 EMA above a rising 50 EMA, close above the 200-day SMA and RSI above 50. Buy a 9/21 EMA bullish crossover (RSI 50 to 70, volume above average), or a pullback to the 20 EMA that closes back above it on a bullish reversal candle. Stop: the higher of 2 ATR and the last swing low (max 8%). Half at 2R, rest at 3R or a trailing stop. Sell when the 9 EMA falls below the 21 EMA, on a close below the 50 EMA with a falling 20 EMA, or when the weekly trend turns bearish.",
  defaults: EMA_PULLBACK_DEFAULTS,
  choices: { entryMethod: ["both", "crossover", "pullback"], pullbackEma: ["ema20", "ema21"], tolMode: ["atr", "pct"] },
  scenarios: [
    { name: "Crossover only", params: { entryMethod: "crossover" } },
    { name: "Pullback only", params: { entryMethod: "pullback" } },
    { name: "Volume 1.3×", params: { volMult: 1.3 } },
    { name: "Stop 1.5 ATR", params: { stopAtr: 1.5 } },
    { name: "Targets 1.5R and 2.5R", params: { target1R: 1.5, target2R: 2.5 } },
    { name: "Pullback tolerance 1 ATR", params: { tolAtr: 1 } },
    { name: "Every stock, not only leaders", params: { leadersOnly: false } },
    { name: "Let the rest run (no 3R target)", params: { target2R: 0 } },
  ],
  requires: {},
  universes: () => ["selected"],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b: Bars, p: EP): ES {
    const w = weeklyTrend(b, p.weeklyEma);
    return {
      e9: ema(b.c, 9), e20: ema(b.c, 20), e21: ema(b.c, 21), e50: ema(b.c, 50), s200: sma(b.c, 200), rsi: rsi(b.c, 14), atr: atr(b.h, b.l, b.c, 14),
      volAvg: avgPrior(b.v, 20), tv: tradedValueCr(b, 20), wClose: w.close, wEma: w.ema, wRising: w.rising,
    };
  },
  candidates: (ctx) => membersOf(ctx, ["selected"]),
  evaluate(s, { b, i, ctx }) {
    const p = ctx.params;
    const c = b.c[i], a = s.atr[i];
    const setup: Check[] = [
      { label: `Weekly close above the weekly ${p.weeklyEma} EMA (${fmt(s.wEma[i])})`, pass: s.wClose[i] > s.wEma[i], kind: "setup" },
      { label: `Weekly ${p.weeklyEma} EMA rising`, pass: s.wRising[i] === 1, kind: "setup" },
      { label: `20 EMA above 50 EMA (${fmt(s.e20[i])} vs ${fmt(s.e50[i])})`, pass: s.e20[i] > s.e50[i], kind: "setup" },
      { label: `50 EMA rising over ${p.ema50RisingDays} days`, pass: i >= p.ema50RisingDays && s.e50[i] > s.e50[i - p.ema50RisingDays], kind: "setup" },
      { label: `Close above the 200-day SMA (${fmt(s.s200[i])})`, pass: c > s.s200[i], kind: "setup" },
      { label: `RSI(14) ${fmt(s.rsi[i], 1)} above ${p.rsiMin}`, pass: s.rsi[i] > p.rsiMin, kind: "setup" },
      { label: `Traded value ₹${fmt(s.tv[i], 1)} cr a day (needs ₹${p.minTradedValueCr} cr)`, pass: s.tv[i] >= p.minTradedValueCr, kind: "setup" },
    ];
    const rs6 = relStrength(ret(b.c, i, 126), marketCtx(ctx.data).indexRet(ctx.d, 126));
    if (p.leadersOnly) setup.push({ label: `Stronger than NIFTY 50 over 6 months (${Number.isFinite(rs6) ? `${rs6 >= 0 ? "+" : "−"}${Math.abs(rs6 * 100).toFixed(1)}%` : "—"})`, pass: rs6 > 0, kind: "setup" });
    const volX = b.v[i] / s.volAvg[i];
    const volCheck: Check = { label: `Volume ${fmt(volX, 1)}× the 20-day average (needs above ${p.volMult}×)`, pass: volX > p.volMult, kind: "trigger" };
    const cross: Check[] = [
      { label: "9 EMA crossed above the 21 EMA today", pass: crossedAbove(s.e9, s.e21, i), kind: "trigger" },
      { label: `RSI(14) between ${p.rsiMin} and ${p.rsiMax}`, pass: s.rsi[i] >= p.rsiMin && s.rsi[i] <= p.rsiMax, kind: "trigger" },
      volCheck,
    ];
    const pe = p.pullbackEma === "ema21" ? s.e21 : s.e20;
    const peName = p.pullbackEma === "ema21" ? "21 EMA" : "20 EMA";
    let touched = false;
    for (let j = i; j > i - p.pullbackBars && j >= 0; j--) {
      const tol = p.tolMode === "pct" ? pe[j] * (p.tolPct / 100) : p.tolAtr * s.atr[j];
      if (b.l[j] <= pe[j] + tol) { touched = true; break; }
    }
    const range = b.h[i] - b.l[i];
    const reversal = b.c[i] > b.o[i] && i >= 1 && b.c[i] > b.c[i - 1] && range > 0 && (b.c[i] - b.l[i]) / range >= 0.5;
    const pull: Check[] = [
      { label: `Pulled back to the ${peName} (within ${p.tolMode === "pct" ? `${p.tolPct}%` : `${p.tolAtr} ATR`}) in the last ${p.pullbackBars} candles`, pass: touched, kind: "trigger" },
      { label: "Bullish reversal candle (green, above the previous close, upper half of its range)", pass: reversal, kind: "trigger" },
      { label: `Closed back above the ${peName} (${fmt(pe[i])})`, pass: c > pe[i], kind: "trigger" },
      volCheck,
    ];
    const allPass = (xs: Check[]) => xs.every((x) => x.pass);
    const methods: ["Crossover" | "Pullback", Check[]][] = [];
    if (p.entryMethod !== "pullback") methods.push(["Crossover", cross]);
    if (p.entryMethod !== "crossover") methods.push(["Pullback", pull]);
    const fired = methods.find(([, xs]) => allPass(xs));
    const shown = fired ?? [...methods].sort((x, y) => y[1].filter((k) => k.pass).length - x[1].filter((k) => k.pass).length)[0];
    const tag = shown[0];
    const trigger = shown[1].map((x) => ({ ...x, label: `${tag}: ${x.label}` }));

    // stop: the higher of the ATR stop and a confirmed swing low at least 1 ATR below the close
    const atrStop = c - p.stopAtr * a;
    const sl = lastSwingLow(b, i, p.swingLowBars);
    const slValid = sl != null && sl <= c - a;
    const stop = slValid ? Math.max(atrStop, sl!) : atrStop;
    const riskPct = ((c - stop) / c) * 100;
    const risk: Check[] = [{
      label: `Stop ${fmt(stop)} = ${fmt(riskPct, 1)}% below the close (${slValid && sl! > atrStop ? "swing low" : `${p.stopAtr} ATR`}; limit ${p.maxRiskPct}%)`,
      pass: riskPct > 0 && riskPct <= p.maxRiskPct, kind: "risk",
    }];
    const checks = [...setup, ...trigger, ...risk];
    const rsNifty = relStrength(ret(b.c, i, 126), marketCtx(ctx.data).indexRet(ctx.d, 126));
    return judge(checks, () => ({
      reason: tag === "Crossover"
        ? `9 EMA crossed above the 21 EMA in a weekly uptrend, RSI ${fmt(s.rsi[i], 0)}, volume ${fmt(volX, 1)}×`
        : `pulled back to the ${peName} and closed back above it on a bullish candle, RSI ${fmt(s.rsi[i], 0)}, volume ${fmt(volX, 1)}×`,
      stop: { atr: a, atrMult: p.stopAtr, ...(slValid ? { level: sl! } : {}) },
      target: { r: p.target1R, fraction: p.partialFraction, breakeven: true, ...(p.target2R > 0 ? { secondR: p.target2R } : {}) },
      tag,
      rank: Number.isFinite(rsNifty) ? Math.round(rsNifty * 1000) / 10 : 0,
    }), (cs) => {
      if (!setup.every((x) => x.pass)) return null;
      const failed = cs.filter((x) => !x.pass);
      if (failed.every((x) => x.kind === "risk")) return `entry rejected: ${failed[0].label.toLowerCase()}`;
      if ((c - pe[i]) / a <= 1.5) return `uptrend intact and ${fmt((c - pe[i]) / a, 1)} ATR from the ${peName}: watch for a bullish reversal candle`;
      return null;
    });
  },
  exit(s, { b, i, ctx }) {
    if (crossedBelow(s.e9, s.e21, i)) return { reason: "9 EMA fell below the 21 EMA" };
    if (b.c[i] < s.e50[i] && i >= 5 && s.e20[i] < s.e20[i - 5]) return { reason: `closed below the 50 EMA (${fmt(s.e50[i])}) with the 20 EMA falling` };
    if (s.wClose[i] < s.wEma[i]) return { reason: `weekly trend turned bearish: weekly close below the weekly ${ctx.params.weeklyEma} EMA` };
    return null;
  },
  trail(s, { b, i, ctx }, pos) {
    if (!pos.target?.done) return null; // trail the rest only after target 1
    let hh = -Infinity;
    for (let j = i; j >= 0 && b.day[j] >= pos.entryDay; j--) hh = Math.max(hh, b.h[j]);
    return hh - ctx.params.trailAtr * s.atr[i];
  },
});

