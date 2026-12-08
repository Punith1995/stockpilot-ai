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

export interface OpenMark { strategyId: string; symbol: string; qty: number; entryPrice: number; entryDay: number; lastClose: number; unrealized: number }

export interface RunResult {
  fromDay: number;
  toDay: number;
  equity: EquityPoint[];
  trades: Trade[];
  open: OpenMark[];
  metrics: Metrics;
  journal: JournalEntry[];
  skipped: number;
}

const tick = () => new Promise<void>((r) => setImmediate(r));

export function runRange(
  cfg: EngineConfig, data: Dataset, instances: StrategyInstance[], fromD: number, toD: number, capital: number,
  opts: { preps?: Map<string, unknown>; journalLimit?: number } = {},
): RunResult {
  const state: BookState = newBookState("backtest", capital);
  const book = new Book(cfg, data, instances, state, { journalLimit: opts.journalLimit ?? 300, preps: opts.preps });
  book.run(fromD, toD);
  const open: OpenMark[] = state.positions.map((p) => {
    const b = data.bars.get(p.symbol)!;
    const i = data.last.get(p.symbol)![toD];
    const lastClose = i >= 0 ? b.c[i] : p.entryPrice;
    return { strategyId: p.strategyId, symbol: p.symbol, qty: p.qty, entryPrice: p.entryPrice, entryDay: p.entryDay, lastClose, unrealized: Math.round((lastClose - p.entryPrice) * p.qty) };
  });
  return {
    fromDay: data.days[fromD], toDay: data.days[toD],
    equity: state.equity, trades: state.trades, open,
    metrics: computeMetrics(state.equity, state.trades, state.totals, capital, cfg.backtest.riskFreePct),
    journal: state.journal,
    skipped: state.journal.filter((j) => j.kind === "SKIP").length,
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
  if (def.requires.fundamentals === "pointInTime") {
    if (!data.fundamentals) return { blocked: "Needs fundamentals.csv (ROE, debt/equity, cash flow, EPS). Kite does not provide fundamentals.", warnings };
    if (!data.fundamentals.pointInTime) return { blocked: "fundamentals.csv has rows without a published date, so a backtest would use figures before they were public.", warnings };
  }
  if (def.requires.results === "required" && !data.results) return { blocked: "Needs results_calendar.csv (results announcement dates).", warnings };
  if (def.requires.results === "optional" && !data.results) warnings.push("No results calendar: the 3-day pre-results blackout is not applied.");
  for (const u of def.universes(params)) {
    if (u === "etfs" || u === "custom") continue;
    if (!data.universe.isPointInTime(u as UniverseId)) warnings.push(`${u}: today's members are used for every year (survivorship bias: past results look better than they were). Supply index_constituents_history.csv to fix.`);
  }
  return { blocked: null, warnings };
}

// ------------------------------------------------------------------ analyses

export interface SplitResult { inSample: Metrics; outOfSample: Metrics; splitDay: number }

export async function inOutSample(cfg: EngineConfig, data: Dataset, inst: StrategyInstance[], fromD: number, toD: number, capital: number, oosFraction: number, preps?: Map<string, unknown>): Promise<SplitResult> {
  const split = fromD + Math.floor((toD - fromD) * (1 - oosFraction));
  const a = runRange(cfg, data, inst, fromD, split, capital, { preps, journalLimit: 0 });
  await tick();
  const b = runRange(cfg, data, inst, split + 1, toD, capital, { preps, journalLimit: 0 });
  return { inSample: a.metrics, outOfSample: b.metrics, splitDay: data.days[split] };
}

export interface ScenarioRow { name: string; params: Record<string, unknown>; metrics: Metrics }

/** One full-period run per named scenario (one parameter change each), plus the base case. */
export async function sensitivity(
  cfg: EngineConfig, data: Dataset, def: StrategyDef, merge: (extra: Record<string, unknown>) => Params,
  fromD: number, toD: number, capital: number, cache: Map<string, unknown>,
): Promise<ScenarioRow[]> {
  const rows: ScenarioRow[] = [];
  for (const sc of [{ name: "Current settings", params: {} }, ...def.scenarios]) {
    const p = merge(sc.params as Record<string, unknown>);
    const res = runRange(cfg, data, [{ def, params: p }], fromD, toD, capital, { preps: prepsFor(cache, data, def, p), journalLimit: 0 });
    rows.push({ name: sc.name, params: sc.params as Record<string, unknown>, metrics: res.metrics });
    await tick();
  }
  return rows;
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
      const m = runRange(cfg, data, [{ def, params: p }], tf, tt, capital, { preps: prepsFor(cache, data, def, p), journalLimit: 0 }).metrics;
      if (!best || (m.sharpe ?? -Infinity) > (best.sharpe ?? -Infinity)) best = { name: sc.name, params: p, sharpe: m.sharpe };
      await tick();
    }
    const test = runRange(cfg, data, [{ def, params: best!.params }], sf, st, capital, { preps: prepsFor(cache, data, def, best!.params), journalLimit: 0 });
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
  const head = ["strategy", "symbol", "entry_type", "entry_date", "entry_price", "exit_date", "exit_price", "qty", "gross_pnl", "costs", "net_pnl", "r_multiple", "days_held", "exit_reason"];
  const rows = trades.map((t) => [t.strategyId, t.symbol, t.tag, dayToIso(t.entryDay), t.entryPrice, dayToIso(t.exitDay), t.exitPrice, t.qty, t.grossPnl, t.costs, t.netPnl, t.rMultiple, t.daysHeld, t.exitReason].map(csvCell).join(","));
  return [head.join(","), ...rows].join("\n") + "\n";
}
