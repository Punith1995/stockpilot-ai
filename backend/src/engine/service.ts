/**
 * The engine as the app sees it: config, parameter edits, reference data (your CSV files),
 * price history, backtests and paper books. All state is in memory (free Render plan, no database).
 */
import type { Candle } from "../domain/candles.js";
import type { IndexLists } from "../signals/index-lists.js";
import type { EventOverrides } from "../signals/evaluate.js";
import { loadEngineConfig, type EngineConfig } from "./config.js";
import {
  buildUniverse, parseConstituentsHistory, parseFundamentals, parseResultsCalendar, readDataFile,
  type DataFileKind, type MembershipRow,
} from "./data/reference.js";
import { singleStockEvents } from "./single-stock.js";
import { HistoryStore, type HistorySource } from "./data/history.js";
import { buildDataset } from "./data/dataset.js";
import { dayToIso } from "./data/bars.js";
import { inOutSample, rangeFor, readiness, runRange, sensitivity, walkForward, type RunResult, type ScenarioRow, type SplitResult, type WalkForward } from "./backtest/run.js";
import type { Metrics } from "./backtest/metrics.js";
import { PaperExecutor, type BookRunReport } from "./paper/executor.js";
import type { Dataset } from "./types.js";
import { configParams, mergeParams, STRATEGIES, strategyById } from "./strategies/index.js";
import type { Params, StrategyDef } from "./strategy.js";
import type { FundamentalsTable, ResultsCalendar, Universe, UniverseId } from "./types.js";
import { AppError } from "../utils/errors.js";

export interface ReferenceStatus {
  kind: DataFileKind;
  source: "file" | "upload" | null;
  rows: number;
  errors: string[];
  note: string;
}

/** Strategy used by each overridden alert tab. */
export const TAB_STRATEGIES = { ema: "ema-trend-cross", macd: "macd-trend-pullback" } as const;

export interface BacktestRequest {
  strategies: string[];
  years?: number;
  from?: string; // YYYY-MM-DD
  to?: string;
  capital?: number;
  params?: Record<string, Record<string, unknown>>; // per strategy, for this run only
  analyses?: { split?: boolean; walkForward?: boolean; sensitivity?: boolean };
}

export interface BacktestResult {
  strategies: { id: string; name: string; params: Params }[];
  warnings: string[];
  run: RunResult;
  split: SplitResult | null;
  walkForward: WalkForward | null;
  sensitivity: ScenarioRow[] | null;
}

export interface CompareRow { id: string; name: string; blocked: string | null; warnings: string[]; metrics: Metrics | null; outOfSample: Metrics | null }

export interface Job<T> {
  id: string;
  kind: "backtest" | "compare" | "paper";
  status: "running" | "done" | "failed";
  progress: string;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  request: unknown;
  result: T | null;
}

const MAX_JOBS = 12;
const tick = () => new Promise<void>((r) => setImmediate(r));

export class Engine {
  readonly cfg: EngineConfig;
  readonly history: HistoryStore;
  readonly paper: PaperExecutor;
  private jobs: Job<unknown>[] = [];
  private jobSeq = 0;
  paperJob: Job<{ reports: BookRunReport[]; dataDay: string | null }> | null = null;
  private edits = new Map<string, Record<string, unknown>>();
  constituents: MembershipRow[] = [];
  fundamentals: FundamentalsTable | null = null;
  results: ResultsCalendar | null = null;
  private refStatus = new Map<DataFileKind, ReferenceStatus>();

  constructor(readonly lists: IndexLists, source: HistorySource | null = null, cfg?: EngineConfig, readFiles = true) {
    this.cfg = cfg ?? loadEngineConfig();
    this.history = new HistoryStore(source ?? { connected: false, fetchDaily: async () => [], fetchIndexDaily: async () => [] }, this.cfg.data.indexName);
    this.paper = new PaperExecutor(this.cfg, (id) => ({ def: this.strategy(id), params: this.params(id) }));
    for (const def of STRATEGIES) mergeParams(def, configParams(this.cfg, def)); // fail fast on a bad engine.json
    for (const kind of ["constituents", "fundamentals", "results"] as DataFileKind[]) {
      const text = readFiles ? readDataFile(kind) : null;
      if (text) this.setReference(kind, text, "file");
      else this.refStatus.set(kind, { kind, source: null, rows: 0, errors: [], note: missingNote(kind) });
    }
  }

  // ------------------------------------------------------------------ parameters

  strategy(id: string): StrategyDef {
    const def = strategyById(id);
    if (!def) throw new AppError(404, "UNKNOWN_STRATEGY", `No strategy called ${id}`);
    return def;
  }

  params(id: string, extra?: Record<string, unknown>): Params {
    const def = this.strategy(id);
    try {
      return mergeParams(def, configParams(this.cfg, def), this.edits.get(id), extra);
    } catch (e) {
      throw new AppError(400, "BAD_PARAMS", (e as Error).message);
    }
  }

  setParams(id: string, values: Record<string, unknown>): Params {
    const merged = { ...(this.edits.get(id) ?? {}), ...values };
    const def = this.strategy(id);
    try { mergeParams(def, merged); } catch (e) { throw new AppError(400, "BAD_PARAMS", (e as Error).message); }
    this.edits.set(id, merged);
    return this.params(id);
  }

  resetParams(id: string): Params {
    this.edits.delete(id);
    return this.params(id);
  }

  edited(id: string): boolean { return this.edits.has(id); }

  // ------------------------------------------------------------------ reference data

  setReference(kind: DataFileKind, text: string, source: "file" | "upload"): ReferenceStatus {
    let st: ReferenceStatus;
    if (kind === "constituents") {
      const r = parseConstituentsHistory(text);
      this.constituents = r.rows;
      const idx = [...new Set(r.rows.map((x) => x.index))].join(", ") || "none";
      st = { kind, source, rows: r.rows.length, errors: r.errors, note: `Dated membership for: ${idx}.` };
    } else if (kind === "fundamentals") {
      const r = parseFundamentals(text);
      this.fundamentals = r.table.rows.length ? r.table : null;
      st = {
        kind, source, rows: r.table.rows.length, errors: r.errors,
        note: r.table.pointInTime ? "Every row has a published date, so backtests can use it." : "Some rows have no published date: usable for today's picks, but backtests of Quality-Value are blocked (they would see the future).",
      };
    } else {
      const r = parseResultsCalendar(text);
      this.results = r.count ? r.calendar : null;
      st = { kind, source, rows: r.count, errors: r.errors, note: "Used for the results blackout (strategies 7 and 8) and post-earnings drift." };
    }
    this.refStatus.set(kind, st);
    return st;
  }

  referenceStatus(): ReferenceStatus[] { return [...this.refStatus.values()]; }

  /** Today's lists for every universe, with dated rows from your file where you supplied them. */
  universe(): Universe {
    return buildUniverse({
      nifty50: this.lists.membersOf("nifty50"),
      nifty200: this.lists.membersOf("nifty200"),
      nifty500: this.lists.membersOf("nifty500"),
      etfs: this.cfg.data.etfs,
    }, this.constituents);
  }

  // ------------------------------------------------------------------ alert tabs

  /**
   * Strategy 7 and 8 entries and exits for one stock, as overrides for the EMA and MACD tabs.
   * A stock outside the strategy's universe gets no events. If the universe list failed to download,
   * every scanned stock is checked instead (noted in `warning`).
   */
  alertOverrides(symbol: string, candles: Candle[], indexCandles: Candle[]): { overrides: EventOverrides; reasons: Record<string, Map<number, string>>; warning: string | null } {
    const overrides: EventOverrides = {};
    const reasons: Record<string, Map<number, string>> = {};
    let warning: string | null = indexCandles.length ? null : "NIFTY 50 candles could not be loaded, so the EMA and MACD tabs are empty.";
    const run = (id: string, buy: "tab1" | "tab2", sell: "sell1" | "sell2") => {
      const def = this.strategy(id);
      const p = this.params(id);
      const list = this.lists.membersOf(p.universe as "nifty50" | "nifty200" | "nifty500");
      if (!list.length) warning = `The ${p.universe} list is not loaded, so every scanned stock was checked.`;
      const inUniverse = list.length ? list.includes(symbol) : true;
      const ev = singleStockEvents(this.cfg, def, p, symbol, candles, indexCandles, { inUniverse, results: this.results, sector: this.lists.sectorOf(symbol) });
      overrides[buy] = ev.entry;
      overrides[sell] = ev.exit;
      reasons[buy] = ev.reasons;
      reasons[sell] = ev.reasons;
    };
    run(TAB_STRATEGIES.ema, "tab1", "sell1");
    run(TAB_STRATEGIES.macd, "tab2", "sell2");
    return { overrides, reasons, warning };
  }

  universeIsPointInTime(id: UniverseId): boolean { return this.universe().isPointInTime(id); }

  // ------------------------------------------------------------------ data

  /** Every symbol the strategies can trade: the three index lists, dated members from your file, and the ETFs. */
  allSymbols(): string[] {
    const s = new Set<string>([...this.lists.membersOf("nifty500"), ...this.lists.membersOf("nifty200"), ...this.lists.membersOf("nifty50"), ...this.cfg.data.etfs]);
    for (const r of this.constituents) s.add(r.symbol);
    return [...s];
  }

  loadHistory(years = this.cfg.data.historyYears) {
    const symbols = this.allSymbols();
    if (symbols.length <= this.cfg.data.etfs.length) throw new AppError(409, "LISTS_NOT_LOADED", "The NSE index lists are not loaded yet. Download them in Settings first.");
    try {
      return this.history.start(symbols, years);
    } catch (e) {
      throw new AppError(409, "NOT_CONNECTED", (e as Error).message);
    }
  }

  /** The Dataset from the loaded history. */
  dataset(): Dataset {
    if (!this.history.index || this.history.index.length < 50 || this.history.size === 0) {
      throw new AppError(409, "NO_HISTORY", "Load price history first (Strategies page → Load history). It needs a Kite login.");
    }
    const warnings: string[] = [];
    const gaps = this.history.status(this.cfg.data.suspectGapPct).suspectGapCount;
    if (gaps) warnings.push(`${gaps} one-day moves over ${this.cfg.data.suspectGapPct}% look like unadjusted splits or bonuses. Check them on the Strategies page.`);
    return buildDataset({
      bars: this.history.bars(), index: this.history.index, universe: this.universe(),
      sectors: this.lists.sectorMap(), etfs: this.cfg.data.etfs, fundamentals: this.fundamentals, results: this.results, warnings,
    });
  }

  dataStatus() {
    const h = this.history.status(this.cfg.data.suspectGapPct);
    return {
      ...h,
      firstDate: h.firstDay != null ? dayToIso(h.firstDay) : null,
      lastDate: h.lastDay != null ? dayToIso(h.lastDay) : null,
      suspectGaps: h.suspectGaps.slice(0, 50).map((g) => ({ ...g, date: dayToIso(g.day) })),
      reference: this.referenceStatus(),
      universes: (["nifty50", "nifty200", "nifty500"] as const).map((id) => ({ id, members: this.lists.membersOf(id).length, pointInTime: this.universe().isPointInTime(id) })),
      note: "Kept in memory: lost when the free Render server restarts or sleeps. Loading 10+ years for about 500 stocks takes several minutes.",
    };
  }

  // ------------------------------------------------------------------ jobs

  private newJob<T>(kind: Job<T>["kind"], request: unknown): Job<T> {
    const job: Job<T> = { id: `${kind}-${++this.jobSeq}`, kind, status: "running", progress: "starting", startedAt: new Date().toISOString(), finishedAt: null, error: null, request, result: null };
    this.jobs.push(job as Job<unknown>);
    if (this.jobs.length > MAX_JOBS) this.jobs.splice(0, this.jobs.length - MAX_JOBS);
    return job;
  }

  job(id: string): Job<unknown> {
    const j = this.jobs.find((x) => x.id === id);
    if (!j) throw new AppError(404, "UNKNOWN_JOB", "No such job (results are kept in memory and cleared on restart)");
    return j;
  }

  jobList() {
    return [...this.jobs].reverse().map(({ result: _r, ...j }) => j);
  }

  private finish<T>(job: Job<T>, fn: () => Promise<T>): void {
    void (async () => {
      try {
        await tick();
        job.result = await fn();
        job.status = "done";
      } catch (e) {
        job.status = "failed";
        job.error = e instanceof Error ? e.message : String(e);
      } finally {
        job.finishedAt = new Date().toISOString();
        job.progress = job.status;
      }
    })();
  }

  startBacktest(req: BacktestRequest): Job<BacktestResult> {
    if (!req.strategies.length) throw new AppError(400, "NO_STRATEGY", "Choose at least one strategy");
    const data = this.dataset(); // fails fast when history is missing
    const instances = req.strategies.map((id) => ({ def: this.strategy(id), params: this.params(id, req.params?.[id]) }));
    const warnings = [...data.warnings];
    for (const i of instances) {
      const r = readiness(i.def, i.params, data);
      if (r.blocked) throw new AppError(409, "DATA_MISSING", `${i.def.name}: ${r.blocked}`);
      warnings.push(...r.warnings.map((w) => `${i.def.name}: ${w}`));
    }
    if (instances.filter((i) => i.def.kind === "portfolio").length > 1) throw new AppError(400, "TWO_PORTFOLIOS", "Run portfolio strategies one at a time (they each manage the whole book).");
    const job = this.newJob<BacktestResult>("backtest", req);
    const capital = req.capital ?? this.cfg.capital;
    this.finish(job, async () => {
      const { fromD, toD } = rangeFor(data, req.years ?? this.cfg.backtest.years, req.from ? isoDay(req.from) : undefined, req.to ? isoDay(req.to) : undefined);
      if (toD - fromD < 60) throw new Error("The chosen period is too short after the warm-up (about 280 trading days are needed before the first trade).");
      job.progress = "running the backtest";
      const cache = new Map<string, unknown>();
      const run = runRange(this.cfg, data, instances, fromD, toD, capital, { journalLimit: 300 });
      const single = instances.length === 1 ? instances[0] : null;
      if (single) this.paper.recordBacktest(single.def.id, single.params, run.metrics.maxDrawdownPct, run.metrics.years);
      await tick();
      let split: SplitResult | null = null, wf: WalkForward | null = null, sens: ScenarioRow[] | null = null;
      if (req.analyses?.split !== false) { job.progress = "in-sample / out-of-sample"; split = await inOutSample(this.cfg, data, instances, fromD, toD, capital, this.cfg.backtest.oosFraction); }
      if (single && req.analyses?.sensitivity) {
        job.progress = "sensitivity report";
        sens = await sensitivity(this.cfg, data, single.def, (x) => this.params(single.def.id, { ...(req.params?.[single.def.id] ?? {}), ...x }), fromD, toD, capital, cache);
      }
      if (single && req.analyses?.walkForward) {
        job.progress = "walk-forward";
        const w = this.cfg.backtest.walkForward;
        wf = await walkForward(this.cfg, data, single.def, (x) => this.params(single.def.id, { ...(req.params?.[single.def.id] ?? {}), ...x }), fromD, toD, capital, w.trainYears, w.testYears, cache);
      }
      return { strategies: instances.map((i) => ({ id: i.def.id, name: i.def.name, params: i.params })), warnings: [...new Set(warnings)], run, split, walkForward: wf, sensitivity: sens };
    });
    return job;
  }

  /** Every strategy on its own, same period, after costs. Blocked strategies are listed with the reason. */
  startCompare(years?: number): Job<{ rows: CompareRow[]; from: string; to: string; warnings: string[] }> {
    const data = this.dataset();
    const job = this.newJob<{ rows: CompareRow[]; from: string; to: string; warnings: string[] }>("compare", { years });
    this.finish(job, async () => {
      const { fromD, toD } = rangeFor(data, years ?? this.cfg.backtest.years);
      const rows: CompareRow[] = [];
      for (const def of STRATEGIES) {
        job.progress = `running ${def.name}`;
        const params = this.params(def.id);
        const r = readiness(def, params, data);
        if (r.blocked) { rows.push({ id: def.id, name: def.name, blocked: r.blocked, warnings: r.warnings, metrics: null, outOfSample: null }); continue; }
        const run = runRange(this.cfg, data, [{ def, params }], fromD, toD, this.cfg.capital, { journalLimit: 0 });
        this.paper.recordBacktest(def.id, params, run.metrics.maxDrawdownPct, run.metrics.years);
        await tick();
        const split = await inOutSample(this.cfg, data, [{ def, params }], fromD, toD, this.cfg.capital, this.cfg.backtest.oosFraction);
        rows.push({ id: def.id, name: def.name, blocked: null, warnings: r.warnings, metrics: run.metrics, outOfSample: split.outOfSample });
        await tick();
      }
      return { rows, from: dayToIso(data.days[fromD]), to: dayToIso(data.days[toD]), warnings: data.warnings };
    });
    return job;
  }

  // ------------------------------------------------------------------ paper

  /** Tops up history for the paper books, then processes every day since the last run. */
  startPaperRun(): Job<{ reports: BookRunReport[]; dataDay: string | null }> {
    if (this.paperJob?.status === "running") return this.paperJob;
    if (!this.history.index && this.allSymbols().length <= this.cfg.data.etfs.length) throw new AppError(409, "LISTS_NOT_LOADED", "The NSE index lists are not loaded yet.");
    const job = this.newJob<{ reports: BookRunReport[]; dataDay: string | null }>("paper", {});
    this.paperJob = job;
    this.finish(job, async () => {
      job.progress = "loading the latest prices";
      // 1.6 years covers every strategy's indicators; history already loaded is only topped up.
      const load = await this.history.load(this.allSymbols(), 1.6);
      if (load.status === "failed") throw new Error(load.error ?? "Price download failed");
      job.progress = "processing the paper books";
      const data = this.dataset();
      const reports = this.paper.run(data, new Date().toISOString());
      return { reports, dataDay: dayToIso(data.days[data.days.length - 1]) };
    });
    return job;
  }
}

const isoDay = (iso: string) => {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new AppError(400, "BAD_DATE", `Bad date ${iso}`);
  return Math.floor(ms / 86_400_000);
};

function missingNote(kind: DataFileKind): string {
  if (kind === "constituents") return "Not supplied: backtests use today's index lists for every year (survivorship bias: results look better than they were).";
  if (kind === "fundamentals") return "Not supplied: Quality-Value cannot run.";
  return "Not supplied: no results blackout for strategies 7 and 8, and post-earnings drift cannot run.";
}
