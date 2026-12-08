/**
 * Paper trading. Nothing here places a real order.
 *
 * You press "Run today" after the market closes. For each paper book, every trading day since the
 * last run is processed with the same daily step as the backtester: orders from the previous close
 * fill at that day's open, stops and targets are checked against its range, and new signals are
 * made at its close (they fill at the next day's open, on the next run).
 * Missed days are caught up in order, so skipping a day does not lose fills.
 *
 * State is in memory (free plan). The app keeps a backup in your browser and can restore it, and
 * you can download or upload the state as a file.
 */
import { Book, newBookState, type BookState, type StrategyInstance } from "../book.js";
import type { EngineConfig } from "../config.js";
import { dayIndexOnOrAfter } from "../data/dataset.js";
import { readiness } from "../backtest/run.js";
import type { Params, StrategyDef } from "../strategy.js";
import type { Dataset } from "../types.js";

export interface PaperBookSpec { id: string; name: string; strategies: string[]; capital: number }

export interface PaperState {
  version: 1;
  books: Record<string, BookState>;
  lastRunAt: string | null;
  /** Backtest max drawdown per strategy, with the parameters it was measured with (kill switch reference). */
  backtestDd: Record<string, { maxDrawdownPct: number; paramsKey: string; years: number }>;
}

export interface BookRunReport { bookId: string; daysProcessed: number; skippedStrategies: { id: string; why: string }[]; newJournal: number }

export const emptyPaperState = (): PaperState => ({ version: 1, books: {}, lastRunAt: null, backtestDd: {} });

export const paramsKey = (p: Params): string => JSON.stringify(Object.keys(p).sort().map((k) => [k, p[k]]));

export class PaperExecutor {
  state: PaperState = emptyPaperState();

  constructor(private cfg: EngineConfig, private resolve: (id: string) => { def: StrategyDef; params: Params }) {}

  books(): PaperBookSpec[] { return this.cfg.paper.books; }

  /** Processes every book up to the last day in the data. */
  run(data: Dataset, nowIso: string): BookRunReport[] {
    const out: BookRunReport[] = [];
    const lastD = data.days.length - 1;
    for (const spec of this.books()) {
      const skipped: { id: string; why: string }[] = [];
      const instances: StrategyInstance[] = [];
      for (const id of spec.strategies) {
        let r: { def: StrategyDef; params: Params };
        try { r = this.resolve(id); } catch (e) { skipped.push({ id, why: (e as Error).message }); continue; }
        const ready = readiness(r.def, r.params, { ...data, fundamentals: data.fundamentals && { ...data.fundamentals, pointInTime: true } });
        if (ready.blocked) { skipped.push({ id, why: ready.blocked }); continue; }
        instances.push(r);
      }
      const state = this.state.books[spec.id] ?? newBookState(spec.id, spec.capital);
      this.state.books[spec.id] = state;
      if (!instances.length) { out.push({ bookId: spec.id, daysProcessed: 0, skippedStrategies: skipped, newJournal: 0 }); continue; }
      const ddRef: Record<string, number | null> = {};
      for (const i of instances) {
        const rec = this.state.backtestDd[i.def.id];
        ddRef[i.def.id] = rec && rec.paramsKey === paramsKey(i.params) ? rec.maxDrawdownPct : null;
      }
      const before = state.journal.length;
      const book = new Book(this.cfg, data, instances, state, { journalLimit: 1000, backtestMaxDd: ddRef, holidays: this.cfg.data.holidays });
      // A new book starts at the latest close: signals only, nothing to fill yet.
      const fromD = state.lastDay == null ? lastD : dayIndexOnOrAfter(data.days, state.lastDay + 1);
      let processed = 0;
      for (let d = Math.max(1, fromD); d <= lastD; d++) { book.step(d); processed++; }
      out.push({ bookId: spec.id, daysProcessed: processed, skippedStrategies: skipped, newJournal: Math.max(0, state.journal.length - before) });
    }
    this.state.lastRunAt = nowIso;
    return out;
  }

  recordBacktest(strategyId: string, params: Params, maxDrawdownPct: number, years: number): void {
    const prev = this.state.backtestDd[strategyId];
    // keep the longest measurement for the current settings
    if (prev && prev.paramsKey === paramsKey(params) && prev.years > years) return;
    this.state.backtestDd[strategyId] = { maxDrawdownPct, paramsKey: paramsKey(params), years };
  }

  resume(bookId: string, strategyId: string): boolean {
    const b = this.state.books[bookId];
    if (!b || !b.paused.includes(strategyId)) return false;
    b.paused = b.paused.filter((s) => s !== strategyId);
    const rec = b.strategyPnl[strategyId];
    if (rec) rec.peak = rec.peak - (rec.peak * rec.ddPct) / 100; // measure the next drawdown from here
    b.journal.push({ day: b.lastDay ?? 0, strategyId, symbol: null, kind: "INFO", text: "Resumed by you" });
    return true;
  }

  reset(): void { this.state = { ...emptyPaperState(), backtestDd: this.state.backtestDd }; }

  export(): PaperState { return this.state; }

  /** Replaces the state with a saved copy. Only structurally valid copies are accepted. */
  import(raw: unknown): void {
    if (!isPaperState(raw)) throw new Error("This is not a StockPilot paper-trading backup");
    this.state = raw;
  }
}

function isPaperState(x: unknown): x is PaperState {
  if (!x || typeof x !== "object") return false;
  const s = x as PaperState;
  if (s.version !== 1 || typeof s.books !== "object" || s.books == null) return false;
  return Object.values(s.books).every((b) =>
    b && typeof b.cash === "number" && Number.isFinite(b.cash) && Array.isArray(b.positions) && Array.isArray(b.pending)
    && Array.isArray(b.trades) && Array.isArray(b.equity) && Array.isArray(b.journal) && Array.isArray(b.paused)
    && b.positions.every((p) => typeof p.symbol === "string" && Number.isFinite(p.qty) && Number.isFinite(p.entryPrice)));
}
