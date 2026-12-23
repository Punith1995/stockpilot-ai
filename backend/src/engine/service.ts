/**
 * The engine as the app sees it: config, parameter edits, your CSV files, price history, the daily
 * scan, backtests, the strategy ranking and chart data. Alerts and backtests only: no orders.
 * All state is in memory (free Render plan, no database).
 */
import type { IndexLists, Group } from "../signals/index-lists.js";
import { AppError } from "../utils/errors.js";
import { checkSettings, deepMerge, loadEngineConfig, parseEngineConfig, settingsPatchSchema, STRATEGY_IDS, type EngineConfig, type SettingsPatch, type StrategyId } from "./config.js";
import {
  buildUniverse, parseConstituentsHistory, parseFundamentals, readDataFile,
  type DataFileKind, type MembershipRow,
} from "./data/reference.js";
import { parsePriceCsv, priceCsvBlocks } from "./data/price-csv.js";
import { HistoryStore, type HistorySource } from "./data/history.js";
import { buildDataset } from "./data/dataset.js";
import { barsFromCandles, barsToCandles, dayToIso, istDay } from "./data/bars.js";
import { marketOpen } from "./market-hours.js";
import { Watchlist } from "./watchlist.js";
import { withTodayCandle } from "./live.js";
import type { LiveFull } from "../data/kite-historical.js";
import { benchmarkFor, inOutSample, rangeFor, readiness, runRangeAsync, sensitivity, walkForward, type Benchmark, type RunResult, type ScenarioRow, type SplitResult, type WalkForward } from "./backtest/run.js";
import { configParams, mergeParams, STRATEGIES, strategyById } from "./strategies/index.js";
import { rankStrategies, type CompareRow, type RankRow } from "./leaderboard.js";
import { explainStock, runScan, type ScanInput, type ScanResult } from "./scan.js";
import { momentumTable, type MomentumRow } from "./strategies/momentum.js";
import { EMA_CROSS_STRATEGIES, emaCrossDowns } from "./strategies/momentum-swing.js";
import { completeWeeks } from "./strategies/weekly.js";
import { fundamentalsFor, longTermMetrics, technicalSnapshot } from "./analysis.js";
import { adx, atr, ema, macd, rsi, sma } from "./indicators.js";
import type { Params, StrategyDef } from "./strategy.js";
import type { Bars, Dataset, FundamentalsTable, Universe, UniverseId } from "./types.js";

export interface ReferenceStatus { kind: DataFileKind; source: "file" | "upload" | null; rows: number; errors: string[]; note: string }

export interface BacktestRequest {
  strategies: string[];
  years?: number;
  from?: string; // YYYY-MM-DD
  to?: string;
  capital?: number;
  universes?: Group[]; // stock lists for this run (default: the lists switched on in Settings)
  symbols?: string[]; // or only these stocks
  params?: Record<string, Record<string, unknown>>; // per strategy, for this run only
  analyses?: { split?: boolean; walkForward?: boolean; sensitivity?: boolean };
}

export interface BacktestResult {
  strategies: { id: string; name: string; params: Params; capitalShare: number }[];
  universes: Group[];
  symbols: string[];
  capital: number;
  warnings: string[];
  run: RunResult;
  benchmark: Benchmark | null;
  split: SplitResult | null;
  walkForward: WalkForward | null;
  sensitivity: ScenarioRow[] | null;
  dataFrom: string; dataTo: string; // the history actually available
}

export interface CompareResult { rows: RankRow[]; from: string; to: string; years: number; warnings: string[]; finishedAt: string; benchmark: Benchmark | null }

export interface Job<T> {
  id: string;
  kind: "backtest" | "compare";
  status: "running" | "done" | "failed";
  progress: string;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  request: unknown;
  result: T | null;
}

export interface ScanJob { id: string; status: "running" | "done" | "failed"; progress: string; groups: Group[]; startedAt: string; finishedAt: string | null; error: string | null }

const MAX_JOBS = 12;
const tick = () => new Promise<void>((r) => setImmediate(r));
const GROUPS: Group[] = ["large", "mid", "small"];

export class Engine {
  private base: EngineConfig;
  private overrides: SettingsPatch = {};
  private current: EngineConfig;
  readonly history: HistoryStore;
  private edits = new Map<string, Record<string, unknown>>();
  constituents: MembershipRow[] = [];
  fundamentals: FundamentalsTable | null = null;
  private refStatus = new Map<DataFileKind, ReferenceStatus>();
  private jobs: Job<unknown>[] = [];
  private jobSeq = 0;
  scanJob: ScanJob | null = null;
  scan: (ScanResult & { finishedAt: string; groups: Group[]; liveAsOf: string | null }) | null = null;
  readonly watchlist = new Watchlist();
  private scanData: Dataset | null = null;
  compare: CompareResult | null = null;

  constructor(readonly lists: IndexLists, private source: HistorySource | null = null, cfg?: EngineConfig, readFiles = true) {
    this.base = cfg ?? loadEngineConfig();
    this.current = this.base;
    this.history = new HistoryStore(source ?? { connected: false, fetchDaily: async () => [], fetchIndexDaily: async () => [] }, this.base.data.indexName);
    for (const def of STRATEGIES) mergeParams(def, configParams(this.base, def)); // fail fast on a bad engine.json
    for (const kind of ["constituents", "fundamentals"] as DataFileKind[]) {
      const text = readFiles ? readDataFile(kind) : null;
      if (text) this.setReference(kind, text, "file");
      else this.refStatus.set(kind, { kind, source: null, rows: 0, errors: [], note: missingNote(kind) });
    }
  }

  /** The config in force: engine.json with the changes made on the Settings page. */
  get cfg(): EngineConfig { return this.current; }

  // ------------------------------------------------------------------ settings

  /** The settings the app can change (the same shape PUT /engine/settings and the export file use). */
  settings() {
    const c = this.current;
    const { riskPerTradePct, maxPositionPct, maxSectorPct, maxOpenPositions, regimeFilter } = c.risk;
    const { brokeragePct, brokerageMaxPerOrder, sttPct, exchangePct, sebiPerCrore, ipftPerCrore, stampBuyPct, gstPct, dpPerSell, slippageBps } = c.costs;
    return {
      capital: c.capital,
      risk: { riskPerTradePct, maxPositionPct, maxSectorPct, maxOpenPositions, regimeFilter },
      costs: { brokeragePct, brokerageMaxPerOrder, sttPct, exchangePct, sebiPerCrore, ipftPerCrore, stampBuyPct, gstPct, dpPerSell, slippageBps },
      universes: c.universes, strategyControl: c.strategyControl,
      backtest: { riskFreePct: c.backtest.riskFreePct },
    };
  }
  settingsEdited(): boolean { return Object.keys(this.overrides).length > 0 || this.edits.size > 0; }

  /** Applies a partial change from the Settings page. Kept in memory until the server restarts. */
  applySettings(patch: unknown): EngineConfig {
    const parsed = settingsPatchSchema.safeParse(patch);
    if (!parsed.success) throw new AppError(400, "BAD_SETTINGS", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    const overrides = deepMerge(this.overrides, parsed.data);
    const next = parseEngineConfig(deepMerge(this.base, overrides));
    const problem = checkSettings(next);
    if (problem) throw new AppError(400, "BAD_SETTINGS", problem);
    this.overrides = overrides;
    this.current = next;
    return next;
  }

  resetSettings(): void { this.overrides = {}; this.current = this.base; this.edits.clear(); }

  /** Everything you changed in the app, as one file you can download and import later. */
  exportConfig() {
    return {
      app: "StockPilot AI", version: 2, exportedAt: new Date().toISOString(),
      settings: this.settings(),
      strategyParams: Object.fromEntries(STRATEGIES.map((d) => [d.id, this.params(d.id)])),
    };
  }

  importConfig(file: unknown): void {
    if (!file || typeof file !== "object") throw new AppError(400, "BAD_FILE", "Not a StockPilot settings file");
    const f = file as { settings?: unknown; strategyParams?: Record<string, Record<string, unknown>> };
    const prevOverrides = this.overrides, prevCurrent = this.current, prevEdits = new Map(this.edits);
    try {
      if (f.settings) { this.overrides = {}; this.current = this.base; this.applySettings(withoutRetiredStrategies(f.settings)); }
      for (const [id, p] of Object.entries(f.strategyParams ?? {})) {
        if (!strategyById(id)) continue; // a strategy from an older version of the app
        this.setParams(id, p);
      }
    } catch (e) {
      this.overrides = prevOverrides; this.current = prevCurrent; this.edits = prevEdits;
      throw e;
    }
  }

  enabledGroups(): Group[] { return GROUPS.filter((g) => this.current.universes[g]); }
  enabledStrategies(): StrategyDef[] { return STRATEGIES.filter((d) => this.current.strategyControl[d.id as StrategyId]?.enabled !== false); }
  capitalShare(id: string): number { return (this.current.strategyControl[id as StrategyId]?.capitalPct ?? 100) / 100; }

  // ------------------------------------------------------------------ parameters

  strategy(id: string): StrategyDef {
    const def = strategyById(id);
    if (!def) throw new AppError(404, "UNKNOWN_STRATEGY", `No strategy called ${id}`);
    return def;
  }

  params(id: string, extra?: Record<string, unknown>): Params {
    const def = this.strategy(id);
    try { return mergeParams(def, configParams(this.current, def), this.edits.get(id), extra); }
    catch (e) { throw new AppError(400, "BAD_PARAMS", (e as Error).message); }
  }

  setParams(id: string, values: Record<string, unknown>): Params {
    const def = this.strategy(id);
    const merged = { ...(this.edits.get(id) ?? {}), ...values };
    for (const k of Object.keys(merged)) if (merged[k] === def.defaults[k]) delete merged[k]; // a default is not an edit
    try { mergeParams(def, merged); } catch (e) { throw new AppError(400, "BAD_PARAMS", (e as Error).message); }
    if (Object.keys(merged).length) this.edits.set(id, merged); else this.edits.delete(id);
    return this.params(id);
  }

  resetParams(id: string): Params { this.edits.delete(id); return this.params(id); }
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
      st = { kind, source, rows: r.table.rows.length, errors: r.errors, note: r.table.pointInTime ? "Every row has a published date, so momentum can use it in backtests without look-ahead (switch it on in the momentum settings)." : "Some rows have no published date: shown on stock pages, but never used for signals or backtests (that would be look-ahead)." };
    } else {
      throw new AppError(400, "UNKNOWN_FILE", "Only constituents and fundamentals files are used.");
    }
    this.refStatus.set(kind, st);
    return st;
  }

  referenceStatus(): ReferenceStatus[] { return [...this.refStatus.values()]; }

  universe(groups: Group[] = this.enabledGroups()): Universe {
    return buildUniverse({
      large: this.lists.symbolsFor(["large"]).map((x) => x.symbol), mid: this.lists.symbolsFor(["mid"]).map((x) => x.symbol),
      small: this.lists.symbolsFor(["small"]).map((x) => x.symbol),
      nifty50: this.lists.membersOf("nifty50"), nifty200: this.lists.membersOf("nifty200"), nifty500: this.lists.membersOf("nifty500"),
    }, this.constituents, groups);
  }

  /** A universe of just these stocks (for a backtest of chosen stocks). */
  universeOf(symbols: string[]): Universe { return buildUniverse({ selected: symbols, custom: symbols }); }

  // ------------------------------------------------------------------ data

  /** Every symbol the strategies can trade in these lists, including dated members from your file. */
  allSymbols(groups: Group[] = this.enabledGroups()): string[] {
    const s = new Set<string>(this.lists.symbolsFor(groups).map((x) => x.symbol));
    for (const r of this.constituents) if ((groups as string[]).includes(r.index)) s.add(r.symbol);
    return [...s];
  }

  private requireLists(): void {
    if (this.lists.symbolsFor(GROUPS).length === 0) throw new AppError(409, "LISTS_NOT_LOADED", "The NSE stock lists are not loaded yet. Download them in Settings.");
  }

  /** The loaded daily prices as CSV chunks (see price-csv.ts). Throws if nothing is loaded. */
  priceExport(only?: string[]): Generator<string> {
    if (!this.history.size && !this.history.index) throw new AppError(409, "NO_HISTORY", "Load or upload price history first.");
    return priceCsvBlocks(this.history.bars(), this.history.index, this.current.data.indexName, only?.length ? new Set(only) : undefined);
  }

  /**
   * Adds the prices in an uploaded CSV to the loaded history, replacing the same stock's days that the file has.
   * Kept until the server restarts, like the other uploads. Does not run a scan: scan again to use the new prices.
   */
  importPrices(text: string) {
    const r = parsePriceCsv(text, this.current.data.indexName);
    if (!r.rows) throw new AppError(400, "BAD_FILE", r.errors[0] ?? "No price rows found.");
    for (const [sym, b] of r.stocks) this.history.put(sym, b);
    if (r.index) this.history.setIndex(r.index);
    this.history.updatedAt = new Date().toISOString();
    return { stocks: r.stocks.size, rows: r.rows, skipped: r.skipped, errors: r.errors, index: Boolean(r.index), status: this.dataStatus() };
  }

  loadHistory(years = this.current.data.historyYears) {
    this.requireLists();
    try { return this.history.start(this.allSymbols(GROUPS), years); }
    catch (e) { throw new AppError(409, "NOT_CONNECTED", (e as Error).message); }
  }

  /** Prices in memory as a Dataset. With `symbols`, the strategies trade only those stocks. */
  dataset(groups: Group[] = this.enabledGroups(), symbols?: string[], live?: { today: number; quotes: Record<string, LiveFull> }): Dataset {
    if (!this.history.index || this.history.index.length < 50 || this.history.size === 0) {
      throw new AppError(409, "NO_HISTORY", "No price history yet. Run a scan on the Signals page, or load history on the Backtest page (needs a Kite login).");
    }
    const warnings: string[] = [];
    const gaps = this.history.status(this.current.data.suspectGapPct).suspectGapCount;
    if (gaps) warnings.push(`${gaps} one-day moves over ${this.current.data.suspectGapPct}% look like splits or bonuses Kite has not adjusted. Check them in Settings.`);
    // Live candles go into a copy: the saved history keeps only closed days.
    const bars = new Map(this.history.bars());
    let index = this.history.index;
    if (live) {
      for (const [sym, q] of Object.entries(live.quotes)) {
        if (sym === this.current.data.indexName) { index = withTodayCandle(index ?? undefined, sym, live.today, q) ?? index; continue; }
        if (!bars.has(sym)) continue;
        const b = withTodayCandle(bars.get(sym), sym, live.today, q);
        if (b) bars.set(sym, b);
      }
    }
    return buildDataset({
      bars, index: index!, universe: symbols?.length ? this.universeOf(symbols) : this.universe(groups),
      sectors: this.lists.sectorMap(), etfs: this.current.data.etfs, fundamentals: this.fundamentals, results: null, warnings,
      liveDay: live ? live.today : null,
    });
  }

  dataStatus() {
    const h = this.history.status(this.current.data.suspectGapPct);
    return {
      ...h,
      firstDate: h.firstDay != null ? dayToIso(h.firstDay) : null,
      lastDate: h.lastDay != null ? dayToIso(h.lastDay) : null,
      years: h.firstDay != null && h.lastDay != null ? Math.round(((h.lastDay - h.firstDay) / 365.25) * 10) / 10 : 0,
      suspectGaps: h.suspectGaps.slice(0, 50).map((g) => ({ ...g, date: dayToIso(g.day) })),
      reference: this.referenceStatus(),
      universes: GROUPS.map((id) => ({ id, members: this.lists.symbolsFor([id]).length, pointInTime: this.universe().isPointInTime(id) })),
      note: "Kept in memory: lost when the free Render server restarts or sleeps. A scan keeps about 2.3 years; backtests need more (load 11 years). Nothing is invented: a stock's backtest starts where its Kite history starts.",
    };
  }

  // ------------------------------------------------------------------ daily scan

  private scanInputs(): ScanInput[] {
    return this.enabledStrategies().map((def) => ({ def, params: this.params(def.id), capitalShare: this.capitalShare(def.id) }));
  }

  startScan(liveFetch?: (symbols: string[]) => Promise<Record<string, LiveFull>>): ScanJob {
    if (this.scanJob?.status === "running") return this.scanJob;
    this.requireLists();
    if (!this.source?.connected) throw new AppError(409, "NOT_CONNECTED", "Log in to Kite first (Settings).");
    const groups = this.enabledGroups();
    const job: ScanJob = { id: `scan-${++this.jobSeq}`, status: "running", progress: "loading prices", groups, startedAt: new Date().toISOString(), finishedAt: null, error: null };
    this.scanJob = job;
    void (async () => {
      try {
        while (this.history.job?.status === "running") await new Promise((r) => setTimeout(r, 500));
        const load = this.history.start(this.allSymbols(groups), this.current.scan.historyYears);
        while (load.status === "running") {
          job.progress = `loading prices ${load.done} / ${load.total}`;
          await new Promise((r) => setTimeout(r, 500));
        }
        if (load.status === "failed") throw new Error(load.error ?? "Price download failed");
        let live: { today: number; quotes: Record<string, LiveFull> } | undefined;
        if (liveFetch && marketOpen()) {
          job.progress = "fetching live prices";
          live = { today: istDay(Date.now()), quotes: await liveFetch([...this.allSymbols(groups), this.current.data.indexName]) };
        }
        job.progress = "checking the strategies";
        await tick();
        const data = this.dataset(groups, undefined, live);
        const rows = this.lists.symbolsFor(groups).map((x) => x.symbol);
        const res = await runScan(this.current, data, this.scanInputs(), rows, (text) => { job.progress = text; });
        this.scan = { ...res, finishedAt: new Date().toISOString(), groups, liveAsOf: live ? new Date().toISOString() : null };
        this.scanData = data;
        job.status = "done";
        if (load.failed.length) job.error = `${load.failed.length} stocks could not be loaded: ${load.failed.slice(0, 10).join(", ")}${load.failed.length > 10 ? "…" : ""}`;
      } catch (e) {
        job.status = "failed";
        job.error = e instanceof Error ? e.message : String(e);
      } finally {
        job.finishedAt = new Date().toISOString();
        job.progress = job.status;
      }
    })();
    return job;
  }

  /** The momentum row for one stock from the last scan (all numbers, also when it is not eligible). */
  momentumRow(symbol: string): (MomentumRow & { total: number }) | null {
    if (!this.scan || !this.scanData) return null;
    const def = this.strategy("mfm-improved");
    const params = this.params(def.id);
    const prep = this.scan.preps.get(def.id) ?? def.prepare(this.scanData, params);
    if (!this.scan.preps.has(def.id)) this.scan.preps.set(def.id, prep);
    const t = momentumTable(this.scanData, this.scanData.days.length - 1, params as never, prep as never);
    const r = t.rows.find((x) => x.symbol === symbol);
    return r ? { ...r, total: t.ranked.length } : null;
  }

  // ------------------------------------------------------------------ backtests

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

  jobList() { return [...this.jobs].reverse().map(({ result: _r, ...j }) => j); }

  private finish<T>(job: Job<T>, fn: () => Promise<T>): void {
    void (async () => {
      try { await tick(); job.result = await fn(); job.status = "done"; }
      catch (e) { job.status = "failed"; job.error = e instanceof Error ? e.message : String(e); }
      finally { job.finishedAt = new Date().toISOString(); job.progress = job.status; }
    })();
  }

  startBacktest(req: BacktestRequest): Job<BacktestResult> {
    if (!req.strategies.length) throw new AppError(400, "NO_STRATEGY", "Choose at least one strategy");
    const symbols = [...new Set((req.symbols ?? []).map((x) => x.toUpperCase()))];
    const groups = req.universes?.length ? req.universes : this.enabledGroups();
    const together = req.strategies.length > 1;
    const instances = req.strategies.map((id) => ({ def: this.strategy(id), params: this.params(id, req.params?.[id]), capitalShare: together ? this.capitalShare(id) : 1 }));
    if (together && instances.reduce((a, i) => a + i.capitalShare, 0) > 1.0001) throw new AppError(400, "CAPITAL_SPLIT", "The capital split of these strategies adds up to more than 100% (Settings).");
    if (symbols.length && !this.source?.connected && symbols.some((x) => !this.history.bars().has(x))) throw new AppError(409, "NOT_CONNECTED", "Log in to Kite to load these stocks' prices.");
    const check = (data: Dataset) => {
      const warnings = [...data.warnings];
      for (const i of instances) {
        const r = readiness(i.def, i.params, data);
        if (r.blocked) throw new AppError(409, "DATA_MISSING", `${i.def.name}: ${r.blocked}`);
        warnings.push(...r.warnings.map((w) => `${i.def.name}: ${w}`));
      }
      if (together) warnings.push(`Strategies run together in one account: ${instances.map((i) => `${i.def.name} ${Math.round(i.capitalShare * 100)}%`).join(", ")} of capital, sharing the ${this.current.risk.maxOpenPositions}-position limit and the sector cap.`);
      if (symbols.length) warnings.push(`Only ${symbols.join(", ")}${instances.some((i) => i.def.kind === "portfolio") ? ". Momentum ranks stocks against each other, so with only these stocks its ranking is narrow" : ""}.`);
      return warnings;
    };
    // list mode fails fast when there is no history; stock mode loads what it needs first
    let data: Dataset | null = symbols.length ? null : this.dataset(groups);
    let warnings = data ? check(data) : [];
    const job = this.newJob<BacktestResult>("backtest", req);
    const capital = req.capital ?? this.current.capital;
    const cfg = this.current;
    this.finish(job, async () => {
      if (symbols.length) {
        const years = req.years ?? cfg.backtest.years;
        const from = req.from ? isoDay(req.from) : istDay(Date.now()) - Math.ceil(years * 365.25);
        await this.ensureHistory(symbols, istDay(Date.now()) - from + 420, (done) => { job.progress = `loading prices ${done} / ${symbols.length}`; });
        data = this.dataset(groups, symbols);
        warnings = check(data);
      }
      const d = data!;
      const { fromD, toD } = rangeFor(d, req.years ?? cfg.backtest.years, req.from ? isoDay(req.from) : undefined, req.to ? isoDay(req.to) : undefined);
      if (toD - fromD < 60) throw new Error("The period is too short after the warm-up: load more history (about 280 trading days are needed before the first trade).");
      job.progress = "running the backtest";
      const cache = new Map<string, unknown>();
      // indicators worked out once and shared by the full run and the in-sample / out-of-sample runs
      const preps = new Map<string, unknown>(instances.map((i) => [i.def.id, i.def.prepare(d, i.params)]));
      await tick();
      const run = await runRangeAsync(cfg, d, instances, fromD, toD, capital, { journalLimit: 300, preps });
      const single = instances.length === 1 ? instances[0] : null;
      await tick();
      let split: SplitResult | null = null, wf: WalkForward | null = null, sens: ScenarioRow[] | null = null;
      if (req.analyses?.split !== false) { job.progress = "in-sample and out-of-sample"; split = await inOutSample(cfg, d, instances, fromD, toD, capital, cfg.backtest.oosFraction, preps); }
      const merge = (x: Record<string, unknown>) => this.params(single!.def.id, { ...(req.params?.[single!.def.id] ?? {}), ...x });
      if (single && req.analyses?.sensitivity) { job.progress = "comparing settings"; sens = await sensitivity(cfg, d, single.def, merge, fromD, toD, capital, cache, cfg.backtest.oosFraction); }
      if (single && req.analyses?.walkForward) {
        job.progress = "walk-forward";
        const w = cfg.backtest.walkForward;
        wf = await walkForward(cfg, d, single.def, merge, fromD, toD, capital, w.trainYears, w.testYears, cache);
      }
      return {
        strategies: instances.map((i) => ({ id: i.def.id, name: i.def.name, params: i.params, capitalShare: i.capitalShare })), universes: groups, symbols, capital,
        warnings: [...new Set(warnings)], run, benchmark: benchmarkFor(cfg, d, fromD, toD), split, walkForward: wf, sensitivity: sens,
        dataFrom: dayToIso(d.days[0]), dataTo: dayToIso(d.days[d.days.length - 1]),
      };
    });
    return job;
  }

  /** Makes sure these stocks (and NIFTY 50) have `days` of daily history in memory, fetching from Kite what is missing. */
  private async ensureHistory(symbols: string[], days: number, progress: (done: number) => void): Promise<void> {
    const since = istDay(Date.now()) - days + 30;
    const idx = this.history.index;
    if (!idx || idx.length === 0 || idx.day[0] > since) {
      if (!this.source?.connected) throw new AppError(409, "NOT_CONNECTED", "Log in to Kite to load prices.");
      this.history.setIndex(barsFromCandles(this.current.data.indexName, await this.source.fetchIndexDaily(this.current.data.indexName, days)));
    }
    let done = 0;
    for (const sym of symbols) {
      const have = this.history.bars().get(sym);
      const stale = !have || have.length === 0 || have.day[0] > since || istDay(Date.now()) - have.day[have.length - 1] > 4;
      if (stale) {
        if (!this.source?.connected) throw new AppError(409, "NOT_CONNECTED", "Log in to Kite to load prices.");
        const candles = await this.source.fetchDaily(sym, days);
        if (!candles.length) throw new AppError(404, "NO_DATA", `Kite returned no daily prices for ${sym}.`);
        this.history.put(sym, barsFromCandles(sym, candles));
      }
      progress(++done);
    }
  }

  /** Symbol search for the search boxes: exact symbol first, then symbol and company-name matches. */
  async searchSymbols(q: string, limit = 12): Promise<{ symbol: string; name: string | null; group: Group | null; sector: string | null; inLists: boolean }[]> {
    const term = q.trim().toUpperCase().replace(/^NSE:/, "");
    if (!term) return [];
    const pool = new Map<string, string | null>();
    for (const x of this.lists.symbolsFor(GROUPS)) pool.set(x.symbol, this.lists.nameOf(x.symbol));
    for (const x of (await this.source?.symbols?.()) ?? []) if (!pool.has(x.symbol)) pool.set(x.symbol, x.name || null);
    const compact = term.replace(/[^A-Z0-9&]/g, "");
    const scored: { symbol: string; name: string | null; score: number }[] = [];
    for (const [symbol, name] of pool) {
      const n = (name ?? "").toUpperCase();
      let score = -1;
      if (symbol === term || symbol === compact) score = 0;
      else if (symbol.startsWith(compact)) score = 1;
      else if (n.startsWith(term)) score = 2;
      else if (n.split(/\s+/).some((w) => w.startsWith(term))) score = 3;
      else if (symbol.includes(compact) || n.includes(term)) score = 4;
      if (score < 0) continue;
      const inLists = this.lists.groupOf(symbol) != null;
      scored.push({ symbol, name, score: score * 2 + (inLists ? 0 : 1) });
    }
    scored.sort((a, b) => a.score - b.score || a.symbol.length - b.symbol.length || a.symbol.localeCompare(b.symbol));
    return scored.slice(0, limit).map((x) => ({ symbol: x.symbol, name: x.name, group: this.lists.groupOf(x.symbol), sector: this.lists.sectorOf(x.symbol), inLists: this.lists.groupOf(x.symbol) != null }));
  }

  /** Each enabled strategy on its own, same period, lists and capital, after costs; then the ranking. */
  startCompare(years?: number): Job<CompareResult> {
    const data = this.dataset();
    const cfg = this.current;
    const job = this.newJob<CompareResult>("compare", { years });
    this.finish(job, async () => {
      const { fromD, toD } = rangeFor(data, years ?? cfg.backtest.years);
      const rows: CompareRow[] = [];
      for (const def of STRATEGIES) {
        job.progress = `testing ${def.name}`;
        const params = this.params(def.id);
        const r = readiness(def, params, data);
        if (r.blocked) { rows.push({ id: def.id, name: def.name, kind: def.kind, blocked: r.blocked, warnings: r.warnings, metrics: null, outOfSample: null }); continue; }
        const preps = new Map<string, unknown>([[def.id, def.prepare(data, params)]]);
        await tick();
        const run = await runRangeAsync(cfg, data, [{ def, params }], fromD, toD, cfg.capital, { journalLimit: 0, preps });
        await tick();
        const split = await inOutSample(cfg, data, [{ def, params }], fromD, toD, cfg.capital, cfg.backtest.oosFraction, preps);
        rows.push({ id: def.id, name: def.name, kind: def.kind, blocked: null, warnings: r.warnings, metrics: run.metrics, outOfSample: split.outOfSample });
        await tick();
      }
      const result: CompareResult = {
        rows: rankStrategies(rows, cfg.ranking), from: dayToIso(data.days[fromD]), to: dayToIso(data.days[toD]),
        years: Math.round(((data.days[toD] - data.days[fromD]) / 365.25) * 10) / 10, warnings: [...new Set([...data.warnings, ...rows.flatMap((x) => x.warnings)])], finishedAt: new Date().toISOString(),
        benchmark: benchmarkFor(cfg, data, fromD, toD),
      };
      this.compare = result;
      return result;
    });
    return job;
  }

  // ------------------------------------------------------------------ charts and stock reports

  /** Daily bars for a symbol: from the store, or fetched from Kite and kept. */
  async barsFor(symbol: string): Promise<Bars> {
    const have = this.history.bars().get(symbol);
    const fresh = have && have.length > 250 && istDay(Date.now()) - have.day[have.length - 1] <= 4;
    if (!fresh) {
      if (!this.source?.connected) {
        if (have) return have;
        throw new AppError(409, "NOT_CONNECTED", "Log in to Kite to load this chart.");
      }
      const days = Math.ceil(this.current.scan.historyYears * 365.25);
      this.history.put(symbol, barsFromCandles(symbol, await this.source.fetchDaily(symbol, days)));
      if (!this.history.index || this.history.index.length < 250) this.history.setIndex(barsFromCandles(this.current.data.indexName, await this.source.fetchIndexDaily(this.current.data.indexName, days)));
    }
    const b = this.history.bars().get(symbol);
    if (!b || b.length === 0) throw new AppError(404, "NO_DATA", `No daily data for ${symbol}`);
    return b;
  }

  /**
   * Chart data: daily (last 300 candles) or weekly (complete weeks), indicators, the strategies' buy and
   * sell markers from the last scan, and the entry, stop and target lines of the stock's latest signal or position.
   */
  async chart(symbol: string, tf: "1D" | "1W" = "1D") {
    const daily = await this.barsFor(symbol);
    let b: Bars = daily;
    if (tf === "1W") {
      const w = completeWeeks(daily);
      b = { symbol, length: w.length, day: Int32Array.from(w.map((x) => x.day)), o: Float64Array.from(w.map((x) => x.o)), h: Float64Array.from(w.map((x) => x.h)), l: Float64Array.from(w.map((x) => x.l)), c: Float64Array.from(w.map((x) => x.c)), v: Float64Array.from(w.map((x) => x.v)) };
    }
    const n = b.length, from = Math.max(0, n - 300);
    const slice = <T extends ArrayLike<number>>(a: T) => Array.from(a).slice(from).map((v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null));
    const m = macd(b.c), dx = adx(b.h, b.l, b.c, 14);
    const firstDay = b.day[from];
    const scanned = this.scan?.markers.get(symbol) ?? [];
    // weekly candles are dated by their last day; a marker goes on the week that contains it
    const weekOf = (day: number) => { for (let k = from; k < n; k++) if (b.day[k] >= day && (k === from || b.day[k - 1] < day)) return b.day[k]; return null; };
    const scannedMarks = scanned.filter((x) => x.day >= firstDay).map((x) => {
      const day = tf === "1W" ? weekOf(x.day) : x.day;
      return day == null ? null : { time: dayMs(day), day: dayToIso(x.day), strategyId: x.strategyId, action: x.action, reason: x.reason };
    }).filter((x): x is NonNullable<typeof x> => x != null);
    // every bearish EMA cross is a SELL signal, held or not (the same rule as the SELL alerts)
    const crossMarks = tf === "1D" ? EMA_CROSS_STRATEGIES.flatMap((x) => emaCrossDowns(b, x.fast, x.slow).filter((i) => i >= from).map((i) => ({ time: dayMs(b.day[i]), day: dayToIso(b.day[i]), strategyId: x.id, action: "SELL" as const, reason: `${x.fast} EMA crossed below the ${x.slow} EMA` }))) : [];
    const markers = [...scannedMarks, ...crossMarks].sort((a, c) => a.time - c.time);
    const levels = (this.scan?.positions ?? []).filter((p) => p.symbol === symbol).map((p) => ({ strategyId: p.strategyId, kind: "position" as const, entry: p.entry, stop: p.stop, target1: p.target1, target2: p.target2 }));
    for (const sg of this.scan?.signals ?? []) {
      if (sg.symbol !== symbol || sg.type !== "BUY" || !sg.fresh || !sg.levels || levels.some((l) => l.strategyId === sg.strategyId)) continue;
      levels.push({ strategyId: sg.strategyId, kind: "position", entry: sg.levels.entry, stop: sg.levels.stop, target1: sg.levels.target1, target2: sg.levels.target2 });
    }
    return {
      symbol, name: this.lists.nameOf(symbol), group: this.lists.groupOf(symbol), sector: this.lists.sectorOf(symbol), timeframe: tf,
      candles: barsToCandles(b).slice(from),
      ema9: slice(ema(b.c, 9)), ema20: slice(ema(b.c, 20)), ema21: slice(ema(b.c, 21)), ema50: slice(ema(b.c, 50)),
      sma9: slice(sma(b.c, 9)), sma21: slice(sma(b.c, 21)), sma20: slice(sma(b.c, 20)), sma50: slice(sma(b.c, 50)), sma150: slice(sma(b.c, 150)), sma200: slice(sma(b.c, 200)),
      rsi14: slice(rsi(b.c, 14)), macd: slice(m.line), macdSignal: slice(m.signal), macdHist: slice(m.hist),
      adx14: slice(dx.adx), atr14: slice(atr(b.h, b.l, b.c, 14)),
      markers, markerSource: this.scan ? "scan" : "none", scannedAt: this.scan?.finishedAt ?? null,
      levels, names: Object.fromEntries(STRATEGIES.map((x) => [x.id, x.name])),
    };
  }

  /**
   * One stock in a finished backtest: its daily candles around the trades (indicators worked out on the whole
   * history first), and every trade the backtest made in it, grouped by position: one buy, then each sell
   * (partial exits included), plus a position still open at the end.
   */
  backtestChart(jobId: string, symbol: string) {
    const job = this.job(jobId);
    if (job.kind !== "backtest" || !job.result) throw new AppError(409, "NOT_READY", "This backtest has no result yet");
    const result = job.result as BacktestResult;
    const trades = result.run.trades.filter((t) => t.symbol === symbol);
    const open = result.run.open.filter((o) => o.symbol === symbol);
    if (!trades.length && !open.length) throw new AppError(404, "NO_TRADES", `This backtest made no trades in ${symbol}.`);
    const b = this.history.bars().get(symbol);
    if (!b || !b.length) throw new AppError(409, "NO_HISTORY", `The prices behind this backtest are no longer loaded (the server restarted). Run the backtest again to see ${symbol} on the chart.`);
    const indexAt = (day: number) => { let lo = 0, hi = b.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (b.day[m] < day) lo = m + 1; else hi = m; } return lo; };
    const firstDay = Math.min(...trades.map((t) => t.entryDay), ...open.map((o) => o.entryDay));
    const lastDay = Math.max(...trades.map((t) => t.exitDay), ...open.map(() => result.run.toDay));
    const from = Math.max(0, indexAt(firstDay) - 80);
    const to = Math.min(b.length - 1, indexAt(lastDay) + 30);
    const slice = <T extends ArrayLike<number>>(a: T) => Array.from(a).slice(from, to + 1).map((v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null));
    const names = Object.fromEntries(STRATEGIES.map((x) => [x.id, x.name]));
    const emaTraded = new Set([...trades.map((t) => t.strategyId), ...open.map((o) => o.strategyId)]);
    const sellCrosses = EMA_CROSS_STRATEGIES.filter((x) => emaTraded.has(x.id)).flatMap((x) => emaCrossDowns(b, x.fast, x.slow).filter((i) => i >= from && i <= to).map((i) => ({ time: dayMs(b.day[i]), date: dayToIso(b.day[i]), strategyId: x.id, reason: `${x.fast} EMA crossed below the ${x.slow} EMA` })));
    const byId = new Map<string, typeof trades>();
    for (const t of trades) byId.set(t.positionId, [...(byId.get(t.positionId) ?? []), t]);
    const positions = [...byId.entries()].map(([positionId, list]) => {
      const t0 = list[0];
      const net = list.reduce((s, t) => s + t.netPnl, 0);
      const qty = list.reduce((s, t) => s + t.qty, 0);
      const last = list[list.length - 1];
      return {
        positionId, strategyId: t0.strategyId, strategyName: names[t0.strategyId] ?? t0.strategyId, tag: t0.tag, open: last.remainingQty > 0,
        entryDate: dayToIso(t0.entryDay), entryPrice: t0.entryPrice, qty, initialStop: t0.initialStop, target1: t0.target1, target2: t0.target2,
        exits: list.map((t) => ({ date: dayToIso(t.exitDay), price: t.exitPrice, qty: t.qty, reason: t.exitReason, netPnl: Math.round(t.netPnl) })),
        netPnl: Math.round(net), returnPct: Math.round((net / (t0.entryPrice * qty)) * 10000) / 100, daysHeld: last.daysHeld,
      };
    });
    for (const o of open) {
      if (positions.some((p) => p.positionId === o.positionId)) continue; // partly sold: already listed, marked open
      positions.push({
        positionId: o.positionId, strategyId: o.strategyId, strategyName: names[o.strategyId] ?? o.strategyId, tag: o.tag, open: true,
        entryDate: dayToIso(o.entryDay), entryPrice: o.entryPrice, qty: o.qty, initialStop: o.initialStop, target1: o.target1, target2: o.target2,
        exits: [], netPnl: o.unrealized, returnPct: Math.round(((o.lastClose - o.entryPrice) / o.entryPrice) * 10000) / 100, daysHeld: 0,
      });
    }
    positions.sort((x, y) => x.entryDate.localeCompare(y.entryDate));
    return {
      symbol, name: this.lists.nameOf(symbol), sector: this.lists.sectorOf(symbol), from: result.run.fromDay != null ? dayToIso(result.run.fromDay) : null, to: dayToIso(result.run.toDay),
      note: firstDay < b.day[0] ? `Prices before ${dayToIso(b.day[0])} are no longer loaded, so older trades are not on the chart. Run the backtest again to see them.` : null,
      candles: barsToCandles(b).slice(from, to + 1),
      ema9: slice(ema(b.c, 9)), ema20: slice(ema(b.c, 20)), ema21: slice(ema(b.c, 21)), ema50: slice(ema(b.c, 50)),
      sma9: slice(sma(b.c, 9)), sma21: slice(sma(b.c, 21)), sma50: slice(sma(b.c, 50)), sma200: slice(sma(b.c, 200)),
      positions, sellCrosses,
    };
  }

  /** One stock: trend, relative strength, momentum, each strategy's checks today, its signals and positions. */
  async stock(symbol: string) {
    const b = await this.barsFor(symbol);
    const close = b.c[b.length - 1];
    const row = this.scan?.stocks.find((x) => x.symbol === symbol) ?? null;
    let strategies: { strategyId: string; status: string; checks: { label: string; pass: boolean; kind?: string }[]; watch: string | null; entry: string | null }[] = [];
    if (this.scan && this.scanData && this.scanData.bars.has(symbol)) {
      const inputs = this.scanInputs();
      strategies = explainStock(this.current, this.scanData, inputs, symbol, this.scan.preps).map(({ strategyId, evaluation }) => {
        const held = this.scan!.positions.some((p) => p.symbol === symbol && p.strategyId === strategyId);
        return {
          strategyId, status: held ? "HOLD" : evaluation?.entry ? "BUY" : evaluation?.watch ? "WATCH" : "no",
          checks: evaluation?.checks ?? [], watch: evaluation?.watch ?? null, entry: evaluation?.entry?.reason ?? null,
        };
      });
    }
    return {
      symbol, name: this.lists.nameOf(symbol), group: this.lists.groupOf(symbol), sector: this.lists.sectorOf(symbol), date: dayToIso(b.day[b.length - 1]),
      technical: technicalSnapshot(b), longTerm: longTermMetrics(b), fundamentals: fundamentalsFor(this.fundamentals, symbol, close),
      row, momentum: this.momentumRow(symbol), strategies,
      signals: (this.scan?.signals ?? []).filter((x) => x.symbol === symbol),
      positions: (this.scan?.positions ?? []).filter((p) => p.symbol === symbol),
      scannedAt: this.scan?.finishedAt ?? null,
    };
  }
}

const dayMs = (day: number) => day * 86_400_000 - 19_800_000;

const isoDay = (iso: string) => {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(ms)) throw new AppError(400, "BAD_DATE", `Bad date ${iso}`);
  return Math.floor(ms / 86_400_000);
};

/**
 * Strategies an older version of the app had. The six configurations replaced them with a reset: their
 * saved switches and capital shares are dropped, not carried over, so no old strategy hands its share on.
 */
const REPLACED_BY: Record<string, StrategyId> = {};

/**
 * A file from an older version may name strategies that no longer exist (e.g. multi-factor-momentum): leave
 * those out. A configuration the file does not mention is switched off with no capital.
 */
export function withoutRetiredStrategies(settings: unknown): unknown {
  if (!settings || typeof settings !== "object") return settings;
  const s = settings as { strategyControl?: Record<string, unknown> };
  if (!s.strategyControl || typeof s.strategyControl !== "object") return settings;
  const entries = Object.entries(s.strategyControl);
  const known: Record<string, unknown> = Object.fromEntries(entries.filter(([id]) => (STRATEGY_IDS as string[]).includes(id)));
  for (const [id, ctl] of entries) {
    const to = REPLACED_BY[id];
    if (!to || to in known || !ctl || typeof ctl !== "object") continue;
    const pct = (ctl as { capitalPct?: unknown }).capitalPct;
    if (typeof pct !== "number") continue;
    const others = Object.values(known).reduce<number>((sum, c) => {
      const x = c as { enabled?: unknown; capitalPct?: unknown } | null;
      return sum + (x && x.enabled !== false && typeof x.capitalPct === "number" ? x.capitalPct : 0);
    }, 0);
    known[to] = { enabled: true, capitalPct: Math.max(0, Math.min(pct, 100 - others)) };
  }
  // a strategy the file does not mention (an older version's file) starts switched off: no new capital is allocated by surprise
  for (const id of STRATEGY_IDS) if (!(id in known)) known[id] = { enabled: false, capitalPct: 0 };
  return { ...s, strategyControl: known };
}

function missingNote(kind: DataFileKind): string {
  if (kind === "constituents") return "Not supplied: backtests use today's index lists for every year (survivorship bias: past results look better than they were).";
  return "Not supplied: momentum runs on prices only and stock pages show no fundamentals.";
}

export type { UniverseId };
