/**
 * Background scan of the index lists across ALL timeframes in one pass.
 * Each stock is loaded from Kite once, then scored on daily candles (plus weekly for the long-term view).
 * One scan runs at a time. Results are kept in memory.
 */
import type { MarketData } from "../data/market.js";
import type { Group, IndexLists } from "./index-lists.js";
import { candlesFor, loadedCandles, SCAN_TIMEFRAMES, type Timeframe } from "./timeframes.js";
import { longTermMetrics, type LongTerm } from "./long-term.js";
import { computeFrame, eventsFor, lastClosedIndex, LOOKBACK, MIN_BARS, snapshotAt, tabStatus, technicalScore, type Snapshot, type TabKey, type TabStatus, type TechnicalScore } from "./evaluate.js";
import { runDonchian, runRsiAdxSupertrend, strategyStatus, type StrategyStatus } from "./strategy-pack.js";
import type { Candle } from "../domain/candles.js";
import { AppError } from "../utils/errors.js";
import type { Engine } from "../engine/service.js";

export interface ScanRow {
  symbol: string; group: Group; timeframe: Timeframe; time: number;
  close: number; changePct: number | null;
  tabs: Record<TabKey, TabStatus>;
  /** Why the EMA and MACD tabs fired (strategies 7 and 8), keyed by tab. */
  tabReasons: Partial<Record<TabKey, string>>;
  strategies: { rsiAdxSupertrend: StrategyStatus; donchian: StrategyStatus } | null; // daily rows only
  dailyBars: number;
  long: LongTerm | null; // weekly long-term metrics, daily rows only
  latest: Snapshot;
  daily: TechnicalScore | null;
  weekly: TechnicalScore | null;
}

export type Trigger = "manual" | "auto";

/** One fresh BUY or SELL from a strategy. Kept in memory with the scan results. */
export interface SignalLogEntry {
  key: string; symbol: string; group: Group; strategy: "rsiAdxSupertrend" | "donchian";
  signal: "BUY" | "SELL"; time: number; close: number; loggedAt: string;
  levels: { entry: number; stop: number; target1: number; target2: number; trailingStop: number } | null;
}
const LOG_LIMIT = 1000;

export interface ScanRun {
  id: string; trigger: Trigger; groups: Group[]; timeframes: Timeframe[];
  status: "running" | "done" | "cancelled" | "failed";
  total: number; done: number; failed: number;
  startedAt: string; finishedAt: string | null; error: string | null;
  notes: string[];
}

export class Scanner {
  private rows = new Map<Timeframe, ScanRow[]>();
  private lastRunAt: string | null = null;
  private current: ScanRun | null = null;
  private lastFinished: ScanRun | null = null;
  private cancelRequested = false;
  private seq = 0;
  private log: SignalLogEntry[] = [];
  private logKeys = new Set<string>();

  constructor(private market: MarketData, private lists: IndexLists, private engine: Engine | null = null) {}

  /** Historical record of fresh strategy BUY and SELL signals, newest first. */
  signalLog(strategy?: SignalLogEntry["strategy"]): SignalLogEntry[] {
    return this.log.filter((e) => !strategy || e.strategy === strategy);
  }

  private recordSignals(rows: ScanRow[]): void {
    const loggedAt = new Date().toISOString();
    for (const r of rows) {
      if (!r.strategies) continue;
      for (const strategy of ["rsiAdxSupertrend", "donchian"] as const) {
        const s = r.strategies[strategy];
        if (!s.fresh || (s.signal !== "BUY" && s.signal !== "SELL") || s.at == null) continue;
        const key = `${r.symbol}|${strategy}|${s.signal}|${s.at}`;
        if (this.logKeys.has(key)) continue; // a re-scan of the same candle is not a new alert
        this.logKeys.add(key);
        this.log.unshift({ key, symbol: r.symbol, group: r.group, strategy, signal: s.signal, time: s.at, close: r.close, loggedAt, levels: s.levels });
      }
    }
    if (this.log.length > LOG_LIMIT) for (const e of this.log.splice(LOG_LIMIT)) this.logKeys.delete(e.key);
  }

  /** The running scan, or the most recent finished one. */
  get state(): ScanRun | null { return this.current ?? this.lastFinished; }
  get running(): boolean { return this.current?.status === "running"; }
  get finishedAt(): string | null { return this.lastFinished?.finishedAt ?? null; }

  cancel(): boolean {
    if (!this.running) return false;
    this.cancelRequested = true;
    return true;
  }

  start(groups: Group[], trigger: Trigger = "manual"): ScanRun {
    if (this.running) throw new AppError(409, "SCAN_RUNNING", "A scan is already running");
    if (!this.market.live) throw new AppError(409, "NOT_CONNECTED", "Connect Kite before scanning");
    const targets = this.lists.symbolsFor(groups);
    if (targets.length === 0) throw new AppError(409, "LISTS_NOT_LOADED", "The NSE index lists are not loaded yet. Try downloading them again in Settings.");

    this.cancelRequested = false;
    const run: ScanRun = {
      id: `S${++this.seq}`, trigger, groups, timeframes: [...SCAN_TIMEFRAMES],
      status: "running", total: targets.length, done: 0, failed: 0,
      startedAt: new Date().toISOString(), finishedAt: null, error: null, notes: [],
    };
    this.current = run;
    void this.work(run, targets);
    return run;
  }

  private async work(run: ScanRun, targets: { symbol: string; group: Group }[]): Promise<void> {
    const fresh = new Map<Timeframe, ScanRow[]>(SCAN_TIMEFRAMES.map((t) => [t, []]));
    // NIFTY 50 daily candles, loaded once per scan, for the EMA and MACD tab strategies' market filter.
    let indexCandles: Candle[] = [];
    if (this.engine && typeof this.market.indexDaily === "function") {
      try { indexCandles = await this.market.indexDaily(this.engine.cfg.data.indexName, 600); }
      catch { run.notes.push("NIFTY 50 candles could not be loaded, so the EMA and MACD tabs are empty this time."); }
    }
    try {
      for (const t of targets) {
        if (this.cancelRequested) { run.status = "cancelled"; break; }
        try {
          const rows = await this.evaluate(t.symbol, t.group, indexCandles, run);
          if (rows) for (const r of rows) fresh.get(r.timeframe)!.push(r);
          else run.failed++;
        } catch (e) {
          if ((e as AppError).status === 409) { // Kite disconnected: stop the whole scan
            run.status = "failed";
            run.error = (e as Error).message;
            break;
          }
          run.failed++;
        }
        run.done++;
      }
      if (run.status === "running") run.status = "done";
    } catch (e) {
      run.status = "failed";
      run.error = (e as Error).message;
    } finally {
      run.finishedAt = new Date().toISOString();
      for (const tf of SCAN_TIMEFRAMES) {
        // Replace previous rows only for the groups this run covered.
        const kept = (this.rows.get(tf) ?? []).filter((r) => !run.groups.includes(r.group));
        this.rows.set(tf, [...kept, ...fresh.get(tf)!]);
      }
      this.recordSignals(fresh.get("1D") ?? []);
      this.lastRunAt = run.finishedAt;
      this.lastFinished = run;
      this.current = null;
    }
  }

  /** Loads the stock once, then scores every timeframe from that load. */
  private async evaluate(symbol: string, group: Group, indexCandles: Candle[] = [], run?: ScanRun): Promise<ScanRow[] | null> {
    await loadedCandles(this.market, symbol, "1D"); // loads from Kite once, checks Kite is live
    const daily = candlesFor(this.market, symbol, "1D");
    const weekly = candlesFor(this.market, symbol, "1W");
    const dailyScore = scoreLast(daily);
    const weeklyScore = scoreLast(weekly);
    const longTerm = longTermMetrics(weekly);

    const out: ScanRow[] = [];
    for (const tf of SCAN_TIMEFRAMES) {
      const candles: Candle[] = tf === "1D" ? daily : candlesFor(this.market, symbol, tf);
      const i = lastClosedIndex(candles);
      if (i < MIN_BARS - 1) continue;
      const f = computeFrame(candles);
      const latest = snapshotAt(candles, f, i);
      let tabs: Record<TabKey, TabStatus>;
      const tabReasons: Partial<Record<TabKey, string>> = {};
      if (this.engine && tf === "1D") {
        const ao = this.engine.alertOverrides(symbol, candles, indexCandles);
        if (ao.warning && run && !run.notes.includes(ao.warning)) run.notes.push(ao.warning);
        tabs = tabStatus(candles, eventsFor(f, ao.overrides));
        for (const k of ["tab1", "tab2", "sell1", "sell2"] as const) {
          const st = tabs[k];
          if (!st.fired || st.barsAgo == null) continue;
          const why = ao.reasons[k]?.get(i - st.barsAgo);
          if (why) tabReasons[k] = why;
        }
      } else {
        tabs = tabStatus(candles, eventsFor(f));
      }
      const strategies = tf === "1D" ? {
        rsiAdxSupertrend: strategyStatus("rsi-adx-supertrend", candles, runRsiAdxSupertrend(candles), LOOKBACK),
        donchian: strategyStatus("donchian", candles, runDonchian(candles), LOOKBACK),
      } : null;
      out.push({
        symbol, group, timeframe: tf, time: candles[i].time,
        close: latest.close, changePct: latest.changePct,
        tabs, tabReasons, latest, strategies,
        dailyBars: daily.length,
        long: tf === "1D" ? longTerm : null,
        daily: dailyScore, weekly: weeklyScore,
      });
    }
    return out.length ? out : null;
  }

  /** Rows for one timeframe, optionally one group. Most alerts first, then daily score. */
  results(tf: Timeframe, group?: Group): { rows: ScanRow[]; lastRunAt: string | null } {
    const all = (this.rows.get(tf) ?? []).filter((r) => !group || r.group === group);
    const alertCount = (r: ScanRow) => Object.values(r.tabs).filter((t) => t.fired).length;
    all.sort((a, b) => alertCount(b) - alertCount(a) || (b.daily?.score ?? 0) - (a.daily?.score ?? 0));
    return { rows: all, lastRunAt: this.lastRunAt };
  }
}

function scoreLast(candles: Candle[]): TechnicalScore | null {
  const i = lastClosedIndex(candles);
  return technicalScore(computeFrame(candles), i);
}
