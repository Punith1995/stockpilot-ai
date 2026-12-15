/**
 * In-memory store of long daily history for the engine (backtests and paper trading).
 * Loads from Kite through a rate-limited client (about 3 requests a second), retries failed
 * requests, and tops up incrementally: a stock already loaded only fetches the days it is missing.
 * The store is lost when the free Render server restarts or sleeps; loading again is incremental only
 * while the server stays up. The daily scan and the backtests share this store.
 */
import type { Candle } from "../../domain/candles.js";
import { logger } from "../../utils/logger.js";
import type { Bars } from "../types.js";
import { barsFromCandles, istDay, mergeBars, sliceBars, suspectGaps } from "./bars.js";
import { marketClosedFor } from "./calendar.js";

export interface HistorySource {
  readonly connected: boolean;
  fetchDaily(symbol: string, days: number): Promise<Candle[]>;
  fetchIndexDaily(name: string, days: number): Promise<Candle[]>;
  /** Every tradable symbol with its name, for the search box (optional). */
  symbols?(): Promise<{ symbol: string; name: string }[]>;
}

export interface LoadJob {
  id: string;
  status: "running" | "done" | "failed" | "cancelled";
  years: number;
  total: number;
  done: number;
  failed: string[];
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries a call up to `tries` times with growing waits. Session and unknown-symbol errors are not retried. */
export async function withRetry<T>(fn: () => Promise<T>, tries = 3, baseMs = 1000): Promise<T> {
  let last: unknown;
  for (let k = 0; k < tries; k++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const code = (e as { code?: string }).code;
      if (code === "SESSION_EXPIRED" || code === "NOT_CONNECTED" || code === "UNKNOWN_INSTRUMENT") throw e;
      if (k < tries - 1) await sleep(baseMs * 3 ** k);
    }
  }
  throw last;
}

export class HistoryStore {
  private stocks = new Map<string, Bars>();
  index: Bars | null = null;
  job: LoadJob | null = null;
  private seq = 0;
  private cancel = false;
  updatedAt: string | null = null;

  constructor(private source: HistorySource, private indexName: string, private now: () => number = Date.now) {}

  get size(): number { return this.stocks.size; }
  bars(): Map<string, Bars> { return this.stocks; }
  has(symbol: string): boolean { return this.stocks.has(symbol); }

  /** Adds or refreshes one symbol outside a load job (e.g. a chart for a stock not in the lists). */
  put(symbol: string, b: Bars): void { this.stocks.set(symbol, this.trim(mergeBars(this.stocks.get(symbol), b))); }
  setIndex(b: Bars): void { this.index = this.trim(mergeBars(this.index ?? undefined, b)); }

  /** Starts a background load. Returns at once; poll `job`. */
  start(symbols: string[], years: number): LoadJob {
    if (this.job?.status === "running") return this.job;
    if (!this.source.connected) throw Object.assign(new Error("Connect Kite first"), { status: 409, code: "NOT_CONNECTED" });
    this.cancel = false;
    const job: LoadJob = {
      id: `H${++this.seq}`, status: "running", years, total: symbols.length + 1, done: 0, failed: [],
      startedAt: new Date(this.now()).toISOString(), finishedAt: null, error: null,
    };
    this.job = job;
    void this.work(job, [...new Set(symbols)], years);
    return job;
  }

  stop(): void { this.cancel = true; }

  /** Loads now and waits (used by the paper run, which needs only a short top-up). */
  async load(symbols: string[], years: number): Promise<LoadJob> {
    const job = this.start(symbols, years);
    while (job.status === "running") await sleep(200);
    return job;
  }

  private async work(job: LoadJob, symbols: string[], years: number): Promise<void> {
    try {
      this.index = await withRetry(async () => this.trim(mergeBars(this.index ?? undefined, barsFromCandles(this.indexName, await this.source.fetchIndexDaily(this.indexName, this.daysNeeded(this.index, years))))));
      job.done++;
      for (const sym of symbols) {
        if (this.cancel) { job.status = "cancelled"; break; }
        try {
          const old = this.stocks.get(sym);
          const fresh = barsFromCandles(sym, await withRetry(() => this.source.fetchDaily(sym, this.daysNeeded(old, years))));
          if (fresh.length || old) this.stocks.set(sym, this.trim(mergeBars(old, fresh)));
        } catch (e) {
          const code = (e as { code?: string }).code;
          if (code === "SESSION_EXPIRED" || code === "NOT_CONNECTED") throw e;
          job.failed.push(sym);
          logger.warn({ sym, err: (e as Error).message }, "history load failed");
        }
        job.done++;
      }
      if (job.status === "running") job.status = "done";
      this.updatedAt = new Date(this.now()).toISOString();
    } catch (e) {
      job.status = "failed";
      job.error = (e as Error).message;
    } finally {
      job.finishedAt = new Date(this.now()).toISOString();
    }
  }

  /** Calendar days to request: the full span for a new or too-short series, otherwise just the missing days. */
  private daysNeeded(old: Bars | null | undefined, years: number): number {
    const today = istDay(this.now());
    const span = Math.ceil(years * 365.25) + 5;
    if (!old || old.length === 0) return span;
    const covered = today - old.day[0];
    if (covered < span - 30) return span; // asked for more history than we have
    return Math.max(5, today - old.day[old.length - 1] + 5);
  }

  /** Drops today's bar while the market is still open (it is not final yet). */
  private trim(b: Bars): Bars {
    if (b.length === 0) return b;
    const lastDay = b.day[b.length - 1];
    if (lastDay === istDay(this.now()) && !marketClosedFor(this.now(), lastDay)) return sliceBars(b, 0, b.length - 1);
    return b;
  }

  /** Coverage and data-quality summary for the app. */
  status(suspectPct: number) {
    let first: number | null = null, last: number | null = null;
    const gaps: { symbol: string; day: number; movePct: number }[] = [];
    for (const [sym, b] of this.stocks) {
      if (!b.length) continue;
      first = first == null ? b.day[0] : Math.min(first, b.day[0]);
      last = last == null ? b.day[b.length - 1] : Math.max(last, b.day[b.length - 1]);
      for (const g of suspectGaps(b, suspectPct)) gaps.push({ symbol: sym, ...g });
    }
    return {
      symbols: this.stocks.size,
      indexBars: this.index?.length ?? 0,
      firstDay: first, lastDay: last,
      updatedAt: this.updatedAt,
      job: this.job,
      suspectGaps: gaps.sort((a, b) => b.day - a.day).slice(0, 200),
      suspectGapCount: gaps.length,
    };
  }
}
