/**
 * Strategy 1: Multi-factor momentum and relative strength (positional, about 1 to 6 months).
 *
 * Monthly, on the first trading day: every stock in the selected lists is checked against the trend
 * filters, then the eligible ones are ranked by a composite score. The top `portfolioSize` are held
 * at equal weight; a holding is kept while it stays eligible and inside the top `retainRank`.
 * Between rebalances a holding is sold when it closes below its 50-day SMA, its momentum turns
 * negative, or it closes below the trailing stop. All values use bars up to the signal day only.
 *
 * Composite score (0 to 100): a weighted average of percentile ranks among eligible stocks of
 *  - 6-month and 12-month return, each excluding the most recent month
 *  - relative strength against NIFTY 50 over 6 months
 *  - volatility-adjusted momentum (average of the two returns ÷ annualised volatility)
 *  - trend strength (close ÷ 200-day SMA)
 *  - optional fundamental quality score (only with point-in-time fundamentals)
 */
import { adx, rollingVol, rsi, sma } from "../indicators.js";
import { fundamentalScore } from "../analysis.js";
import { barToday, firstTradingDayOfMonth, type Evaluation, type StrategyCtx, type StrategyDef } from "../strategy.js";
import { percentileRanks } from "../indicators.js";
import type { Bars, Check, Dataset, Position, Signal } from "../types.js";
import { fmt, marketCtx, pct, relStrength, ret, tradedValueCr } from "./market.js";

export const MOMENTUM_DEFAULTS = {
  portfolioSize: 25,
  retainRank: 40,
  rebalanceBandPct: 20, // leave a holding alone when it is within 20% of its target size
  skipDays: 21, // the most recent month left out of the 6 and 12-month returns
  shortDays: 126,
  longDays: 252,
  volDays: 126,
  rsDays: 126,
  fastSma: 50, // the trend filters' averages: close above both, fast above slow, slow rising
  slowSma: 200,
  // "sma50AboveSma200": close above both SMAs and the fast above the slow; "priceAboveBoth": close above both;
  // "fastAboveSlow": only the fast SMA above the slow one (a close under either is allowed, so dips can be bought)
  trendRule: "sma50AboveSma200",
  ma200RisingDays: 20, // the slow SMA rising over this many days
  minTradedValueCr: 5, // average daily traded value over 20 days, ₹ crore
  w6: 25, w12: 25, wRs: 20, wVolAdj: 20, wTrend: 10, wQuality: 0,
  useFundamentals: false,
  minFundScore: 4, // of 7, when fundamentals are used
  exitBelowSma50: true,
  exitOnNegativeMomentum: true,
  trailingStopPct: 20, // close this far below the highest close since entry; 0 = off
  // improved-version filters, each switched on separately (all off in the original)
  rsiFilter: false, // RSI(14) between rsiMin and rsiMax
  rsiMin: 55,
  rsiMax: 75,
  adxFilter: false, // ADX(14) above adxMin
  adxMin: 20,
  sectorFilter: false, // the stock's sector stronger than NIFTY 50 over rsDays
  niftyTrendFilter: false, // NIFTY 50 closes above its 50-day SMA
};
export type MomentumParams = typeof MOMENTUM_DEFAULTS;
type MP = MomentumParams;

interface SymPrep { fast: Float64Array; slow: Float64Array; vol: Float64Array; tv: Float64Array; v20: Float64Array; v50: Float64Array; rsi14: Float64Array; adx14: Float64Array }
export interface MomPrep { per: Map<string, SymPrep>; tables: Map<number, MomentumTable> }

export interface MomentumRow {
  symbol: string; close: number;
  eligible: boolean; rank: number | null; score: number | null; checks: Check[];
  m1: number; m6: number; m12: number; m6x: number; m12x: number;
  rsNifty: number; rsSector: number; volAdj: number; trend: number;
  tradedValueCr: number; avgVol20: number; avgVol50: number; quality: number | null;
}
export interface MomentumTable { d: number; rows: MomentumRow[]; ranked: MomentumRow[]; fundamentalsUsed: boolean }

const need = (p: MP) => Math.max(p.skipDays + p.longDays, p.slowSma + p.ma200RisingDays);

/** "6 months", "1 month", "3 months" for a number of trading days (21 a month). */
const months = (days: number) => (days % 21 === 0 ? `${days / 21} month${days === 21 ? "" : "s"}` : `${days} days`);
/** What the skipped recent days are called in labels. */
const skipped = (days: number) => (days === 21 ? "last month" : days === 5 ? "last week" : `last ${days} days`);

function prepSymbol(b: Bars, p: MP): SymPrep {
  return { fast: sma(b.c, p.fastSma), slow: sma(b.c, p.slowSma), vol: rollingVol(b.c, p.volDays), tv: tradedValueCr(b, 20), v20: sma(b.v, 20), v50: sma(b.v, 50), rsi14: rsi(b.c, 14), adx14: adx(b.h, b.l, b.c, 14).adx };
}

/** The per-stock numbers momentumTable needs, for every stock in the dataset. */
export function momentumPrep(data: Dataset, p: MP): MomPrep {
  const per = new Map<string, SymPrep>();
  for (const [sym, b] of data.bars) per.set(sym, prepSymbol(b, p));
  return { per, tables: new Map() };
}

const fundamentalsUsable = (data: Dataset, p: MP) => p.useFundamentals && !!data.fundamentals?.pointInTime;

/** Momentum numbers, trend checks and composite rank for every selected stock on calendar day d. */
export function momentumTable(data: Dataset, d: number, p: MP, prep: MomPrep): MomentumTable {
  const hit = prep.tables.get(d);
  if (hit) return hit;
  const day = data.days[d];
  const mkt = marketCtx(data);
  const useFund = fundamentalsUsable(data, p);
  const rows: MomentumRow[] = [];
  for (const sym of data.universe.members("selected", day)) {
    const b = data.bars.get(sym);
    const s = prep.per.get(sym);
    const i = barToday(data, sym, d);
    if (!b || !s || i < 0) continue;
    const c = b.c[i];
    if (i < need(p)) {
      rows.push({ symbol: sym, close: c, eligible: false, rank: null, score: null, checks: [{ label: `${Math.ceil(need(p) / 21)} months of price history`, pass: false, kind: "setup" }], m1: NaN, m6: NaN, m12: NaN, m6x: NaN, m12x: NaN, rsNifty: NaN, rsSector: NaN, volAdj: NaN, trend: NaN, tradedValueCr: s.tv[i], avgVol20: s.v20[i], avgVol50: s.v50[i], quality: null });
      continue;
    }
    const m6x = b.c[i - p.skipDays] / b.c[i - p.skipDays - p.shortDays] - 1;
    const m12x = b.c[i - p.skipDays] / b.c[i - p.skipDays - p.longDays] - 1;
    const m6 = ret(b.c, i, p.rsDays);
    const rsNifty = relStrength(m6, mkt.indexRet(d, p.rsDays));
    const sector = data.sectors.get(sym);
    const rsSector = sector ? relStrength(m6, mkt.sectorRet(sector, d, p.rsDays)) : NaN;
    const annVol = s.vol[i] * Math.sqrt(252);
    const volAdj = annVol > 0 ? ((m6x + m12x) / 2) / annVol : NaN;
    const trend = c / s.slow[i] - 1;
    let quality: number | null = null;
    if (useFund) quality = fundamentalScore(data.fundamentals!.asOf(sym, day), c)?.score ?? null;
    const rsi14 = s.rsi14[i];
    const checks: Check[] = [
      ...(p.trendRule !== "fastAboveSlow" ? [
        { label: `Close above the ${p.fastSma}-day SMA (${fmt(s.fast[i])})`, pass: c > s.fast[i], kind: "setup" as const },
        { label: `Close above the ${p.slowSma}-day SMA (${fmt(s.slow[i])})`, pass: c > s.slow[i], kind: "setup" as const },
      ] : []),
      ...(p.trendRule === "sma50AboveSma200" || p.trendRule === "fastAboveSlow" ? [{ label: `${p.fastSma}-day SMA above the ${p.slowSma}-day SMA (${fmt(s.fast[i])} vs ${fmt(s.slow[i])})`, pass: s.fast[i] > s.slow[i], kind: "setup" as const }] : []),
      { label: `${p.slowSma}-day SMA rising over ${p.ma200RisingDays} days`, pass: s.slow[i] > s.slow[i - p.ma200RisingDays], kind: "setup" },
      { label: `Stronger than NIFTY 50 over ${months(p.rsDays)} (${pct(rsNifty)})`, pass: rsNifty > 0, kind: "setup" },
      { label: `Momentum positive (${months(p.shortDays).replace(/ months?$/, "")} and ${months(p.longDays)}, ${skipped(p.skipDays)} left out: ${pct(m6x)}, ${pct(m12x)})`, pass: (m6x + m12x) / 2 > 0, kind: "setup" },
      { label: `Traded value ₹${fmt(s.tv[i], 1)} cr a day (needs ₹${p.minTradedValueCr} cr)`, pass: s.tv[i] >= p.minTradedValueCr, kind: "setup" },
      ...(p.rsiFilter ? [{ label: `RSI(14) ${fmt(rsi14, 1)} between ${p.rsiMin} and ${p.rsiMax}`, pass: rsi14 >= p.rsiMin && rsi14 <= p.rsiMax, kind: "setup" as const }] : []),
      ...(p.adxFilter ? [{ label: `ADX(14) ${fmt(s.adx14[i], 1)} above ${p.adxMin}`, pass: s.adx14[i] > p.adxMin, kind: "setup" as const }] : []),
      ...(p.sectorFilter ? [{ label: `Sector ${sector ?? "unknown"} stronger than NIFTY 50 over ${months(p.rsDays)} (${pct(rsSector)})`, pass: rsSector > 0, kind: "setup" as const }] : []),
      ...(p.niftyTrendFilter ? [{ label: `NIFTY 50 above its 50-day SMA`, pass: mkt.indexAboveSma(d, 50), kind: "setup" as const }] : []),
      ...(useFund ? [{ label: `Fundamental score ${quality ?? "—"} of 7 (needs ${p.minFundScore})`, pass: quality != null && quality >= p.minFundScore, kind: "setup" as const }] : []),
    ];
    rows.push({
      symbol: sym, close: c, eligible: checks.every((x) => x.pass), rank: null, score: null, checks,
      m1: ret(b.c, i, 21), m6, m12: ret(b.c, i, 252), m6x, m12x, rsNifty, rsSector, volAdj, trend,
      tradedValueCr: s.tv[i], avgVol20: s.v20[i], avgVol50: s.v50[i], quality,
    });
  }
  const elig = rows.filter((r) => r.eligible);
  const parts: [number, (r: MomentumRow) => number][] = [
    [p.w6, (r) => r.m6x], [p.w12, (r) => r.m12x], [p.wRs, (r) => r.rsNifty], [p.wVolAdj, (r) => r.volAdj], [p.wTrend, (r) => r.trend],
    ...(useFund ? [[p.wQuality, (r: MomentumRow) => r.quality ?? NaN] as [number, (r: MomentumRow) => number]] : []),
  ];
  const totalW = parts.reduce((a, [w]) => a + Math.max(0, w), 0) || 1;
  const pcts = parts.map(([, f]) => percentileRanks(elig.map(f)));
  elig.forEach((r, k) => {
    let sc = 0;
    parts.forEach(([w], j) => { sc += Math.max(0, w) * (Number.isFinite(pcts[j][k]) ? pcts[j][k] : 0); });
    r.score = Math.round((sc / totalW) * 10) / 10;
  });
  elig.sort((a, b) => b.score! - a.score! || a.symbol.localeCompare(b.symbol));
  elig.forEach((r, k) => { r.rank = k + 1; });
  const table = { d, rows, ranked: elig, fundamentalsUsed: useFund };
  if (prep.tables.size > 400) prep.tables.clear();
  prep.tables.set(d, table);
  return table;
}

/** Highest close of a position since its entry, up to bar i. */
function highestCloseSince(b: Bars, pos: Position, i: number): number {
  let h = -Infinity;
  for (let j = i; j >= 0 && b.day[j] >= pos.entryDay; j--) h = Math.max(h, b.c[j]);
  return Number.isFinite(h) ? h : b.c[i];
}

/** Why a holding should be sold today (daily rules), or null to keep it. */
function dailyExitReason(ctx: StrategyCtx<MP>, pos: Position): { reason: string; checks: Check[] } | null {
  const p = ctx.params;
  const prep = ctx.prep as MomPrep;
  const b = ctx.data.bars.get(pos.symbol), s = prep.per.get(pos.symbol);
  const i = barToday(ctx.data, pos.symbol, ctx.d);
  if (!b || !s || i < 0) return null;
  const c = b.c[i];
  if (p.exitBelowSma50 && c < s.fast[i]) return { reason: `closed below the ${p.fastSma}-day SMA (${fmt(s.fast[i])})`, checks: [{ label: `Close ${fmt(c)} below the ${p.fastSma}-day SMA ${fmt(s.fast[i])}`, pass: false }] };
  if (p.exitOnNegativeMomentum && i >= need(p)) {
    const m6x = b.c[i - p.skipDays] / b.c[i - p.skipDays - p.shortDays] - 1, m12x = b.c[i - p.skipDays] / b.c[i - p.skipDays - p.longDays] - 1;
    if ((m6x + m12x) / 2 < 0) return { reason: `momentum turned negative (${months(p.shortDays).replace(/ months?$/, "")} and ${months(p.longDays)}: ${pct(m6x)}, ${pct(m12x)})`, checks: [{ label: "Momentum positive", pass: false }] };
  }
  if (p.trailingStopPct > 0) {
    const hc = highestCloseSince(b, pos, i);
    const stop = hc * (1 - p.trailingStopPct / 100);
    if (c < stop) return { reason: `trailing stop: closed ${p.trailingStopPct}% below the highest close since entry (${fmt(hc)})`, checks: [{ label: `Close above the trailing stop ${fmt(stop)}`, pass: false }] };
  }
  return null;
}

export const multiFactorMomentum: StrategyDef<MP> = {
  id: "multi-factor-momentum",
  name: "Multi-factor momentum",
  summary: "Monthly: stocks above their 50 and 200-day SMAs (50 above 200, 200 rising), stronger than NIFTY 50, with positive momentum and enough liquidity, ranked by a composite of 6 and 12-month momentum (last month left out), relative strength, volatility-adjusted momentum and trend strength. Hold the top 25 at equal weight; keep a holding while it stays in the top 40. Sell a holding that closes below its 50-day SMA, turns to negative momentum or falls 20% from its highest close.",
  kind: "portfolio",
  rebalance: "monthly",
  defaults: MOMENTUM_DEFAULTS,
  choices: { trendRule: ["sma50AboveSma200", "priceAboveBoth", "fastAboveSlow"] },
  scenarios: [
    { name: "Top 15, keep until 25", params: { portfolioSize: 15, retainRank: 25 } },
    { name: "Top 35, keep until 55", params: { portfolioSize: 35, retainRank: 55 } },
    { name: "Keep until rank 30", params: { retainRank: 30 } },
    { name: "No skipped month", params: { skipDays: 0 } },
    { name: "Trailing stop 15%", params: { trailingStopPct: 15 } },
    { name: "No trailing stop", params: { trailingStopPct: 0 } },
  ],
  requires: {},
  universes: () => ["selected"],
  usesRegimeFilter: () => true,
  prepare: (data, p): MomPrep => momentumPrep(data, p),
  isRebalanceDay: (ctx) => firstTradingDayOfMonth(ctx.data, ctx.d),
  generateSignals(ctx: StrategyCtx<MP>): Signal[] {
    const p = ctx.params;
    const table = momentumTable(ctx.data, ctx.d, p, ctx.prep as MomPrep);
    const byRow = new Map(table.rows.map((r) => [r.symbol, r]));
    const out: Signal[] = [];
    const keep: string[] = [];
    for (const pos of ctx.positions) {
      const row = byRow.get(pos.symbol);
      const daily = dailyExitReason(ctx, pos);
      let reason: string | null = daily?.reason ?? null;
      if (!reason && (!row || !row.eligible)) reason = `no longer eligible: ${row?.checks.find((c) => !c.pass)?.label.toLowerCase() ?? "no price today"}`;
      if (!reason && row!.rank! > p.retainRank) reason = `rank ${row!.rank} is outside the top ${p.retainRank}`;
      if (reason) out.push({ symbol: pos.symbol, action: "SELL", reason, checks: daily?.checks ?? row?.checks });
      else keep.push(pos.symbol);
    }
    keep.sort((a, b) => byRow.get(a)!.rank! - byRow.get(b)!.rank!);
    const chosen = [...keep];
    for (const r of table.ranked) {
      if (chosen.length >= p.portfolioSize) break;
      if (!chosen.includes(r.symbol)) chosen.push(r.symbol);
    }
    const w = chosen.length ? 1 / chosen.length : 0;
    for (const sym of chosen) {
      const r = byRow.get(sym)!;
      out.push({
        symbol: sym, action: "BUY", targetWeight: w, score: r.score ?? undefined, checks: r.checks,
        reason: `rank ${r.rank} of ${table.ranked.length}, score ${fmt(r.score!, 1)} (6m ${pct(r.m6x)}, 12m ${pct(r.m12x)}, vs NIFTY ${pct(r.rsNifty)})`,
      });
    }
    return out;
  },
  dailyExits(ctx) {
    const out: Signal[] = [];
    for (const pos of ctx.positions) {
      const x = dailyExitReason(ctx, pos);
      if (x) out.push({ symbol: pos.symbol, action: "SELL", reason: x.reason, checks: x.checks });
    }
    return out;
  },
  explain(ctx, symbol): Evaluation | null {
    const p = ctx.params;
    const table = momentumTable(ctx.data, ctx.d, p, ctx.prep as MomPrep);
    const row = table.rows.find((r) => r.symbol === symbol);
    if (!row) return null;
    const s = (ctx.prep as MomPrep).per.get(symbol)!;
    const i = barToday(ctx.data, symbol, ctx.d);
    const checks: Check[] = [...row.checks];
    if (row.eligible) checks.push({ label: `Rank ${row.rank} of ${table.ranked.length} (the top ${p.portfolioSize} are held)`, pass: row.rank! <= p.portfolioSize, kind: "trigger" });
    if (!row.eligible) return { checks, entry: null, watch: null, score: undefined };
    const stopRef = Math.max(s.fast[i], p.trailingStopPct > 0 ? row.close * (1 - p.trailingStopPct / 100) : -Infinity);
    if (row.rank! <= p.portfolioSize) {
      return {
        checks, watch: null, score: row.score ?? undefined,
        entry: { reason: `rank ${row.rank} of ${table.ranked.length}, score ${fmt(row.score!, 1)}`, stop: { level: stopRef }, rank: row.score ?? 0, checks },
      };
    }
    return { checks, entry: null, score: row.score ?? undefined, watch: row.rank! <= p.retainRank ? `rank ${row.rank}: kept if already held, but only the top ${p.portfolioSize} are bought` : null };
  },
};

/** A named version of the strategy: the same code with its own defaults (the original never changes). */
const momentumVariant = (id: string, name: string, summary: string, over: Partial<MP>): StrategyDef<MP> => ({
  ...multiFactorMomentum, id, name, summary, defaults: { ...MOMENTUM_DEFAULTS, ...over },
});

export const multiFactorMomentumOriginal = momentumVariant("mfm-original", "Multi-factor momentum – Original", multiFactorMomentum.summary, {});
export const multiFactorMomentumImproved = momentumVariant(
  "mfm-improved",
  "Multi-factor momentum – Improved",
  "The original ranking and exits, with four extra eligibility filters, each switchable: RSI(14) between 55 and 75, ADX(14) above 20, the sector stronger than NIFTY 50 over 6 months, and NIFTY 50 above its 50-day SMA.",
  { rsiFilter: true, adxFilter: true, sectorFilter: true, niftyTrendFilter: true },
);
