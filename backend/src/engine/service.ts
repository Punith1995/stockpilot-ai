/**
 * The engine as the app sees it: config, parameter edits, your CSV files, price history, the daily
 * scan, backtests, the strategy ranking and chart data. Alerts and backtests only: no orders.
 * All state is in memory (free Render plan, no database).
 */
import type { IndexLists, Group } from "../signals/index-lists.js";
import { AppError } from "../utils/errors.js";
import { loadEngineConfig, type EngineConfig } from "./config.js";
import {
  buildUniverse, parseConstituentsHistory, parseFundamentals, parseResultsCalendar, readDataFile,
  type DataFileKind, type MembershipRow,
} from "./data/reference.js";
import { HistoryStore, type HistorySource } from "./data/history.js";
import { buildDataset } from "./data/dataset.js";
import { barsFromCandles, barsToCandles, dayToIso, istDay } from "./data/bars.js";
import { inOutSample, rangeFor, readiness, runRange, sensitivity, walkForward, type RunResult, type ScenarioRow, type SplitResult, type WalkForward } from "./backtest/run.js";
import { configParams, mergeParams, STRATEGIES, strategyById } from "./strategies/index.js";
import { rankStrategies, type CompareRow, type RankRow } from "./leaderboard.js";
import { runScan, type ScanResult } from "./scan.js";
import { singleStockEvents } from "./single-stock.js";
import { fundamentalsFor, longTermMetrics, technicalSnapshot } from "./analysis.js";
import { adx, ema, macd, rollingMax, rollingMin, rsi, sma, supertrend } from "./indicators.js";
import type { Params, StrategyDef } from "./strategy.js";
import type { Bars, Dataset, FundamentalsTable, ResultsCalendar, Universe, UniverseId } from "./types.js";

export interface ReferenceStatus { kind: DataFileKind; source: "file" | "upload" | null; rows: number; errors: string[]; note: string }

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

export interface CompareResult { rows: RankRow[]; from: string; to: string; years: number; warnings: string[]; finishedAt: string }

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

export class Engine {
  readonly cfg: EngineConfig;
  readonly history: HistoryStore;
  private edits = new Map<string, Record<string, unknown>>();
  constituents: MembershipRow[] = [];
  fundamentals: FundamentalsTable | null = null;
  results: ResultsCalendar | null = null;
  private refStatus = new Map<DataFileKind, ReferenceStatus>();
  private jobs: Job<unknown>[] = [];
  private jobSeq = 0;
  scanJob: ScanJob | null = null;
  scan: (ScanResult & { finishedAt: string; groups: Group[] }) | null = null;
  compare: CompareResult | null = null;

  constructor(readonly lists: IndexLists, private source: HistorySource | null = null, cfg?: EngineConfig, readFiles = true) {
    this.cfg = cfg ?? loadEngineConfig();
    this.history = new HistoryStore(source ?? { connected: false, fetchDaily: async () => [], fetchIndexDaily: async () => [] }, this.cfg.data.indexName);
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
    try { return mergeParams(def, configParams(this.cfg, def), this.edits.get(id), extra); }
    catch (e) { throw new AppError(400, "BAD_PARAMS", (e as Error).message); }
  }

  setParams(id: string, values: Record<string, unknown>): Params {
    const merged = { ...(this.edits.get(id) ?? {}), ...values };
    try { mergeParams(this.strategy(id), merged); } catch (e) { throw new AppError(400, "BAD_PARAMS", (e as Error).message); }
    this.edits.set(id, merged);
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
      st = { kind, source, rows: r.table.rows.length, errors: r.errors, note: r.table.pointInTime ? "Every row has a published date: used for long-term scores, Quality-Value picks and backtests." : "Some rows have no published date: used for scores and today's picks, but Quality-Value backtests are blocked (they would see figures before they were public)." };
    } else {
      const r = parseResultsCalendar(text);
      this.results = r.count ? r.calendar : null;
      st = { kind, source, rows: r.count, errors: r.errors, note: "Used for post-earnings drift and the pre-results blackout." };
    }
    this.refStatus.set(kind, st);
    return st;
  }

  referenceStatus(): ReferenceStatus[] { return [...this.refStatus.values()]; }

  universe(): Universe {
    return buildUniverse({
      nifty50: this.lists.membersOf("nifty50"), nifty200: this.lists.membersOf("nifty200"), nifty500: this.lists.membersOf("nifty500"),
      etfs: this.cfg.data.etfs,
    }, this.constituents);
  }

  // ------------------------------------------------------------------ data

  /** Every symbol the strategies can trade: the NSE lists, dated members from your file, and the ETFs. */
  allSymbols(groups: Group[] = ["large", "mid", "small"]): string[] {
    const s = new Set<string>([...this.lists.symbolsFor(groups).map((x) => x.symbol), ...this.cfg.data.etfs]);
    if (groups.length === 3) for (const r of this.constituents) s.add(r.symbol);
    return [...s];
  }

  private requireLists(): void {
    if (this.lists.symbolsFor(["large", "mid", "small"]).length === 0) throw new AppError(409, "LISTS_NOT_LOADED", "The NSE stock lists are not loaded yet. Download them in Settings.");
  }

  loadHistory(years = this.cfg.data.historyYears) {
    this.requireLists();
    try { return this.history.start(this.allSymbols(), years); }
    catch (e) { throw new AppError(409, "NOT_CONNECTED", (e as Error).message); }
  }

  dataset(): Dataset {
    if (!this.history.index || this.history.index.length < 50 || this.history.size === 0) {
      throw new AppError(409, "NO_HISTORY", "No price history yet. Run a scan on the Signals page, or load history on the Backtest page (needs a Kite login).");
    }
    const warnings: string[] = [];
    const gaps = this.history.status(this.cfg.data.suspectGapPct).suspectGapCount;
    if (gaps) warnings.push(`${gaps} one-day moves over ${this.cfg.data.suspectGapPct}% look like splits or bonuses Kite has not adjusted. Check them in Settings → Data.`);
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
      note: "Kept in memory: lost when the free Render server restarts or sleeps. A scan keeps about 1.6 years; backtests need more (load 11 years).",
    };
  }

  // ------------------------------------------------------------------ daily scan

  startScan(groups: Group[]): ScanJob {
    if (this.scanJob?.status === "running") return this.scanJob;
    this.requireLists();
    if (!this.source?.connected) throw new AppError(409, "NOT_CONNECTED", "Log in to Kite first (Settings).");
    const job: ScanJob = { id: `scan-${++this.jobSeq}`, status: "running", progress: "loading prices", groups, startedAt: new Date().toISOString(), finishedAt: null, error: null };
    this.scanJob = job;
    void (async () => {
      try {
        while (this.history.job?.status === "running") await new Promise((r) => setTimeout(r, 500));
        const load = this.history.start(this.allSymbols(groups), this.cfg.scan.historyYears);
        while (load.status === "running") {
          job.progress = `loading prices ${load.done} / ${load.total}`;
          await new Promise((r) => setTimeout(r, 500));
        }
        if (load.status === "failed") throw new Error(load.error ?? "Price download failed");
        job.progress = "checking every strategy";
        await tick();
        const data = this.dataset();
        const strategies = STRATEGIES.map((def) => ({ def, params: this.params(def.id) }));
        const rows = this.lists.symbolsFor(groups).map((x) => x.symbol);
        const res = runScan(this.cfg, data, strategies, rows);
        this.scan = { ...res, finishedAt: new Date().toISOString(), groups };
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
    const data = this.dataset();
    const instances = req.strategies.map((id) => ({ def: this.strategy(id), params: this.params(id, req.params?.[id]) }));
    const warnings = [...data.warnings];
    for (const i of instances) {
      const r = readiness(i.def, i.params, data);
      if (r.blocked) throw new AppError(409, "DATA_MISSING", `${i.def.name}: ${r.blocked}`);
      warnings.push(...r.warnings.map((w) => `${i.def.name}: ${w}`));
    }
    if (instances.filter((i) => i.def.kind === "portfolio").length > 1) throw new AppError(400, "TWO_PORTFOLIOS", "Run portfolio strategies one at a time (each manages the whole account).");
    const job = this.newJob<BacktestResult>("backtest", req);
    const capital = req.capital ?? this.cfg.capital;
    this.finish(job, async () => {
      const { fromD, toD } = rangeFor(data, req.years ?? this.cfg.backtest.years, req.from ? isoDay(req.from) : undefined, req.to ? isoDay(req.to) : undefined);
      if (toD - fromD < 60) throw new Error("The period is too short after the warm-up: load more history (about 280 trading days are needed before the first trade).");
      job.progress = "running the backtest";
      const cache = new Map<string, unknown>();
      const run = runRange(this.cfg, data, instances, fromD, toD, capital, { journalLimit: 300 });
      const single = instances.length === 1 ? instances[0] : null;
      await tick();
      let split: SplitResult | null = null, wf: WalkForward | null = null, sens: ScenarioRow[] | null = null;
      if (req.analyses?.split !== false) { job.progress = "in-sample / out-of-sample"; split = await inOutSample(this.cfg, data, instances, fromD, toD, capital, this.cfg.backtest.oosFraction); }
      const merge = (x: Record<string, unknown>) => this.params(single!.def.id, { ...(req.params?.[single!.def.id] ?? {}), ...x });
      if (single && req.analyses?.sensitivity) { job.progress = "sensitivity report"; sens = await sensitivity(this.cfg, data, single.def, merge, fromD, toD, capital, cache); }
      if (single && req.analyses?.walkForward) {
        job.progress = "walk-forward";
        const w = this.cfg.backtest.walkForward;
        wf = await walkForward(this.cfg, data, single.def, merge, fromD, toD, capital, w.trainYears, w.testYears, cache);
      }
      return { strategies: instances.map((i) => ({ id: i.def.id, name: i.def.name, params: i.params })), warnings: [...new Set(warnings)], run, split, walkForward: wf, sensitivity: sens };
    });
    return job;
  }

  /** Every strategy on its own, same period and capital, after costs; then the ranking. */
  startCompare(years?: number): Job<CompareResult> {
    const data = this.dataset();
    const job = this.newJob<CompareResult>("compare", { years });
    this.finish(job, async () => {
      const { fromD, toD } = rangeFor(data, years ?? this.cfg.backtest.years);
      const rows: CompareRow[] = [];
      for (const def of STRATEGIES) {
        job.progress = `testing ${def.name}`;
        const params = this.params(def.id);
        const r = readiness(def, params, data);
        if (r.blocked) { rows.push({ id: def.id, name: def.name, kind: def.kind, blocked: r.blocked, warnings: r.warnings, metrics: null, outOfSample: null }); continue; }
        const run = runRange(this.cfg, data, [{ def, params }], fromD, toD, this.cfg.capital, { journalLimit: 0 });
        await tick();
        const split = await inOutSample(this.cfg, data, [{ def, params }], fromD, toD, this.cfg.capital, this.cfg.backtest.oosFraction);
        rows.push({ id: def.id, name: def.name, kind: def.kind, blocked: null, warnings: r.warnings, metrics: run.metrics, outOfSample: split.outOfSample });
        await tick();
      }
      const result: CompareResult = {
        rows: rankStrategies(rows, this.cfg.ranking), from: dayToIso(data.days[fromD]), to: dayToIso(data.days[toD]),
        years: Math.round(((data.days[toD] - data.days[fromD]) / 365.25) * 10) / 10, warnings: data.warnings, finishedAt: new Date().toISOString(),
      };
      this.compare = result;
      return result;
    });
    return job;
  }

  // ------------------------------------------------------------------ charts and stock reports

  /** Daily bars for a symbol: from the store, or fetched from Kite (about 1.6 years) and kept. */
  async barsFor(symbol: string): Promise<Bars> {
    const have = this.history.bars().get(symbol);
    const fresh = have && have.length > 250 && istDay(Date.now()) - have.day[have.length - 1] <= 4;
    if (!fresh) {
      if (!this.source?.connected) {
        if (have) return have;
        throw new AppError(409, "NOT_CONNECTED", "Log in to Kite to load this chart.");
      }
      const days = Math.ceil(this.cfg.scan.historyYears * 365.25);
      this.history.put(symbol, barsFromCandles(symbol, await this.source.fetchDaily(symbol, days)));
      if (!this.history.index || this.history.index.length < 250) this.history.setIndex(barsFromCandles(this.cfg.data.indexName, await this.source.fetchIndexDaily(this.cfg.data.indexName, days)));
    }
    const b = this.history.bars().get(symbol);
    if (!b || b.length === 0) throw new AppError(404, "NO_DATA", `No daily data for ${symbol}`);
    return b;
  }

  async chart(symbol: string) {
    const b = await this.barsFor(symbol);
    const n = b.length, from = Math.max(0, n - 300);
    const slice = <T extends ArrayLike<number>>(a: T) => Array.from(a).slice(from).map((v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null));
    const m = macd(b.c), r = rsi(b.c, 14), st = supertrend(b.h, b.l, b.c, 10, 3);
    // Markers: from the last scan when it covered this stock (they match the alerts exactly); otherwise this stock alone.
    let markers: { time: number; day: string; strategyId: string; action: "BUY" | "SELL"; reason: string }[] = [];
    let markerSource: "scan" | "this stock" = "this stock";
    const scanned = this.scan?.markers.get(symbol);
    if (scanned) {
      markerSource = "scan";
      markers = scanned.map((x) => ({ time: dayMs(x.day), day: dayToIso(x.day), strategyId: x.strategyId, action: x.action, reason: x.reason }));
    } else if (this.history.index) {
      const candles = barsToCandles(b), idx = barsToCandles(this.history.index);
      for (const def of STRATEGIES) {
        if (def.kind !== "swing" || def.id === "trend-template") continue; // trend template ranks against the whole list
        const params = this.params(def.id);
        const list = this.lists.membersOf((params.universe as "nifty50" | "nifty200" | "nifty500") ?? "nifty500");
        const ev = singleStockEvents(this.cfg, def, params, symbol, candles, idx, { inUniverse: !list.length || list.includes(symbol), results: this.results, sector: this.lists.sectorOf(symbol) });
        ev.entry.forEach((x, k) => { if (x) markers.push({ time: candles[k].time, day: dayToIso(b.day[k]), strategyId: def.id, action: "BUY", reason: ev.reasons.get(k) ?? "" }); });
        ev.exit.forEach((x, k) => { if (x) markers.push({ time: candles[k].time, day: dayToIso(b.day[k]), strategyId: def.id, action: "SELL", reason: ev.reasons.get(k) ?? "" }); });
      }
    }
    const firstDay = b.day[from];
    return {
      symbol, group: this.lists.groupOf(symbol), sector: this.lists.sectorOf(symbol),
      candles: barsToCandles(b).slice(from),
      ema9: slice(ema(b.c, 9)), ema21: slice(ema(b.c, 21)), ema50: slice(ema(b.c, 50)), ema200: slice(ema(b.c, 200)),
      macd: slice(m.line), macdSignal: slice(m.signal), macdHist: slice(m.hist), rsi14: slice(r), rsiSma14: slice(sma(r, 14)),
      supertrend: slice(st.line), supertrendDir: slice(st.dir),
      donchianUpper: slice(rollingMax(b.h, 20, false)), donchianLower: slice(rollingMin(b.l, 20, false)),
      markers: markers.filter((x) => isoDay(x.day) >= firstDay).sort((a, c) => a.time - c.time), markerSource,
      names: Object.fromEntries(STRATEGIES.map((s) => [s.id, s.name])),
    };
  }

  /** One stock's report: technicals, weekly trend, fundamentals and what each strategy says now. */
  async stock(symbol: string) {
    const b = await this.barsFor(symbol);
    const close = b.c[b.length - 1];
    const dx = adx(b.h, b.l, b.c, 14);
    return {
      symbol, group: this.lists.groupOf(symbol), sector: this.lists.sectorOf(symbol), date: dayToIso(b.day[b.length - 1]),
      technical: technicalSnapshot(b), longTerm: longTermMetrics(b), fundamentals: fundamentalsFor(this.fundamentals, symbol, close),
      adx: Number.isFinite(dx.adx[b.length - 1]) ? Math.round(dx.adx[b.length - 1] * 10) / 10 : null,
      signals: (this.scan?.signals ?? []).filter((s) => s.symbol === symbol),
      holdings: (this.scan?.holdings ?? []).filter((h) => h.symbol === symbol),
      inPicks: (this.scan?.portfolios ?? []).filter((p) => p.picks.some((x) => x.symbol === symbol)).map((p) => p.name),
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

function missingNote(kind: DataFileKind): string {
  if (kind === "constituents") return "Not supplied: backtests use today's index lists for every year (survivorship bias: past results look better than they were).";
  if (kind === "fundamentals") return "Not supplied: no fundamentals scores, and Quality-Value cannot run.";
  return "Not supplied: no pre-results blackout, and post-earnings drift cannot run.";
}

export type { UniverseId };
