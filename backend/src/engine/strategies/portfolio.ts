/**
 * Portfolio strategies (target weights on rebalance days):
 *  1. Momentum 30 (monthly)
 *  2. Quality-Value (quarterly, after each results season)
 *  3. Dual-momentum rotation (monthly)
 */
import { rollingVol, sma } from "../indicators.js";
import { barToday, crossesMonthDay, firstTradingDayOfMonth, membersOf, type StrategyCtx, type StrategyDef } from "../strategy.js";
import type { Bars, Signal, UniverseId } from "../types.js";

// ------------------------------------------------------------------ 1. Momentum 30

export const MOMENTUM_DEFAULTS = {
  universe: "nifty200",
  top: 25,
  keepRank: 40,
  shortDays: 126,
  longDays: 252,
  skipDays: 21,
  volDays: 252,
  trendMa: 200,
  rebalanceBandPct: 20,
};
type MP = typeof MOMENTUM_DEFAULTS;

interface MomPrep { score: Map<string, Float64Array>; ma: Map<string, Float64Array> }

/** Score = average of the 6- and 12-month returns, both ending `skip` days ago, divided by annualised volatility. */
export function momentumScore(b: Bars, p: MP): Float64Array {
  const out = new Float64Array(b.length).fill(NaN);
  const vol = rollingVol(b.c, p.volDays);
  for (let i = p.skipDays + p.longDays; i < b.length; i++) {
    const end = b.c[i - p.skipDays];
    const r6 = end / b.c[i - p.skipDays - p.shortDays] - 1;
    const r12 = end / b.c[i - p.skipDays - p.longDays] - 1;
    const v = vol[i] * Math.sqrt(252);
    if (v > 0) out[i] = ((r6 + r12) / 2) / v;
  }
  return out;
}

export const momentum30: StrategyDef<MP> = {
  id: "momentum-30",
  name: "Momentum 30",
  summary: "Monthly: NIFTY 200 stocks above their 200-day average, ranked by 6- and 12-month return (skipping the last month) divided by volatility. Hold the top 25 equally; keep a holding until it drops below rank 40.",
  kind: "portfolio",
  rebalance: "monthly",
  defaults: MOMENTUM_DEFAULTS,
  choices: { universe: ["nifty50", "nifty200", "nifty500"] },
  scenarios: [
    { name: "Top 15", params: { top: 15, keepRank: 25 } },
    { name: "Top 35", params: { top: 35, keepRank: 55 } },
    { name: "No skip month", params: { skipDays: 0 } },
    { name: "Keep until rank 25", params: { keepRank: 25 } },
    { name: "Keep until rank 60", params: { keepRank: 60 } },
  ],
  requires: {},
  universes: (p) => [p.universe as UniverseId],
  usesRegimeFilter: () => true,
  prepare(data, p): MomPrep {
    const score = new Map<string, Float64Array>(), ma = new Map<string, Float64Array>();
    for (const [sym, b] of data.bars) { score.set(sym, momentumScore(b, p)); ma.set(sym, sma(b.c, p.trendMa)); }
    return { score, ma };
  },
  isRebalanceDay: (ctx) => firstTradingDayOfMonth(ctx.data, ctx.d),
  generateSignals(ctx: StrategyCtx<MP>): Signal[] {
    const p = ctx.params;
    const prep = ctx.prep as MomPrep;
    const ranked: { sym: string; score: number }[] = [];
    for (const sym of membersOf(ctx, [p.universe as UniverseId])) {
      const i = barToday(ctx.data, sym, ctx.d);
      if (i < 0) continue;
      const sc = prep.score.get(sym)?.[i], ma = prep.ma.get(sym)?.[i];
      const c = ctx.data.bars.get(sym)!.c[i];
      if (sc != null && Number.isFinite(sc) && ma != null && c > ma) ranked.push({ sym, score: sc });
    }
    ranked.sort((a, b) => b.score - a.score);
    const rank = new Map(ranked.map((x, k) => [x.sym, k + 1]));
    const keep = ctx.positions.map((x) => x.symbol).filter((s) => (rank.get(s) ?? Infinity) <= p.keepRank).sort((a, b) => rank.get(a)! - rank.get(b)!);
    const chosen = new Set(keep.slice(0, p.top));
    for (const x of ranked) { if (chosen.size >= p.top) break; chosen.add(x.sym); }
    return [...chosen].map((sym) => ({ symbol: sym, action: "BUY", targetWeight: 1 / p.top, reason: `rank ${rank.get(sym)} of ${ranked.length}, score ${ranked.find((x) => x.sym === sym)!.score.toFixed(2)}` }));
  },
};

// ------------------------------------------------------------------ 2. Quality-Value

export const QV_DEFAULTS = {
  universe: "nifty500",
  minRoe: 15,
  roeYears: 3,
  maxDebtEquity: 0.5,
  top: 20,
  rebalanceDates: "02-16,06-01,08-16,11-16", // the day after each results deadline
  rebalanceBandPct: 20,
};
type QP = typeof QV_DEFAULTS;

export const qualityValue: StrategyDef<QP> = {
  id: "quality-value",
  name: "Quality-Value",
  summary: "Quarterly after each results season: NIFTY 500 stocks with ROE above 15% in each of the last 3 years, debt/equity below 0.5 and positive operating cash flow, ranked by earnings yield. Hold the top 20 equally.",
  kind: "portfolio",
  rebalance: "quarterly",
  defaults: QV_DEFAULTS,
  choices: { universe: ["nifty200", "nifty500"] },
  scenarios: [
    { name: "Top 10", params: { top: 10 } },
    { name: "Top 30", params: { top: 30 } },
    { name: "ROE above 20%", params: { minRoe: 20 } },
    { name: "Debt/equity below 1", params: { maxDebtEquity: 1 } },
  ],
  requires: { fundamentals: "pointInTime" },
  universes: (p) => [p.universe as UniverseId],
  usesRegimeFilter: () => true,
  prepare: () => null,
  isRebalanceDay: (ctx) => crossesMonthDay(ctx.data, ctx.d, String(ctx.params.rebalanceDates).split(",").map((s) => s.trim()).filter(Boolean)),
  generateSignals(ctx: StrategyCtx<QP>): Signal[] {
    const p = ctx.params;
    const f = ctx.data.fundamentals;
    if (!f) return [];
    const picks: { sym: string; ey: number; roe: number }[] = [];
    for (const sym of membersOf(ctx, [p.universe as UniverseId])) {
      const i = barToday(ctx.data, sym, ctx.d);
      if (i < 0) continue;
      const rows = f.asOf(sym, ctx.day);
      const years = [...new Map(rows.map((r) => [r.fiscalYear, r])).values()].slice(0, p.roeYears);
      if (years.length < p.roeYears || !years.every((r) => r.roe != null && r.roe > p.minRoe)) continue;
      const latest = years[0];
      if (!(latest.debtToEquity != null && latest.debtToEquity < p.maxDebtEquity)) continue;
      if (!(latest.operatingCashFlow != null && latest.operatingCashFlow > 0)) continue;
      if (!(latest.epsTtm != null && latest.epsTtm > 0)) continue;
      picks.push({ sym, ey: latest.epsTtm / ctx.data.bars.get(sym)!.c[i], roe: latest.roe! });
    }
    picks.sort((a, b) => b.ey - a.ey);
    return picks.slice(0, p.top).map((x, k) => ({ symbol: x.sym, action: "BUY", targetWeight: 1 / p.top, reason: `earnings yield ${(x.ey * 100).toFixed(1)}% (rank ${k + 1}), ROE ${x.roe.toFixed(1)}%` }));
  },
};

// ------------------------------------------------------------------ 3. Dual momentum

export const DUAL_DEFAULTS = {
  equity: "NIFTYBEES",
  gold: "GOLDBEES",
  lookbackDays: 252,
  cashRatePct: 6.5, // liquid-fund return used as the hurdle and earned on cash
  rebalanceBandPct: 5,
};
type DP = typeof DUAL_DEFAULTS;

export const dualMomentum: StrategyDef<DP> = {
  id: "dual-momentum",
  name: "Dual momentum rotation",
  summary: "Monthly: hold whichever of the NIFTY 50 ETF and the gold ETF has the better 12-month return. If neither beats the cash rate, hold cash earning that rate.",
  kind: "portfolio",
  rebalance: "monthly",
  defaults: DUAL_DEFAULTS,
  scenarios: [
    { name: "6-month lookback", params: { lookbackDays: 126 } },
    { name: "9-month lookback", params: { lookbackDays: 189 } },
    { name: "Cash rate 5%", params: { cashRatePct: 5 } },
  ],
  requires: {},
  universes: () => ["etfs"],
  usesRegimeFilter: () => false, // the cash rule is its own market filter
  cashYieldPct: (p) => p.cashRatePct,
  prepare: () => null,
  isRebalanceDay: (ctx) => firstTradingDayOfMonth(ctx.data, ctx.d),
  generateSignals(ctx: StrategyCtx<DP>): Signal[] {
    const p = ctx.params;
    const ret = (sym: string): number | null => {
      const i = barToday(ctx.data, sym, ctx.d);
      if (i < p.lookbackDays) return null;
      const b = ctx.data.bars.get(sym)!;
      return b.c[i] / b.c[i - p.lookbackDays] - 1;
    };
    const options = [p.equity, p.gold].map((s) => ({ s, r: ret(s) })).filter((x): x is { s: string; r: number } => x.r != null);
    if (!options.length) return [];
    options.sort((a, b) => b.r - a.r);
    const hurdle = (p.cashRatePct / 100) * (p.lookbackDays / 252);
    const best = options[0];
    if (best.r <= hurdle) return []; // hold cash
    return [{ symbol: best.s, action: "BUY", targetWeight: 0.99, reason: `best return ${(best.r * 100).toFixed(1)}% beats cash ${(hurdle * 100).toFixed(1)}%` }];
  },
};
