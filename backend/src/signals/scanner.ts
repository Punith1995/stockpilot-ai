/** Background scan of the index lists for one timeframe. One scan runs at a time. Results are kept in memory. */
import type { MarketData } from "../data/market.js";
import type { Group, IndexLists } from "./index-lists.js";
import { candlesFor, loadedCandles, type Timeframe } from "./timeframes.js";
import { computeFrame, eventsFor, lastClosedIndex, MIN_BARS, snapshotAt, tabStatus, technicalScore, type Snapshot, type TabStatus, type TabKey, type TechnicalScore } from "./evaluate.js";
import { AppError } from "../utils/errors.js";

export interface ScanRow {
  symbol: string; group: Group; timeframe: Timeframe; time: number;
  close: number; changePct: number | null;
  tabs: Record<TabKey, TabStatus>;
  latest: Snapshot;
  daily: TechnicalScore | null;
  weekly: TechnicalScore | null;
}

export interface ScanRun {
  id: string; timeframe: Timeframe; groups: Group[];
  status: "running" | "done" | "cancelled" | "failed";
  total: number; done: number; failed: number;
  startedAt: string; finishedAt: string | null; error: string | null;
}

export class Scanner {
  private rows = new Map<Timeframe, ScanRow[]>();
  private lastRunAt = new Map<Timeframe, string>();
  private current: ScanRun | null = null;
  private cancelRequested = false;
  private seq = 0;

  constructor(private market: MarketData, private lists: IndexLists) {}

  get state(): ScanRun | null { return this.current; }
  get running(): boolean { return this.current?.status === "running"; }

  cancel(): boolean {
    if (!this.running) return false;
    this.cancelRequested = true;
    return true;
  }

  start(groups: Group[], timeframe: Timeframe): ScanRun {
    if (this.running) throw new AppError(409, "SCAN_RUNNING", "A scan is already running");
    if (!this.market.live) throw new AppError(409, "NOT_CONNECTED", "Connect Kite before scanning");
    const targets = this.lists.symbolsFor(groups);
    if (targets.length === 0) throw new AppError(409, "LISTS_NOT_LOADED", "The NSE index lists are not loaded yet. Try refreshing them.");

    this.cancelRequested = false;
    const run: ScanRun = { id: `S${++this.seq}`, timeframe, groups, status: "running", total: targets.length, done: 0, failed: 0, startedAt: new Date().toISOString(), finishedAt: null, error: null };
    this.current = run;
    void this.work(run, targets, timeframe);
    return run;
  }

  private async work(run: ScanRun, targets: { symbol: string; group: Group }[], tf: Timeframe): Promise<void> {
    const fresh: ScanRow[] = [];
    try {
      for (const t of targets) {
        if (this.cancelRequested) { run.status = "cancelled"; break; }
        try {
          const row = await this.evaluate(t.symbol, t.group, tf);
          if (row) fresh.push(row);
          else run.failed++;
        } catch (e) {
          const status = (e as AppError).status;
          if (status === 409) { // Kite is disconnected: stop the whole scan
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
      // Replace the previous results for the groups this run covered.
      const kept = (this.rows.get(tf) ?? []).filter((r) => !run.groups.includes(r.group));
      this.rows.set(tf, [...kept, ...fresh]);
      this.lastRunAt.set(tf, run.finishedAt);
    }
  }

  private async evaluate(symbol: string, group: Group, tf: Timeframe): Promise<ScanRow | null> {
    const candles = await loadedCandles(this.market, symbol, tf);
    const i = lastClosedIndex(candles);
    if (i < MIN_BARS - 1) return null;
    const f = computeFrame(candles);
    const tabs = tabStatus(candles, eventsFor(f));
    const latest = snapshotAt(candles, f, i);

    const dailyCandles = tf === "1D" ? candles : candlesFor(this.market, symbol, "1D");
    const df = tf === "1D" ? f : computeFrame(dailyCandles);
    const di = lastClosedIndex(dailyCandles);
    const weeklyCandles = candlesFor(this.market, symbol, "1W");
    const wf = computeFrame(weeklyCandles);
    const wi = lastClosedIndex(weeklyCandles);

    return {
      symbol, group, timeframe: tf, time: candles[i].time,
      close: latest.close, changePct: latest.changePct,
      tabs, latest,
      daily: technicalScore(df, di),
      weekly: technicalScore(wf, wi),
    };
  }

  /** Rows for a timeframe, optionally one group. Sorted: most alerts first, then daily score. */
  results(tf: Timeframe, group?: Group): { rows: ScanRow[]; lastRunAt: string | null } {
    const all = (this.rows.get(tf) ?? []).filter((r) => !group || r.group === group);
    const alertCount = (r: ScanRow) => Object.values(r.tabs).filter((t) => t.fired).length;
    all.sort((a, b) => alertCount(b) - alertCount(a) || (b.daily?.score ?? 0) - (a.daily?.score ?? 0));
    return { rows: all, lastRunAt: this.lastRunAt.get(tf) ?? null };
  }

  findRow(symbol: string, tf: Timeframe): ScanRow | undefined {
    return (this.rows.get(tf) ?? []).find((r) => r.symbol === symbol);
  }
}
