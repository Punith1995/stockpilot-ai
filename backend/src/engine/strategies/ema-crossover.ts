/**
 * Strategy 2: EMA crossover alert (swing).
 *
 * BUY when, on completed daily candles,
 *  - the 9 EMA crossed above the 21 EMA today, 1 or 2 candles ago (window 3), or
 *  - the 20 EMA crossed above the 50 EMA within the last 3 candles (window 3),
 * and the faster EMA is still above the slower one.
 * Filters (each can be switched off): close above the 200-day SMA, and a "leader": stronger than
 * NIFTY 50 over 6 months. Those two filters are what make the momentum strategy work: crosses in
 * weak stocks or downtrends fail far more often. Optional: volume above its average. Enough
 * liquidity is always required.
 * The alert fires once per cross: on the first candle where the cross is in the window and the
 * filters pass, so one cross gives one BUY, not one every day of the window.
 * Stop: entry − 2 × ATR(14); a trade whose stop would be more than 8% away is rejected.
 * Exits: half at 2R (the stop then moves to breakeven); the rest rides a trailing stop 3 ATR below
 * the highest close (or a fixed second target if you set one), and everything is sold when the
 * EMA pair that gave the entry crosses back down (9 below 21, or 20 below 50).
 */
import { atr, avgPrior, crossedAbove, crossedBelow, ema, sma } from "../indicators.js";
import { membersOf, swingStrategy, type Evaluation, type StrategyCtx } from "../strategy.js";
import type { Bars, Check } from "../types.js";
import { fmt, marketCtx, relStrength, ret, tradedValueCr } from "./market.js";

export const EMA_CROSSOVER_DEFAULTS = {
  use9x21: true,
  window9x21: 3, // candles, counting today: today, 1 or 2 candles ago
  use20x50: true,
  window20x50: 3,
  trendFilter: "above200", // or "none"
  leadersOnly: true, // stronger than NIFTY 50 over 6 months
  volMult: 0, // volume at least this × the 20-day average; 0 = off
  minTradedValueCr: 5,
  stopAtr: 2,
  maxStopPct: 8,
  target1R: 2,
  target2R: 0, // 0 = no fixed second target: the rest rides the trailing stop
  partialFraction: 0.5,
  trailAtr: 3, // after target 1: stop at the highest close since entry minus this many ATR; 0 = off
  exitRule: "matching", // "matching": the pair that gave the entry; or always "ema9x21" / "ema20x50"
  maxHoldDays: 0, // 0 = no limit
  nearPct: 0.5, // WATCH when the faster EMA is this close below the slower one and closing in
};
type XP = typeof EMA_CROSSOVER_DEFAULTS;

interface XS { e9: Float64Array; e20: Float64Array; e21: Float64Array; e50: Float64Array; s200: Float64Array; atr: Float64Array; volAvg: Float64Array; tv: Float64Array }

/** Candles since the fast EMA crossed above the slow one (0 = today), if within the window and still above; else −1. */
export function crossAgo(fast: Float64Array, slow: Float64Array, i: number, window: number): number {
  if (!(fast[i] > slow[i])) return -1;
  for (let k = 0; k < window && i - k >= 1; k++) if (crossedAbove(fast, slow, i - k)) return k;
  return -1;
}

const agoText = (k: number) => (k === 0 ? "today" : k === 1 ? "1 candle ago" : `${k} candles ago`);

function pairs(s: XS, p: XP, i: number) {
  return {
    x921: p.use9x21 ? crossAgo(s.e9, s.e21, i, p.window9x21) : -1,
    x2050: p.use20x50 ? crossAgo(s.e20, s.e50, i, p.window20x50) : -1,
  };
}

/** Filters that must also pass on the alert candle. */
function filters(s: XS, p: XP, b: Bars, i: number, ctx: StrategyCtx): Check[] {
  const out: Check[] = [{ label: `Traded value ₹${fmt(s.tv[i], 1)} cr a day (needs ₹${p.minTradedValueCr} cr)`, pass: s.tv[i] >= p.minTradedValueCr, kind: "setup" }];
  if (p.trendFilter === "above200") out.push({ label: `Close above the 200-day SMA (${fmt(s.s200[i])})`, pass: b.c[i] > s.s200[i], kind: "setup" });
  if (p.leadersOnly) {
    const d = ctx.data.last.get(b.symbol) ? dayIndexOf(ctx, b.day[i]) : ctx.d;
    const rs = relStrength(ret(b.c, i, 126), marketCtx(ctx.data).indexRet(d, 126));
    out.push({ label: `Stronger than NIFTY 50 over 6 months (${Number.isFinite(rs) ? `${rs >= 0 ? "+" : "−"}${Math.abs(rs * 100).toFixed(1)}%` : "—"})`, pass: rs > 0, kind: "setup" });
  }
  if (p.volMult > 0) out.push({ label: `Volume ${fmt(b.v[i] / s.volAvg[i], 1)}× the 20-day average (needs ${p.volMult}×)`, pass: b.v[i] >= p.volMult * s.volAvg[i], kind: "trigger" });
  return out;
}

/** Calendar index of a bar's day (the previous candle may be on an earlier calendar day than ctx.d − 1). */
function dayIndexOf(ctx: StrategyCtx, day: number): number {
  let lo = 0, hi = ctx.d;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.data.days[m] <= day) lo = m; else hi = m - 1; }
  return lo;
}

const fires = (s: XS, p: XP, b: Bars, i: number, ctx: StrategyCtx) => {
  if (i < 1) return false;
  const x = pairs(s, p, i);
  return (x.x921 >= 0 || x.x2050 >= 0) && filters(s, p, b, i, ctx).every((c) => c.pass);
};

export const emaCrossover = swingStrategy<XP, XS>({
  id: "ema-crossover",
  name: "EMA crossover",
  summary: "Daily alert when the 9 EMA crosses above the 21 EMA today, 1 or 2 candles ago, or the 20 EMA crosses above the 50 EMA within the last 3 candles, with the faster EMA still above, in stocks above their 200-day SMA that are beating NIFTY 50. One alert per cross. Stop 2 ATR below entry (max 8%); half at 2R, the rest rides a 3 ATR trailing stop. Sell everything when the same EMA pair crosses back down.",
  defaults: EMA_CROSSOVER_DEFAULTS,
  choices: { trendFilter: ["none", "above200"], exitRule: ["matching", "ema9x21", "ema20x50"] },
  scenarios: [
    { name: "9/21 cross only", params: { use20x50: false } },
    { name: "20/50 cross only", params: { use9x21: false } },
    { name: "Every stock, not only leaders", params: { leadersOnly: false } },
    { name: "No 200-day SMA filter", params: { trendFilter: "none" } },
    { name: "Plain crosses, no filters", params: { trendFilter: "none", leadersOnly: false } },
    { name: "Volume above 1.5×", params: { volMult: 1.5 } },
    { name: "Fixed second target at 3R", params: { target2R: 3, trailAtr: 0 } },
    { name: "Tighter trail, 2 ATR", params: { trailAtr: 2 } },
    { name: "Stop 1.5 ATR", params: { stopAtr: 1.5 } },
  ],
  requires: {},
  universes: () => ["selected"],
  usesRegimeFilter: () => true,
  alertWindow: (p) => Math.max(p.use9x21 ? p.window9x21 : 1, p.use20x50 ? p.window20x50 : 1),
}, {
  prepareSymbol(b: Bars): XS {
    return {
      e9: ema(b.c, 9), e21: ema(b.c, 21), e20: ema(b.c, 20), e50: ema(b.c, 50), s200: sma(b.c, 200),
      atr: atr(b.h, b.l, b.c, 14), volAvg: avgPrior(b.v, 20), tv: tradedValueCr(b, 20),
    };
  },
  candidates: (ctx) => membersOf(ctx, ["selected"]),
  evaluate(s, { b, i, ctx }): Evaluation {
    const p = ctx.params;
    const c = b.c[i], a = s.atr[i];
    const x = pairs(s, p, i);
    const parts: string[] = [];
    if (x.x921 >= 0) parts.push(`9 EMA crossed above the 21 EMA ${agoText(x.x921)}`);
    if (x.x2050 >= 0) parts.push(`20 EMA crossed above the 50 EMA ${agoText(x.x2050)}`);
    const which = [p.use9x21 && `9/21 within ${p.window9x21}`, p.use20x50 && `20/50 within ${p.window20x50}`].filter(Boolean).join(", ");
    const cross: Check = { label: parts.length ? parts.join("; ") : `No bullish EMA cross in the window (${which} candles)`, pass: parts.length > 0, kind: "trigger" };
    const stopPct = ((p.stopAtr * a) / c) * 100;
    const risk: Check = { label: `Stop ${p.stopAtr} ATR = ${fmt(stopPct, 1)}% below the close (limit ${p.maxStopPct}%)`, pass: stopPct > 0 && stopPct <= p.maxStopPct, kind: "risk" };
    const checks = [cross, ...filters(s, p, b, i, ctx), risk];
    const tag = x.x921 >= 0 && x.x2050 >= 0 ? "9/21 and 20/50 cross" : x.x921 >= 0 ? "9/21 cross" : "20/50 cross";
    const rsNifty = relStrength(ret(b.c, i, 126), marketCtx(ctx.data).indexRet(ctx.d, 126));
    const score = Number.isFinite(rsNifty) ? Math.round(rsNifty * 1000) / 10 : 0;
    const failed = checks.filter((k) => !k.pass);
    if (!failed.length) {
      // one alert per cross: only on the first candle where the cross and the filters line up
      if (fires(s, p, b, i - 1, ctx)) return { checks, entry: null, watch: null, score };
      return {
        checks, watch: null, score,
        entry: {
          reason: `${parts.join("; ")}`,
          stop: { atr: a, atrMult: p.stopAtr },
          target: { r: p.target1R, fraction: p.partialFraction, breakeven: true, ...(p.target2R > 0 ? { secondR: p.target2R } : {}) },
          maxHoldDays: p.maxHoldDays > 0 ? p.maxHoldDays : undefined,
          tag, rank: score, checks,
        },
      };
    }
    if (failed.every((k) => k.kind === "risk")) return { checks, entry: null, score, watch: `cross rejected: ${failed[0].label.toLowerCase()}` };
    if (!cross.pass) {
      // about to cross: the faster EMA just below the slower one and closing in
      const near = (f: Float64Array, sl: Float64Array, fName: string, sName: string) => {
        if (i < 1 || !(f[i] < sl[i]) || !(f[i] - f[i - 1] > sl[i] - sl[i - 1])) return null;
        const gap = ((sl[i] - f[i]) / sl[i]) * 100;
        return gap <= p.nearPct ? `${fName} is ${fmt(gap, 2)}% below the ${sName} and closing in` : null;
      };
      const w = (p.use9x21 ? near(s.e9, s.e21, "9 EMA", "21 EMA") : null) ?? (p.use20x50 ? near(s.e20, s.e50, "20 EMA", "50 EMA") : null);
      if (w && filters(s, p, b, i, ctx).filter((k) => k.kind === "setup").every((k) => k.pass)) return { checks, entry: null, score, watch: w };
    }
    return { checks, entry: null, watch: null, score };
  },
  exit(s, { i, ctx }, pos) {
    const p = ctx.params;
    const pair = p.exitRule === "ema20x50" || (p.exitRule === "matching" && pos.tag === "20/50 cross") ? "20x50" : "9x21";
    if (pair === "9x21" && crossedBelow(s.e9, s.e21, i)) return { reason: "9 EMA crossed below the 21 EMA" };
    if (pair === "20x50" && crossedBelow(s.e20, s.e50, i)) return { reason: "20 EMA crossed below the 50 EMA" };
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
