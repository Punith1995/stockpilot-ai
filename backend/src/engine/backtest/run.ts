/**
 * Backtests: one run, the in-sample / out-of-sample split, the parameter-sensitivity report and the
 * walk-forward test. Every run uses the same Book as paper trading.
 */
import { Book, newBookState, type BookState, type StrategyInstance } from "../book.js";
import type { EngineConfig } from "../config.js";
import { dayIndexOnOrAfter } from "../data/dataset.js";
import { dayToIso } from "../data/bars.js";
import type { Params, StrategyDef } from "../strategy.js";
import type { Dataset, EquityPoint, JournalEntry, Trade, UniverseId } from "../types.js";
import { computeMetrics, type Metrics } from "./metrics.js";

/** Bars of history a strategy needs before its first trade (12-month momentum + 1 month skip, 200-day averages). */
export const WARMUP_BARS = 280;

export interface OpenMark {
  positionId: string; strategyId: string; symbol: string; tag: string | null; qty: number; entryPrice: number; entryDay: number; lastClose: number; unrealized: number;
  stop: number | null; initialStop: number | null; target1: number | null; target2: number | null;
}

export interface PeriodReturn { period: string; returnPct: number; benchmarkPct: number | null }

export interface RunResult {
  fromDay: number;
  toDay: number;
  equity: EquityPoint[];
  trades: Trade[];
  open: OpenMark[];
  metrics: Metrics;
  journal: JournalEntry[];
  skipped: number;
  yearly: PeriodReturn[];
  monthly: PeriodReturn[];
}

/** NIFTY 50 bought and held over the same days (no costs), for comparison. */
export interface Benchmark { name: string; totalReturnPct: number; cagrPct: number | null; maxDrawdownPct: number }

export function benchmarkFor(cfg: EngineConfig, data: Dataset, fromD: number, toD: number): Benchmark | null {
  const a = data.indexLast[fromD], b = data.indexLast[toD];
  if (a < 0 || b <= a) return null;
  const c = data.index.c;
  let peak = c[a], dd = 0;
  for (let i = a; i <= b; i++) { peak = Math.max(peak, c[i]); dd = Math.max(dd, (peak - c[i]) / peak); }
  const years = (data.index.day[b] - data.index.day[a]) / 365.25;
  const tot = c[b] / c[a] - 1;
  return { name: cfg.data.indexName, totalReturnPct: r2(tot * 100), cagrPct: years > 0 ? r2(((1 + tot) ** (1 / years) - 1) * 100) : null, maxDrawdownPct: r2(dd * 100) };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Returns per calendar year and month from the equity curve, with NIFTY 50 over the same spans. */
export function periodReturns(data: Dataset, equity: EquityPoint[], startEquity: number, key: (iso: string) => string): PeriodReturn[] {
  const out: PeriodReturn[] = [];
  let prevEq = startEquity, prevIdx = NaN, cur: string | null = null, lastEq = startEquity, lastIdx = NaN, firstIdx = NaN;
  const idxOn = (day: number) => {
    let lo = 0, hi = data.index.length - 1, best = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (data.index.day[m] <= day) { best = m; lo = m + 1; } else hi = m - 1; }
    return best >= 0 ? data.index.c[best] : NaN;
  };
  const close = () => {
    if (cur == null) return;
    const base = Number.isFinite(prevIdx) ? prevIdx : firstIdx;
    out.push({ period: cur, returnPct: r2((lastEq / prevEq - 1) * 100), benchmarkPct: Number.isFinite(base) && Number.isFinite(lastIdx) ? r2((lastIdx / base - 1) * 100) : null });
    prevEq = lastEq; prevIdx = lastIdx;
  };
  for (const p of equity) {
    const k = key(dayToIso(p.day));
    if (k !== cur) { close(); cur = k; if (!Number.isFinite(firstIdx)) firstIdx = idxOn(p.day - 1); }
    lastEq = p.equity; lastIdx = idxOn(p.day);
  }
  close();
  return out;
}

const tick = () => new Promise<void>((r) => setImmediate(r));

type RangeOpts = { preps?: Map<string, unknown>; journalLimit?: number };

export function runRange(cfg: EngineConfig, data: Dataset, instances: StrategyInstance[], fromD: number, toD: number, capital: number, opts: RangeOpts = {}): RunResult {
  const state: BookState = newBookState("backtest", capital);
  const book = new Book(cfg, data, instances, state, { journalLimit: opts.journalLimit ?? 300, preps: opts.preps });
  book.run(fromD, toD);
  return rangeResult(cfg, data, state, fromD, toD, capital);
}

/** runRange for the server: pauses now and then so health checks and other requests are answered during a long test. */
export async function runRangeAsync(cfg: EngineConfig, data: Dataset, instances: StrategyInstance[], fromD: number, toD: number, capital: number, opts: RangeOpts = {}): Promise<RunResult> {
  const state: BookState = newBookState("backtest", capital);
  const book = new Book(cfg, data, instances, state, { journalLimit: opts.journalLimit ?? 300, preps: opts.preps });
  await book.runAsync(fromD, toD);
  return rangeResult(cfg, data, state, fromD, toD, capital);
}

function rangeResult(cfg: EngineConfig, data: Dataset, state: BookState, fromD: number, toD: number, capital: number): RunResult {
  const open: OpenMark[] = state.positions.map((p) => {
    const b = data.bars.get(p.symbol)!;
    const i = data.last.get(p.symbol)![toD];
    const lastClose = i >= 0 ? b.c[i] : p.entryPrice;
    const r2 = (x: number | null | undefined) => (x == null ? null : Math.round(x * 100) / 100);
    return {
      positionId: p.id, strategyId: p.strategyId, symbol: p.symbol, tag: p.tag, qty: p.qty, entryPrice: p.entryPrice, entryDay: p.entryDay, lastClose, unrealized: Math.round((lastClose - p.entryPrice) * p.qty),
      stop: r2(p.stop), initialStop: r2(p.initialStop), target1: r2(p.target?.price), target2: r2(p.target?.secondPrice),
    };
  });
  return {
    fromDay: data.days[fromD], toDay: data.days[toD],
    equity: state.equity, trades: state.trades, open,
    metrics: computeMetrics(state.equity, state.trades, state.totals, capital, cfg.backtest.riskFreePct),
    journal: state.journal,
    skipped: state.journal.filter((j) => j.kind === "SKIP").length,
    yearly: periodReturns(data, state.equity, capital, (iso) => iso.slice(0, 4)),
    monthly: periodReturns(data, state.equity, capital, (iso) => iso.slice(0, 7)),
  };
}

/** Calendar range for a backtest: the last `years`, never before the warm-up. */
export function rangeFor(data: Dataset, years: number, fromDay?: number, toDay?: number): { fromD: number; toD: number } {
  const last = data.days.length - 1;
  const toD = toDay != null ? Math.min(last, dayIndexOnOrAfter(data.days, toDay + 1) - 1) : last;
  const start = fromDay ?? data.days[toD] - Math.round(years * 365.25);
  const fromD = Math.max(WARMUP_BARS, dayIndexOnOrAfter(data.days, start));
  return { fromD, toD };
}

// ------------------------------------------------------------------ data checks

export interface Readiness { blocked: string | null; warnings: string[] }

export function readiness(def: StrategyDef, params: Params, data: Dataset): Readiness {
  const warnings: string[] = [];
  if (params.useFundamentals === true) {
    if (!data.fundamentals) warnings.push("Fundamentals are switched on but no fundamentals.csv is loaded, so the price-only version runs.");
    else if (!data.fundamentals.pointInTime) warnings.push("fundamentals.csv has rows without a published date. Using today's figures on past dates would be look-ahead, so the price-only version runs.");
  }
  for (const u of def.universes(params)) {
    if (u === "etfs" || u === "custom") continue;
    if (!data.universe.isPointInTime(u as UniverseId)) warnings.push("Today's index members are used for every past date (survivorship bias: stocks that dropped out of the indices are missing, so past results look better than they were). Add index_constituents_history.csv to fix this.");
  }
  return { blocked: null, warnings };
}

// ------------------------------------------------------------------ analyses

export interface SplitResult { inSample: Metrics; outOfSample: Metrics; splitDay: number }

export async function inOutSample(cfg: EngineConfig, data: Dataset, inst: StrategyInstance[], fromD: number, toD: number, capital: number, oosFraction: number, preps?: Map<string, unknown>): Promise<SplitResult> {
  const split = fromD + Math.floor((toD - fromD) * (1 - oosFraction));
  const a = await runRangeAsync(cfg, data, inst, fromD, split, capital, { preps, journalLimit: 0 });
  await tick();
  const b = await runRangeAsync(cfg, data, inst, split + 1, toD, capital, { preps, journalLimit: 0 });
  return { inSample: a.metrics, outOfSample: b.metrics, splitDay: data.days[split] };
}

export interface ScenarioRow { name: string; params: Record<string, unknown>; metrics: Metrics; outOfSample: Metrics | null }

/**
 * One full-period run per named scenario (one change each), plus the current settings. Each row also has
 * the last `oosFraction` of that run measured on its own (the out-of-sample part), which is the fairer
 * way to pick between them.
 */
export async function sensitivity(
  cfg: EngineConfig, data: Dataset, def: StrategyDef, merge: (extra: Record<string, unknown>) => Params,
  fromD: number, toD: number, capital: number, cache: Map<string, unknown>, oosFraction = cfg.backtest.oosFraction,
): Promise<ScenarioRow[]> {
  const rows: ScenarioRow[] = [];
  const splitDay = data.days[fromD + Math.floor((toD - fromD) * (1 - oosFraction))];
  for (const sc of [{ name: "Current settings", params: {} }, ...def.scenarios]) {
    const p = merge(sc.params as Record<string, unknown>);
    const res = await runRangeAsync(cfg, data, [{ def, params: p }], fromD, toD, capital, { preps: prepsFor(cache, data, def, p), journalLimit: 0 });
    rows.push({ name: sc.name, params: sc.params as Record<string, unknown>, metrics: res.metrics, outOfSample: tailMetrics(res, splitDay, cfg.backtest.riskFreePct) });
    await tick();
  }
  return rows;
}

/** Metrics of the part of a run from `fromDay` on (equity rebased to that day; trades closed in it). */
export function tailMetrics(res: RunResult, fromDay: number, riskFreePct: number): Metrics | null {
  const eq = res.equity.filter((p) => p.day >= fromDay);
  if (eq.length < 20) return null;
  const trades = res.trades.filter((t) => t.exitDay >= fromDay);
  const costs = trades.reduce((a, t) => a + t.costs, 0);
  return computeMetrics(eq, trades, { costs, slippage: 0, traded: trades.reduce((a, t) => a + t.entryPrice * t.qty * 2, 0) }, eq[0].equity, riskFreePct);
}

export interface Fold { trainFrom: string; trainTo: string; testFrom: string; testTo: string; chosen: string; trainSharpe: number | null; test: Metrics }
export interface WalkForward { folds: Fold[]; combined: Metrics | null; note: string }

/**
 * Walk-forward: in each fold, every scenario is run on the training years, the one with the best Sharpe
 * is kept, and only that one is run on the following test year. The test years are joined into one
 * out-of-sample equity curve.
 */
export async function walkForward(
  cfg: EngineConfig, data: Dataset, def: StrategyDef, merge: (extra: Record<string, unknown>) => Params,
  fromD: number, toD: number, capital: number, trainYears: number, testYears: number, cache: Map<string, unknown>,
): Promise<WalkForward> {
  const scenarios = [{ name: "Current settings", params: {} }, ...def.scenarios];
  const folds: Fold[] = [];
  const stitched: EquityPoint[] = [];
  const trades: Trade[] = [];
  const totals = { costs: 0, slippage: 0, traded: 0 };
  let level = capital;
  let start = data.days[fromD];
  const lastDay = data.days[toD];
  while (true) {
    const trainEnd = start + Math.round(trainYears * 365.25);
    const testEnd = Math.min(lastDay, trainEnd + Math.round(testYears * 365.25));
    if (testEnd - trainEnd < 120) break; // less than about 4 months left to test
    const tf = dayIndexOnOrAfter(data.days, start), tt = dayIndexOnOrAfter(data.days, trainEnd) - 1;
    const sf = tt + 1, st = dayIndexOnOrAfter(data.days, testEnd + 1) - 1;
    let best: { name: string; params: Params; sharpe: number | null } | null = null;
    for (const sc of scenarios) {
      const p = merge(sc.params as Record<string, unknown>);
      const m = (await runRangeAsync(cfg, data, [{ def, params: p }], tf, tt, capital, { preps: prepsFor(cache, data, def, p), journalLimit: 0 })).metrics;
      if (!best || (m.sharpe ?? -Infinity) > (best.sharpe ?? -Infinity)) best = { name: sc.name, params: p, sharpe: m.sharpe };
      await tick();
    }
    const test = await runRangeAsync(cfg, data, [{ def, params: best!.params }], sf, st, capital, { preps: prepsFor(cache, data, def, best!.params), journalLimit: 0 });
    for (const p of test.equity) stitched.push({ day: p.day, equity: (p.equity / capital) * level, invested: (p.invested / capital) * level });
    level = stitched.length ? stitched[stitched.length - 1].equity : level;
    trades.push(...test.trades);
    totals.costs += test.metrics.costs; totals.slippage += test.metrics.slippage;
    folds.push({ trainFrom: dayToIso(data.days[tf]), trainTo: dayToIso(data.days[tt]), testFrom: dayToIso(data.days[sf]), testTo: dayToIso(data.days[st]), chosen: best!.name, trainSharpe: best!.sharpe, test: test.metrics });
    start = start + Math.round(testYears * 365.25);
    await tick();
  }
  if (!folds.length) return { folds, combined: null, note: `Not enough history: needs at least ${trainYears} training years plus a test period after the warm-up.` };
  // Turnover in the joined curve is approximate: rupee amounts from each fold are scaled to the fold's start capital.
  const combined = computeMetrics(stitched, trades, { ...totals, traded: folds.reduce((a, f) => a + (f.test.turnoverPerYear ?? 0) * f.test.years * capital, 0) }, capital, cfg.backtest.riskFreePct);
  return { folds, combined, note: "Each test period uses the settings that did best (by Sharpe) in the years before it." };
}

function prepsFor(cache: Map<string, unknown>, data: Dataset, def: StrategyDef, p: Params): Map<string, unknown> {
  const key = `${def.id}:${JSON.stringify(p)}`;
  if (!cache.has(key)) cache.set(key, def.prepare(data, p));
  return new Map([[def.id, cache.get(key)]]);
}

// ------------------------------------------------------------------ CSV export

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function equityCsv(equity: EquityPoint[]): string {
  let peak = -Infinity;
  const lines = ["date,equity,invested,drawdown_pct"];
  for (const p of equity) {
    peak = Math.max(peak, p.equity);
    lines.push([dayToIso(p.day), p.equity.toFixed(2), p.invested.toFixed(2), (((peak - p.equity) / peak) * 100).toFixed(2)].join(","));
  }
  return lines.join("\n") + "\n";
}

export function tradesCsv(trades: Trade[]): string {
  const head = ["strategy", "symbol", "entry_type", "entry_date", "entry_price", "initial_stop", "target_1", "target_2", "exit_date", "exit_price", "qty", "remaining_qty", "gross_pnl", "costs", "net_pnl", "r_multiple", "days_held", "exit_reason"];
  const rows = trades.map((t) => [t.strategyId, t.symbol, t.tag, dayToIso(t.entryDay), t.entryPrice, t.initialStop, t.target1, t.target2, dayToIso(t.exitDay), t.exitPrice, t.qty, t.remainingQty, t.grossPnl, t.costs, t.netPnl, t.rMultiple, t.daysHeld, t.exitReason].map(csvCell).join(","));
  return [head.join(","), ...rows].join("\n") + "\n";
}
