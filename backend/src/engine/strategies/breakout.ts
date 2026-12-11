/**
 * Strategy 2: Trend template + volatility breakout (swing, about 1 to 3 months).
 *
 * Trend template: close above the 50, 150 and 200-day SMAs, 50 > 150 > 200, the 200-day SMA rising,
 * within 25% of the 52-week high, and relative strength in the top 30% of the selected lists.
 * Breakout: today's close above the highest high of the previous 20 completed sessions (today's
 * candle is not part of that high) on at least 1.5 × the 50-day average volume.
 * Optional confirmations (off unless switched on): ADX(14) above 20, RSI(14) 55 to 75, positive MACD
 * histogram, sector stronger than its benchmark.
 * Stop: entry − 2 × ATR(14). If that is more than 8% below the entry the trade is rejected (default)
 * or, if you choose, the stop is capped at 8%.
 * Exits: the stop, a close below the 20-day SMA, the optional trailing stop, a broken trend (close
 * below the 150-day SMA or the 50-day SMA below the 150-day SMA), or the maximum holding period.
 */
import { adx, atr, avgPrior, macd, rollingMax, rsi, sma } from "../indicators.js";
import { judge, membersOf, swingStrategy } from "../strategy.js";
import type { Bars, Check } from "../types.js";
import { fmt, marketCtx, pct, relStrength, ret, tradedValueCr } from "./market.js";

export const BREAKOUT_DEFAULTS = {
  ma200RisingDays: 20,
  nearHighPct: 25,
  rsMin: 70, // RS percentile: 70 = top 30%
  breakoutDays: 20,
  volMult: 1.5,
  volAvgDays: 50,
  minTradedValueCr: 5,
  useAdx: false, adxMin: 20,
  useRsi: false, rsiMin: 55, rsiMax: 75,
  useMacd: false,
  useSectorRs: false,
  stopAtr: 2,
  maxStopPct: 8,
  stopPolicy: "reject", // or "cap": cap the stop at maxStopPct instead of rejecting the trade
  exitMa: 20,
  exitOnTrendBreak: true,
  trailAtr: 0, // trailing stop at the highest close since entry minus this many ATR; 0 = off
  maxHoldDays: 63, // about 3 months; 0 = no limit
  watchWithinPct: 3, // WATCH when the template passes and the close is this close to the breakout level
};
type BP = typeof BREAKOUT_DEFAULTS;

interface BS { s20: Float64Array; s50: Float64Array; s150: Float64Array; s200: Float64Array; hi52: Float64Array; priorHigh: Float64Array; volAvg: Float64Array; atr: Float64Array; adx: Float64Array; rsi: Float64Array; hist: Float64Array; tv: Float64Array; exitMa: Float64Array }

export const trendBreakout = swingStrategy<BP, BS>({
  id: "trend-breakout",
  name: "Trend template breakout",
  summary: "Daily: close above the 50, 150 and 200-day SMAs (50 > 150 > 200, 200 rising), within 25% of the 52-week high and relative strength in the top 30%. Buy a close above the previous 20-day high on 1.5× the 50-day average volume. Stop 2 ATR below entry; trades needing a stop more than 8% away are rejected. Sell on a close below the 20-day SMA, a broken trend or after about 3 months.",
  defaults: BREAKOUT_DEFAULTS,
  choices: { stopPolicy: ["reject", "cap"] },
  scenarios: [
    { name: "RS top 20%", params: { rsMin: 80 } },
    { name: "RS top 40%", params: { rsMin: 60 } },
    { name: "Volume 2×", params: { volMult: 2 } },
    { name: "55-day breakout", params: { breakoutDays: 55 } },
    { name: "Exit below the 50-day SMA", params: { exitMa: 50 } },
    { name: "Trailing stop 3 ATR", params: { trailAtr: 3 } },
  ],
  requires: {},
  universes: () => ["selected"],
  usesRegimeFilter: () => true,
}, {
  prepareSymbol(b: Bars, p: BP): BS {
    return {
      s20: sma(b.c, 20), s50: sma(b.c, 50), s150: sma(b.c, 150), s200: sma(b.c, 200), hi52: rollingMax(b.h, 252),
      priorHigh: rollingMax(b.h, p.breakoutDays, false), volAvg: avgPrior(b.v, p.volAvgDays), atr: atr(b.h, b.l, b.c, 14),
      adx: adx(b.h, b.l, b.c, 14).adx, rsi: rsi(b.c, 14), hist: macd(b.c).hist, tv: tradedValueCr(b, 20), exitMa: sma(b.c, p.exitMa),
    };
  },
  candidates: (ctx) => membersOf(ctx, ["selected"]),
  evaluate(s, { b, i, ctx, symbol }) {
    const p = ctx.params;
    const c = b.c[i];
    const mkt = marketCtx(ctx.data);
    const rs = mkt.rsPercentile(symbol, ctx.d);
    const setup: Check[] = [
      { label: `Close above the 50, 150 and 200-day SMAs (${fmt(s.s50[i])}, ${fmt(s.s150[i])}, ${fmt(s.s200[i])})`, pass: c > s.s50[i] && c > s.s150[i] && c > s.s200[i], kind: "setup" },
      { label: "50-day SMA above 150-day, 150-day above 200-day", pass: s.s50[i] > s.s150[i] && s.s150[i] > s.s200[i], kind: "setup" },
      { label: `200-day SMA rising over ${p.ma200RisingDays} days`, pass: i >= p.ma200RisingDays && s.s200[i] > s.s200[i - p.ma200RisingDays], kind: "setup" },
      { label: `Within ${p.nearHighPct}% of the 52-week high ${fmt(s.hi52[i])} (now ${pct(c / s.hi52[i] - 1)})`, pass: c >= s.hi52[i] * (1 - p.nearHighPct / 100), kind: "setup" },
      { label: `Relative strength in the top ${100 - p.rsMin}% (percentile ${fmt(rs, 0)})`, pass: rs >= p.rsMin, kind: "setup" },
      { label: `Traded value ₹${fmt(s.tv[i], 1)} cr a day (needs ₹${p.minTradedValueCr} cr)`, pass: s.tv[i] >= p.minTradedValueCr, kind: "setup" },
    ];
    const volX = b.v[i] / s.volAvg[i];
    const trigger: Check[] = [
      { label: `Close ${fmt(c)} above the previous ${p.breakoutDays}-day high ${fmt(s.priorHigh[i])}`, pass: c > s.priorHigh[i], kind: "trigger" },
      { label: `Volume ${fmt(volX, 1)}× the ${p.volAvgDays}-day average (needs ${p.volMult}×)`, pass: volX >= p.volMult, kind: "trigger" },
    ];
    const optional: Check[] = [];
    if (p.useAdx) optional.push({ label: `ADX(14) ${fmt(s.adx[i], 1)} above ${p.adxMin}`, pass: s.adx[i] > p.adxMin, kind: "optional" });
    if (p.useRsi) optional.push({ label: `RSI(14) ${fmt(s.rsi[i], 1)} between ${p.rsiMin} and ${p.rsiMax}`, pass: s.rsi[i] > p.rsiMin && s.rsi[i] < p.rsiMax, kind: "optional" });
    if (p.useMacd) optional.push({ label: "MACD histogram positive", pass: s.hist[i] > 0, kind: "optional" });
    if (p.useSectorRs) {
      const sec = ctx.data.sectors.get(symbol);
      const rsSec = sec ? relStrength(ret(b.c, i, 126), mkt.sectorRet(sec, ctx.d, 126)) : NaN;
      optional.push({ label: `Stronger than its sector over 6 months (${pct(rsSec)})`, pass: rsSec > 0, kind: "optional" });
    }
    const stopPct = ((p.stopAtr * s.atr[i]) / c) * 100;
    const risk: Check[] = [{ label: `Stop ${p.stopAtr} ATR = ${fmt(stopPct, 1)}% below entry (limit ${p.maxStopPct}%${p.stopPolicy === "cap" ? ", capped" : ""})`, pass: p.stopPolicy === "cap" || stopPct <= p.maxStopPct, kind: "risk" }];
    const checks = [...setup, ...trigger, ...optional, ...risk];
    return judge(checks, () => ({
      reason: `closed above the ${p.breakoutDays}-day high ${fmt(s.priorHigh[i])} on ${fmt(volX, 1)}× volume, RS percentile ${fmt(rs, 0)}`,
      stop: { atr: s.atr[i], atrMult: p.stopAtr, ...(p.stopPolicy === "cap" ? { maxPct: p.maxStopPct } : {}) },
      maxHoldDays: p.maxHoldDays > 0 ? p.maxHoldDays : undefined,
      rank: rs,
    }), (cs) => {
      if (!setup.every((x) => x.pass)) return null;
      const failed = cs.filter((x) => !x.pass);
      if (failed.every((x) => x.kind === "risk")) return `breakout rejected: ${failed[0].label.toLowerCase()}`;
      if (failed.every((x) => x.kind === "optional")) return `breakout without the confirmation: ${failed.map((x) => x.label).join("; ")}`;
      if (c >= s.priorHigh[i] * (1 - p.watchWithinPct / 100)) return `trend template passes; ${pct(c / s.priorHigh[i] - 1)} from the ${p.breakoutDays}-day high ${fmt(s.priorHigh[i])}`;
      return null;
    });
  },
  exit(s, { b, i, ctx }) {
    const p = ctx.params;
    if (b.c[i] < s.exitMa[i]) return { reason: `closed below the ${p.exitMa}-day SMA (${fmt(s.exitMa[i])})` };
    if (p.exitOnTrendBreak && (b.c[i] < s.s150[i] || s.s50[i] < s.s150[i])) return { reason: b.c[i] < s.s150[i] ? "trend broken: closed below the 150-day SMA" : "trend broken: 50-day SMA fell below the 150-day SMA" };
    return null;
  },
  trail(s, { b, i, ctx }, pos) {
    const p = ctx.params;
    if (p.trailAtr <= 0) return null;
    let hc = -Infinity;
    for (let j = i; j >= 0 && b.day[j] >= pos.entryDay; j--) hc = Math.max(hc, b.c[j]);
    return hc - p.trailAtr * s.atr[i];
  },
});
