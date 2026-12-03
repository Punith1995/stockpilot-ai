/**
 * Background scan of the index lists across ALL timeframes in one pass.
 * Each stock is loaded from Kite once, then scored on 1h, 1D and 1W.
 * One scan runs at a time. Results are kept in memory.
 */
import type { MarketData } from "../data/market.js";
import type { Group, IndexLists } from "./index-lists.js";
import { candlesFor, loadedCandles, SCAN_TIMEFRAMES, type Timeframe } from "./timeframes.js";
import { trendBuyEvents } from "./trend-pullback.js";
import { longTermMetrics, type LongTerm } from "./long-term.js";
import { computeFrame, eventsFor, lastClosedIndex, MIN_BARS, snapshotAt, tabStatus, technicalScore, type Snapshot, type TabKey, type TabStatus, type TechnicalScore } from "./evaluate.js";
import type { Candle } from "../domain/candles.js";
import { AppError } from "../utils/errors.js";

export interface ScanRow {
  symbol: string; group: Group; timeframe: Timeframe; time: number;
  close: number; changePct: number | null;
  tabs: Record<TabKey, TabStatus>;
  trendScore: number | null; // BUY TREND checks passed (0 to 7), 1-hour rows only
  dailyBars: number;
  long: LongTerm | null; // weekly long-term metrics, daily rows only
  latest: Snapshot;
  daily: TechnicalScore | null;
  weekly: TechnicalScore | null;
}

export type Trigger = "manual" | "auto";

export interface ScanRun {
  id: string; trigger: Trigger; groups: Group[]; timeframes: Timeframe[];
  status: "running" | "done" | "cancelled" | "failed";
  total: number; done: number; failed: number;
  startedAt: string; finishedAt: string | null; error: string | null;
}

export class Scanner {
  private rows = new Map<Timeframe, ScanRow[]>();
  private lastRunAt: string | null = null;
  private current: ScanRun | null = null;
  private lastFinished: ScanRun | null = null;
  private cancelRequested = false;
  private seq = 0;

  constructor(private market: MarketData, private lists: IndexLists) {}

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
      startedAt: new Date().toISOString(), finishedAt: null, error: null,
    };
    this.current = run;
    void this.work(run, targets);
    return run;
  }

  private async work(run: ScanRun, targets: { symbol: string; group: Group }[]): Promise<void> {
    const fresh = new Map<Timeframe, ScanRow[]>(SCAN_TIMEFRAMES.map((t) => [t, []]));
    try {
      for (const t of targets) {
        if (this.cancelRequested) { run.status = "cancelled"; break; }
        try {
          const rows = await this.evaluate(t.symbol, t.group);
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
      this.lastRunAt = run.finishedAt;
      this.lastFinished = run;
      this.current = null;
    }
  }

  /** Loads the stock once, then scores every timeframe from that load. */
  private async evaluate(symbol: string, group: Group): Promise<ScanRow[] | null> {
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
      const trend = tf === "1h" ? trendBuyEvents(candles, daily) : null;
      out.push({
        symbol, group, timeframe: tf, time: candles[i].time,
        close: latest.close, changePct: latest.changePct,
        tabs: tabStatus(candles, eventsFor(f, trend?.fired)), latest,
        trendScore: trend ? trend.score[i] ?? null : null, dailyBars: daily.length,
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
