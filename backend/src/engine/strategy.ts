/**
 * Strategy plugin interface. A strategy reads the Dataset up to day d and returns signals for the
 * next open. The same code runs in backtests, paper trading and the alert tabs.
 *
 * Two kinds:
 *  - portfolio: on rebalance days, target weights for the whole holding list (momentum, quality-value, dual momentum)
 *  - swing: per-stock entry and exit rules checked every day (all the others). These also produce the daily alerts.
 *
 * To add a strategy, see backend/README.md ("Adding a strategy").
 */
import type { Bars, Dataset, Position, Signal, StopSpec, TargetSpec, UniverseId } from "./types.js";
import { nextTradingDays, monthKey } from "./data/calendar.js";
import { isoToDay } from "./data/bars.js";

export type ParamValue = number | string | boolean;
export type Params = Record<string, ParamValue>;

export interface StrategyCtx<P extends Params = Params> {
  d: number; // calendar index of today (signals are made at this close)
  day: number;
  data: Dataset;
  params: P;
  prep: unknown; // whatever prepare() returned
  positions: Position[]; // this strategy's open positions
  bookSymbols: ReadonlySet<string>; // symbols held or pending anywhere in the book (no doubling up)
  holidays: string[];
}

export interface StrategyDef<P extends Params = Params> {
  id: string;
  name: string;
  summary: string;
  kind: "swing" | "portfolio";
  rebalance: "daily" | "monthly" | "quarterly";
  defaults: P;
  /** Allowed values for text parameters. */
  choices?: Partial<Record<keyof P & string, readonly string[]>>;
  /** Named parameter variants for the sensitivity report and walk-forward search. */
  scenarios: { name: string; params: Partial<P> }[];
  requires: { fundamentals?: "pointInTime"; results?: "required" | "optional" };
  universes(p: P): UniverseId[];
  usesRegimeFilter(p: P): boolean;
  cashYieldPct?(p: P): number;
  prepare(data: Dataset, p: P): unknown;
  isRebalanceDay(ctx: StrategyCtx<P>): boolean;
  generateSignals(ctx: StrategyCtx<P>): Signal[];
}

/** Today's bar index for a symbol, or -1 when it did not trade today. */
export function barToday(data: Dataset, symbol: string, d: number): number {
  const last = data.last.get(symbol);
  const b = data.bars.get(symbol);
  if (!last || !b) return -1;
  const i = last[d];
  return i >= 0 && b.day[i] === data.days[d] ? i : -1;
}

export function firstTradingDayOfMonth(data: Dataset, d: number): boolean {
  return d >= 1 && monthKey(data.days[d]) !== monthKey(data.days[d - 1]);
}

/** True on the first trading day on or after any of the "MM-DD" dates. */
export function crossesMonthDay(data: Dataset, d: number, monthDays: string[]): boolean {
  if (d < 1) return false;
  const day = data.days[d], prev = data.days[d - 1];
  const year = new Date(day * 86_400_000).getUTCFullYear();
  return monthDays.some((md) => {
    for (const y of [year - 1, year]) {
      const t = isoToDay(`${y}-${md}`);
      if (prev < t && t <= day) return true;
    }
    return false;
  });
}

/** True when results are due within the next `n` trading days (today excluded). */
export function resultsSoon(ctx: StrategyCtx, symbol: string, n: number): boolean {
  const cal = ctx.data.results;
  if (!cal || n <= 0) return false;
  const next = nextTradingDays(ctx.data.days, ctx.day, n, ctx.holidays);
  if (!next.length) return false;
  return cal.between(symbol, ctx.day + 1, next[next.length - 1]).length > 0;
}

// ------------------------------------------------------------------ swing helper

export interface EntryIntent {
  reason: string;
  stop?: StopSpec;
  target?: TargetSpec;
  maxHoldDays?: number;
  maxEntryPrice?: number;
  tag?: string;
  rank?: number; // higher first when several stocks fire on the same day
}

export interface SwingEnv<P extends Params> {
  ctx: StrategyCtx<P>;
  b: Bars;
  i: number; // today's bar index for this symbol
  symbol: string;
}

export interface SwingRules<P extends Params, S> {
  /** Indicators for one symbol. Must be causal: value i may use bars 0..i only. */
  prepareSymbol(b: Bars, p: P): S;
  /** Optional market-wide data (e.g. NIFTY 50 trend), computed once. */
  prepareMarket?(data: Dataset, p: P): unknown;
  entry(s: S, env: SwingEnv<P>, market: unknown): EntryIntent | null;
  exit(s: S, env: SwingEnv<P>, pos: Position, market: unknown): { reason: string; fraction?: number } | null;
  /** Optional trailing stop: a new stop level for an open position (it is only ever raised). */
  trail?(s: S, env: SwingEnv<P>, pos: Position, market: unknown): number | null;
  /** Symbols to check for entries today. */
  candidates(ctx: StrategyCtx<P>): Iterable<string>;
}

interface SwingPrep<S> { perSymbol: Map<string, S>; market: unknown }

/** Builds the generic parts of a swing strategy from its per-stock rules. */
export function swingStrategy<P extends Params, S>(
  base: Omit<StrategyDef<P>, "kind" | "rebalance" | "prepare" | "isRebalanceDay" | "generateSignals">,
  rules: SwingRules<P, S>,
): StrategyDef<P> & { rules: SwingRules<P, S> } {
  return {
    ...base,
    kind: "swing",
    rebalance: "daily",
    rules,
    prepare(data, p): SwingPrep<S> {
      const perSymbol = new Map<string, S>();
      for (const [sym, b] of data.bars) perSymbol.set(sym, rules.prepareSymbol(b, p));
      return { perSymbol, market: rules.prepareMarket?.(data, p) ?? null };
    },
    isRebalanceDay: () => true,
    generateSignals(ctx) {
      const prep = ctx.prep as SwingPrep<S>;
      const out: Signal[] = [];
      for (const pos of ctx.positions) {
        const i = barToday(ctx.data, pos.symbol, ctx.d);
        const s = prep.perSymbol.get(pos.symbol);
        if (i < 0 || !s) continue;
        const env = { ctx, b: ctx.data.bars.get(pos.symbol)!, i, symbol: pos.symbol };
        const ex = rules.exit(s, env, pos, prep.market);
        if (ex) { out.push({ symbol: pos.symbol, action: "SELL", reason: ex.reason, fraction: ex.fraction }); continue; }
        const level = rules.trail?.(s, env, pos, prep.market);
        if (level != null && Number.isFinite(level)) out.push({ symbol: pos.symbol, action: "STOP", reason: "trailing stop", stopLevel: level });
      }
      const entries: (Signal & { rank: number })[] = [];
      for (const sym of rules.candidates(ctx)) {
        if (ctx.bookSymbols.has(sym)) continue;
        const i = barToday(ctx.data, sym, ctx.d);
        const s = prep.perSymbol.get(sym);
        if (i < 0 || !s) continue;
        const e = rules.entry(s, { ctx, b: ctx.data.bars.get(sym)!, i, symbol: sym }, prep.market);
        if (e) entries.push({ symbol: sym, action: "BUY", reason: e.reason, stop: e.stop, target: e.target, maxHoldDays: e.maxHoldDays, maxEntryPrice: e.maxEntryPrice, tag: e.tag, rank: e.rank ?? 0 });
      }
      entries.sort((a, b) => b.rank - a.rank);
      return [...out, ...entries.map(({ rank: _r, ...sig }) => sig)];
    },
  };
}

/** Members of several universes on a day, merged. */
export function membersOf(ctx: StrategyCtx, ids: UniverseId[]): Set<string> {
  const s = new Set<string>();
  for (const id of ids) {
    if (id === "etfs") for (const e of ctx.data.etfs) s.add(e);
    else for (const m of ctx.data.universe.members(id, ctx.day)) s.add(m);
  }
  return s;
}
