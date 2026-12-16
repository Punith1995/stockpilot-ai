/**
 * Strategy 2: Trend reversal (swing, 3 to 15 trading days).
 *
 * Buys a stock that was in a downtrend and has just turned up, on the breakout that confirms the turn.
 * All on completed daily candles:
 *  - Earlier downtrend: the 20 EMA was below the 50 EMA on at least 10 of the last 40 candles.
 *  - Turned up: a higher low (the lowest low of the last 10 candles is above the lowest low of the
 *    30 candles before), the close above the 50 EMA, the 20 EMA rising, the 9 EMA above the 21 EMA.
 *  - Breakout: the close above the highest high of the previous 20 candles, on volume at least 1.5×
 *    its 20-day average, with RSI(14) between 50 and 80.
 *  - Strength: stronger than NIFTY 50 over the last month, NIFTY 50 above its 50-day EMA, enough
 *    liquidity, and not stretched: the close at most 3 ATR above the 20 EMA.
 * One alert per turn: only the first candle where everything lines up counts (none in the 10
 * candles before), and the alert stays fresh today, 1 or 2 candles ago. The buy is skipped when the next open gaps more than 1 ATR above the
 * signal close.
 * Stop 1.5 ATR below entry (a stop more than 7% away rejects the trade). Half is sold at 1.5R (the
 * stop then moves to breakeven), the rest at 3R or on a trailing stop 2 ATR below the highest close,
 * and whatever is left is sold after 15 trading days.
 */
import { atr, avgPrior, ema, rollingMax, rollingMin, rsi } from "../indicators.js";
import { membersOf, swingStrategy, type Evaluation, type StrategyCtx } from "../strategy.js";
import type { Bars, Check, Dataset } from "../types.js";
import { fmt, marketCtx, relStrength, ret, tradedValueCr } from "./market.js";

export const TREND_REVERSAL_DEFAULTS = {
  downLookback: 40, // candles to look back for the earlier downtrend
  downMinDays: 10, // the 20 EMA below the 50 EMA on at least this many of them; 0 = no downtrend needed
  higherLow: true,
  breakoutDays: 20, // close above the highest high of this many previous candles
  firstWithin: 10, // one alert per turn: no earlier signal in this many candles before; 0 = off
  volMult: 1.5, // breakout volume at least this × the 20-day average; 0 = off
  rsiMin: 50,
  rsiMax: 80,
  maxExtAtr: 3, // close at most this many ATR above the 20 EMA; 0 = off
  rsMonth: true, // stronger than NIFTY 50 over the last month (21 candles)
  marketEma: 50, // NIFTY 50 must close above its N-day EMA; 0 = off
  minTradedValueCr: 5,
  window: 3, // the alert stays fresh this many candles, today included
  maxGapAtr: 1, // skip the buy when the next open is more than this many ATR above the close; 0 = off
  stopAtr: 1.5,
  maxStopPct: 7,
  target1R: 1.5,
  partialFraction: 0.5,
  target2R: 3, // 0 = no fixed second target: the rest rides the trailing stop
  trailAtr: 2, // after target 1: stop at the highest close since entry minus this many ATR; 0 = off
  maxHoldDays: 15, // sell what is left after this many trading days; 0 = no limit
  exitEma: 0, // also sell on a close below this EMA (e.g. 20); 0 = off
  nearPct: 3, // WATCH when the turn is in place and the close is within this % below the breakout level
};
type TP = typeof TREND_REVERSAL_DEFAULTS;

interface TS {
  e9: Float64Array; e20: Float64Array; e21: Float64Array; e50: Float64Array; exitE: Float64Array | null;
  atr: Float64Array; rsi: Float64Array; volAvg: Float64Array; tv: Float64Array;
  hiPrev: Float64Array; low10: Float64Array; lowPrior: Float64Array; downDays: Int32Array;
  qual: Int8Array; // cache: 0 unknown, 1 every condition passes on this candle, 2 not
}
interface TM { emaAt: (d: number) => number; closeAt: (d: number) => number }

/** Calendar index of a bar's day (a stock's previous candle may be on an earlier calendar day than ctx.d − 1). */
function dayIndexOf(ctx: StrategyCtx, day: number): number {
  let lo = 0, hi = ctx.d;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.data.days[m] <= day) lo = m; else hi = m - 1; }
  return lo;
}

/** For each candle: on how many of the last n candles (this one included) the 20 EMA was below the 50 EMA. */
export function downDayCounts(e20: Float64Array, e50: Float64Array, n: number): Int32Array {
  const out = new Int32Array(e20.length);
  let run = 0;
  for (let i = 0; i < e20.length; i++) {
    run += e20[i] < e50[i] ? 1 : 0;
    if (i - n >= 0) run -= e20[i - n] < e50[i - n] ? 1 : 0;
    out[i] = run;
  }
  return out;
}

const pct = (x: number) => (Number.isFinite(x) ? `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}%` : "—");

/** Every condition for candle i, grouped. */
function conditions(s: TS, p: TP, b: Bars, i: number, ctx: StrategyCtx, m: TM) {
  const c = b.c[i], a = s.atr[i];
  const d = b.day[i] === ctx.day ? ctx.d : dayIndexOf(ctx, b.day[i]);
  const setup: Check[] = [];
  if (p.downMinDays > 0) setup.push({ label: `Earlier downtrend: 20 EMA below the 50 EMA on ${s.downDays[i]} of the last ${p.downLookback} candles (needs ${p.downMinDays})`, pass: s.downDays[i] >= p.downMinDays, kind: "setup" });
  if (p.higherLow) setup.push({ label: `Higher low: lowest low of 10 candles ${fmt(s.low10[i])} above the 30 before (${fmt(s.lowPrior[i])})`, pass: s.low10[i] > s.lowPrior[i], kind: "setup" });
  setup.push({ label: `Close above the 50 EMA (${fmt(s.e50[i])})`, pass: c > s.e50[i], kind: "setup" });
  setup.push({ label: "20 EMA rising (above its level 5 candles ago)", pass: i >= 5 && s.e20[i] > s.e20[i - 5], kind: "setup" });
  setup.push({ label: `9 EMA above the 21 EMA (${fmt(s.e9[i])} vs ${fmt(s.e21[i])})`, pass: s.e9[i] > s.e21[i], kind: "setup" });
  if (p.rsMonth) {
    const rs = relStrength(ret(b.c, i, 21), marketCtx(ctx.data).indexRet(d, 21));
    setup.push({ label: `Stronger than NIFTY 50 over the last month (${pct(rs)})`, pass: rs > 0, kind: "setup" });
  }
  if (p.marketEma > 0) {
    const ix = m.closeAt(d), ie = m.emaAt(d);
    setup.push({ label: `NIFTY 50 above its ${p.marketEma}-day EMA (${fmt(ix)} vs ${fmt(ie)})`, pass: ix > ie, kind: "setup" });
  }
  setup.push({ label: `Traded value ₹${fmt(s.tv[i], 1)} cr a day (needs ₹${p.minTradedValueCr} cr)`, pass: s.tv[i] >= p.minTradedValueCr, kind: "setup" });

  const trigger: Check[] = [{ label: `Breakout: close ${fmt(c)} above the ${p.breakoutDays}-day high ${fmt(s.hiPrev[i])}`, pass: c > s.hiPrev[i], kind: "trigger" }];

  if (p.volMult > 0) trigger.push({ label: `Volume ${fmt(b.v[i] / s.volAvg[i], 1)}× the 20-day average (needs ${p.volMult}×)`, pass: b.v[i] >= p.volMult * s.volAvg[i], kind: "trigger" });
  trigger.push({ label: `RSI(14) ${fmt(s.rsi[i], 1)} between ${p.rsiMin} and ${p.rsiMax}`, pass: s.rsi[i] >= p.rsiMin && s.rsi[i] <= p.rsiMax, kind: "trigger" });

  const risk: Check[] = [];
  if (p.maxExtAtr > 0) {
    const ext = (c - s.e20[i]) / a;
    risk.push({ label: `Not stretched: close ${fmt(ext, 1)} ATR above the 20 EMA (limit ${p.maxExtAtr})`, pass: ext <= p.maxExtAtr, kind: "risk" });
  }
  const stopPct = ((p.stopAtr * a) / c) * 100;
  risk.push({ label: `Stop ${p.stopAtr} ATR = ${fmt(stopPct, 1)}% below the close (limit ${p.maxStopPct}%)`, pass: stopPct > 0 && stopPct <= p.maxStopPct, kind: "risk" });
  return { setup, trigger, risk, all: [...setup, ...trigger, ...risk] };
}

/** True when every condition passes on candle i (cached per stock). */
function qualifies(s: TS, p: TP, b: Bars, i: number, ctx: StrategyCtx, m: TM): boolean {
  if (i < 1) return false;
  if (!s.qual[i]) s.qual[i] = conditions(s, p, b, i, ctx, m).all.every((k) => k.pass) ? 1 : 2;
  return s.qual[i] === 1;
}

/** Candles back to the last candle that qualified before i, within `within`; 0 when none. */
function earlierSignal(s: TS, p: TP, b: Bars, i: number, ctx: StrategyCtx, m: TM): number {
  for (let k = 1; k <= p.firstWithin && i - k >= 1; k++) if (qualifies(s, p, b, i - k, ctx, m)) return k;
  return 0;
}

export const trendReversal = swingStrategy<TP, TS>({
  id: "trend-reversal",
  name: "Trend reversal",
  summary: "For 3 to 15 trading days. Buys a stock that was in a downtrend (20 EMA below the 50 EMA) and has just turned up: a higher low, the close above the 50 EMA, a rising 20 EMA, the 9 EMA above the 21 EMA, then the first close above the 20-day high on 1.5× volume with RSI 50 to 80. It must beat NIFTY 50 over the last month, and NIFTY 50 must be above its 50-day EMA. One alert per turn, fresh for 3 candles. Stop 1.5 ATR (max 7%); half at 1.5R, the rest at 3R or a 2 ATR trailing stop; sold after 15 days at the latest.",
  defaults: TREND_REVERSAL_DEFAULTS,
  scenarios: [
    { name: "Any breakout, no earlier downtrend needed", params: { downMinDays: 0 } },
    { name: "Longer downtrend (20 of 60 candles)", params: { downLookback: 60, downMinDays: 20 } },
    { name: "Volume 2×", params: { volMult: 2 } },
    { name: "No volume rule", params: { volMult: 0 } },
    { name: "Breakout of the 10-day high", params: { breakoutDays: 10 } },
    { name: "Alert again on every new breakout", params: { firstWithin: 0 } },
    { name: "No market filter", params: { marketEma: 0 } },
    { name: "Every stock, not only stronger than NIFTY", params: { rsMonth: false } },
    { name: "Targets 2R and 4R", params: { target1R: 2, target2R: 4 } },
    { name: "Trail only, no 3R target", params: { target2R: 0 } },
    { name: "Hold up to 10 days", params: { maxHoldDays: 10 } },
    { name: "Stop 2 ATR", params: { stopAtr: 2 } },
    { name: "Sell on a close below the 20 EMA", params: { exitEma: 20 } },
  ],
  requires: {},
  universes: () => ["selected"],
  usesRegimeFilter: () => true,
  alertWindow: (p) => Math.max(1, p.window),
}, {
  prepareSymbol(b: Bars, p: TP): TS {
    const e20 = ema(b.c, 20), e50 = ema(b.c, 50);
    const low10 = rollingMin(b.l, 10);
    const low30 = rollingMin(b.l, 30);
    const hiPrev = rollingMax(b.h, Math.max(1, p.breakoutDays), false);
    const lowPrior = new Float64Array(b.length).fill(NaN);
    for (let i = 10; i < b.length; i++) lowPrior[i] = low30[i - 10];
    return {
      e9: ema(b.c, 9), e20, e21: ema(b.c, 21), e50, exitE: p.exitEma > 0 ? ema(b.c, p.exitEma) : null,
      atr: atr(b.h, b.l, b.c, 14), rsi: rsi(b.c, 14), volAvg: avgPrior(b.v, 20), tv: tradedValueCr(b, 20),
      hiPrev, low10, lowPrior,
      downDays: downDayCounts(e20, e50, Math.max(1, p.downLookback)),
      qual: new Int8Array(b.length),
    };
  },
  prepareMarket(data: Dataset, p: TP): TM {
    const idx = data.index;
    const e = p.marketEma > 0 ? ema(idx.c, p.marketEma) : null;
    return {
      emaAt: (d) => { const j = data.indexLast[d]; return e && j >= 0 ? e[j] : NaN; },
      closeAt: (d) => { const j = data.indexLast[d]; return j >= 0 ? idx.c[j] : NaN; },
    };
  },
  candidates: (ctx) => membersOf(ctx, ["selected"]),
  evaluate(s, { b, i, ctx }, market): Evaluation {
    const p = ctx.params;
    const m = market as TM;
    const k = conditions(s, p, b, i, ctx, m);
    if (!s.qual[i] && i >= 1) s.qual[i] = k.all.every((x) => x.pass) ? 1 : 2;
    const before = p.firstWithin > 0 ? earlierSignal(s, p, b, i, ctx, m) : 0;
    if (p.firstWithin > 0) {
      const first: Check = { label: before ? `Already signalled ${before} candle${before === 1 ? "" : "s"} ago (one alert per turn)` : `First signal of this turn (none in the ${p.firstWithin} candles before)`, pass: !before, kind: "trigger" };
      k.trigger.push(first);
      k.all.splice(k.setup.length + k.trigger.length - 1, 0, first);
    }
    const c = b.c[i], a = s.atr[i];
    const rs = relStrength(ret(b.c, i, 21), marketCtx(ctx.data).indexRet(ctx.d, 21));
    const score = Number.isFinite(rs) ? Math.round(rs * 1000) / 10 : 0;
    const failed = k.all.filter((x) => !x.pass);
    if (!failed.length) {
      return {
        checks: k.all, watch: null, score,
        entry: {
          reason: `turned up from a downtrend and closed above the ${p.breakoutDays}-day high ${fmt(s.hiPrev[i])} on ${fmt(b.v[i] / s.volAvg[i], 1)}× volume, RSI ${fmt(s.rsi[i], 0)}, ${pct(rs)} vs NIFTY 50 over a month`,
          stop: { atr: a, atrMult: p.stopAtr },
          target: { r: p.target1R, fraction: p.partialFraction, breakeven: true, ...(p.target2R > 0 ? { secondR: p.target2R } : {}) },
          maxHoldDays: p.maxHoldDays > 0 ? p.maxHoldDays : undefined,
          maxEntryPrice: p.maxGapAtr > 0 ? c + p.maxGapAtr * a : undefined,
          tag: "Reversal breakout", rank: score, checks: k.all,
        },
      };
    }
    if (failed.every((x) => x.kind === "risk")) return { checks: k.all, entry: null, score, watch: `breakout rejected: ${failed[0].label.toLowerCase()}` };
    if (k.setup.every((x) => x.pass) && !k.trigger[0].pass && !before) {
      const gap = ((s.hiPrev[i] - c) / s.hiPrev[i]) * 100;
      if (gap >= 0 && gap <= p.nearPct) return { checks: k.all, entry: null, score, watch: `turned up from a downtrend; ${fmt(gap, 1)}% below the ${p.breakoutDays}-day high ${fmt(s.hiPrev[i])}: buy on a close above it with volume` };
    }
    return { checks: k.all, entry: null, watch: null, score };
  },
  exit(s, { b, i, ctx }) {
    if (s.exitE && b.c[i] < s.exitE[i]) return { reason: `closed below the ${ctx.params.exitEma} EMA` };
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
